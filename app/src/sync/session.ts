// SyncSession: one side of the sync, between a player (PlayerPort) and the room's extension messages.
// It owns the shared clock, the action log and the shared state, decides what the player should do,
// runs the drift controller, coordinates buffering, seeks and link loss, and emits notes and a view
// for the UI. No DOM, no MSE: T12 wires a real player and a Room to it. See app/README.md, "Sync".

import { Emitter, every, type Clock } from '../net/channel.ts';
import type { Role } from '../net/protocol.ts';
import { SharedClock, type SharedClockConfig } from './clock.ts';
import { DriftController, type DriftConfig, type DriftStats } from './drift.ts';
import { parseSyncMessage, type Ack, type Digest, type ResyncMsg, type StateMsg, type StatusMsg, type SyncBody, type SyncMessage } from './messages.ts';
import type { ActionNote, NoteKind, NoteRef, SyncNote, Who } from './notes.ts';
import {
  actionKey,
  expectedPosition,
  foldActions,
  initialState,
  isRunning,
  stateDigest,
  type ActionKind,
  type PlaybackState,
  type Snapshot,
  type SyncAction,
} from './state.ts';

/** What the session needs from a player. T12 implements it over the real player. */
export interface PlayerPort {
  /** Media time in seconds, as the player reads it now. */
  position(): number;
  /**
   * True while the player cannot play at its position: no data there yet, or a seek still settling.
   * Must become true synchronously inside seek() (as HTMLMediaElement.seeking does) and stay true until
   * the player can play at the new spot.
   */
  readonly waiting: boolean;
  play(): void;
  pause(): void;
  seek(sec: number): void;
  setRate(rate: number): void;
  /** Calls fn whenever `waiting` changes. Returns an unsubscribe. */
  onWaitingChange(fn: (waiting: boolean) => void): () => void;
  /** Length of the movie in seconds, or null while unknown. Near the end, `waiting` is ignored. */
  duration(): number | null;
  /** Seconds loaded from the position on, or null when it cannot say. */
  ahead?(): number | null;
}

export interface SyncTiming {
  /** Drift samples, timeouts and status repeats run on this tick. */
  tickMs: number;
  /** A side waiting this long (not after a seek) pauses both: "catching up". */
  bufferHoldMs: number;
  /** "Back in 2" after a pause nobody chose. */
  countdownMs: number;
  /**
   * Before a hold ends, each player has this many seconds loaded: after a jump just enough not to stop
   * again at once, after "catching up" enough that it does not stop every few seconds. Not waited for
   * longer than cushionMaxMs once it could play.
   */
  seekCushionSec: number;
  bufferCushionSec: number;
  cushionMaxMs: number;
  /** Reconnecting this long, then "dropped out". */
  droppedOutMs: number;
  /** ←/→: one seek this long after the key is let go (nudgeEnd()), so quick taps add up too... */
  nudgeQuietMs: number;
  /** ...or this long after the last step when no key-up comes (longer than any key-repeat delay). */
  nudgeHoldMaxMs: number;
  /** A seek's refetch that takes longer than this becomes "catching up" (with the reason and choices). */
  seekStuckMs: number;
  /** An action pressed further ahead of this side's shared clock than this (plus the error bound) is refused. */
  maxAheadMs: number;
  /** "ended": paused within this of the end. The host stops both at the end. */
  endTolSec: number;
  /** Within this of the end, waiting is ignored (a player has no data after the end) and drift is not corrected. */
  endGuardSec: number;
  justAfterMs: number;
  mergeMs: number;
  statusRepeatMs: number;
  resyncRetryMs: number;
  /** Actions older than this fold into the base. */
  pruneAfterMs: number;
  /** States that disagree for this long (and over 3 pings) make the viewer ask for the host's. */
  mismatchMs: number;
  /** Lead = recent max RTT / 2 + leadExtraMs, within min and max; defaultLeadMs before any RTT. */
  minLeadMs: number;
  maxLeadMs: number;
  leadExtraMs: number;
  defaultLeadMs: number;
  /** Paused: seek to the exact position when the player is further than this from it. */
  pauseSeekTolSec: number;
  /** Starting late: seek to where the movie should be when further than this. */
  startSeekTolSec: number;
  /** No drift samples for this long after a start. */
  startSettleMs: number;
  /** On link loss, hold at the last moment heard from the other side when that was longer ago than this. */
  silenceGraceMs: number;
}

export const DEFAULT_SYNC_TIMING: SyncTiming = {
  tickMs: 250,
  bufferHoldMs: 800,
  countdownMs: 2000,
  seekCushionSec: 1,
  bufferCushionSec: 6,
  cushionMaxMs: 8000,
  droppedOutMs: 60_000,
  nudgeQuietMs: 400,
  nudgeHoldMaxMs: 1500,
  seekStuckMs: 10_000,
  maxAheadMs: 3000,
  endTolSec: 0.05,
  endGuardSec: 0.25,
  justAfterMs: 1000,
  mergeMs: 1500,
  statusRepeatMs: 2000,
  resyncRetryMs: 1500,
  pruneAfterMs: 30_000,
  mismatchMs: 2500,
  minLeadMs: 120,
  maxLeadMs: 500,
  leadExtraMs: 80,
  defaultLeadMs: 250,
  pauseSeekTolSec: 0.04,
  startSeekTolSec: 0.08,
  startSettleMs: 500,
  silenceGraceMs: 3000,
};

export type SyncPhase = 'paused' | 'playing' | 'starting' | 'countdown' | 'seeking' | 'catching-up' | 'reconnecting' | 'dropped-out' | 'ended';

export interface SyncView {
  phase: SyncPhase;
  /** catching-up: who is waiting for data. */
  waiting: Who | null;
  /** Stopped (paused, or held for a jump): who is still loading the spot the movie stands at. */
  loading: Who | null;
  /** Shared ms the current hold began, or null. */
  heldSince: number | null;
  /** starting / countdown: shared ms the movie starts. */
  startsAt: number | null;
  /** dropped-out: what this side can choose. */
  choices: ('wait' | 'alone')[];
  /** Dropped out and "wait" chosen: listening for the other person, with no time limit. */
  waitingForPeer: boolean;
  /** The host chose to keep watching alone. */
  solo: boolean;
  linked: boolean;
  clockReady: boolean;
}

export interface SyncEvents {
  note: SyncNote;
  view: SyncView;
  state: PlaybackState;
}

export interface SyncSessionOptions {
  role: Role;
  /** This side's monotonic clock (performance.now() in the browser). */
  clock: Clock;
  player: PlayerPort;
  /** room.send. */
  send: (msg: SyncMessage) => boolean;
  /** Random per session by default. */
  actorId?: string;
  /** A state to start from (for example the host coming back after a reload). */
  initial?: PlaybackState;
  timing?: Partial<SyncTiming>;
  clockConfig?: Partial<SharedClockConfig>;
  driftConfig?: Partial<DriftConfig>;
}

export interface SyncStats {
  offsetMs: number;
  errorBoundMs: number;
  clockReady: boolean;
  clockJumps: number;
  minRttMs: number | null;
  leadMs: number;
  drift: DriftStats;
  driftSeeks: number;
  ver: number;
  ep: number;
  logLength: number;
  counters: SyncSession['counters'];
}

const NOTE_KINDS: readonly ActionKind[] = ['play', 'pause', 'seek'];
const FAR_PAST = -1e15;

const randomActor = (): string => Array.from(crypto.getRandomValues(new Uint8Array(6)), (b) => b.toString(16).padStart(2, '0')).join('');

export class SyncSession {
  readonly events = new Emitter<SyncEvents>();
  readonly role: Role;
  readonly actor: string;
  readonly clock: SharedClock;
  readonly counters = { sent: 0, received: 0, dropped: 0, duplicate: 0, stale: 0, future: 0, resyncs: 0, mismatches: 0 };

  private readonly local: Clock;
  private readonly player: PlayerPort;
  private readonly sendRaw: (msg: SyncMessage) => boolean;
  private readonly T: SyncTiming;
  private readonly drift: DriftController;
  private readonly seeded: boolean;

  private base: Snapshot;
  private log: SyncAction[] = [];
  private sorted: SyncAction[] = [];
  private known = new Set<string>();
  private st: PlaybackState;
  private after = new Map<string, PlaybackState>();

  private myN = 0;
  private lastUserN = 0;
  private settledN = 0;
  private peerAckOfMe = 0;
  private peerMax: Ack | null = null;

  private linked = false;
  private everLinked = false;
  private hadPeer = false;
  private synced = false;
  private peerSynced = false;
  private droppedOut = false;
  private wasDroppedOut = false;
  private solo = false;
  private waitChosen = false;
  private lastHeard: number | null = null;
  private peerStatus: StatusMsg | null = null;
  /** The other side's page (actor id from its pings): a new one means a new clock origin. */
  private peerActor: string | null = null;
  /** Viewer: the last link resync said this side had changes of its own. */
  private sentChanged = false;
  private statusSeq = 0;
  private lastStatusKey = '';
  private lastStatusAt = -Infinity;
  private mismatchCount = 0;
  private mismatchSince: number | null = null;

  private cmdPlaying = false;
  private cmdRate = 1;
  private lastSeekTo: number | null = null;
  private startedAt = -Infinity;
  private runWaitSince: number | null = null;
  private holdForWait = false;
  private seekPending = false;
  private seekWaitSince: number | null = null;
  /** Held, and this player could play since then, but has little loaded. */
  private thinSince: number | null = null;
  private driftSeekAt: number | null = null;
  private driftSeekWaited = false;
  /** How long a drift seek leaves the player waiting (learned), seconds: drift seeks aim this far ahead. */
  private seekLeadSec = 0.05;
  private driftSeeks = 0;

  private nudging: { from: number; target: number; press: number; timer: unknown } | null = null;
  private queue: (() => void)[] = [];
  private lastNote: { key: string; note: ActionNote } | null = null;
  private noteSeq = 0;
  private lastViewKey = '';
  private lastStateKey = '';

  private readonly stopTick: () => void;
  private readonly unsubWaiting: () => void;
  private pingTimer: unknown = null;
  private transitionTimer: unknown = null;
  private resyncTimer: unknown = null;
  private dropTimer: unknown = null;
  private waitTimer: unknown = null;
  private disposed = false;
  private busy = false;
  private again = false;

  constructor(o: SyncSessionOptions) {
    this.role = o.role;
    this.local = o.clock;
    this.player = o.player;
    this.sendRaw = o.send;
    this.T = { ...DEFAULT_SYNC_TIMING, ...o.timing };
    this.actor = o.actorId ?? randomActor();
    this.clock = new SharedClock(o.clock, o.role === 'host', o.clockConfig);
    this.drift = new DriftController(o.driftConfig);
    this.seeded = o.initial !== undefined;
    const st0: PlaybackState = o.initial ? { ...o.initial, hold: o.initial.hold ? { ...o.initial.hold } : null } : initialState();
    this.base = { st: st0, since: FAR_PAST };
    this.st = st0;
    this.lastStateKey = this.stateKey();
    this.stopTick = every(this.local, this.T.tickMs, () => this.tick());
    this.unsubWaiting = this.player.onWaitingChange(() => this.afterChange());
  }

  // ---- reading ----

  sharedNow(): number {
    return this.clock.sharedNow();
  }

  /** The shared state (treat as read-only). */
  get state(): PlaybackState {
    return this.st;
  }

  /** Where the movie should be now, seconds. */
  positionNow(): number {
    return expectedPosition(this.st, this.sharedNow());
  }

  /** While ←/→ are held: where the coalesced seek will go. */
  get pendingSeekTarget(): number | null {
    return this.nudging?.target ?? null;
  }

  get view(): SyncView {
    return this.computeView();
  }

  stats(): SyncStats {
    return {
      offsetMs: this.clock.appliedOffset,
      errorBoundMs: this.clock.errorBound,
      clockReady: this.clock.ready,
      clockJumps: this.clock.jumps,
      minRttMs: this.clock.minRtt,
      leadMs: this.lead(),
      drift: this.drift.getStats(),
      driftSeeks: this.driftSeeks,
      ver: this.st.ver,
      ep: this.st.ep,
      logLength: this.log.length,
      counters: { ...this.counters },
    };
  }

  // ---- what people do ----

  play(): void {
    this.user(() => this.playFromHere());
  }

  /** Play; at the end of the movie, from the start. */
  private playFromHere(): void {
    if (this.atEnd(this.st.pos) && !isRunning(this.st, this.sharedNow())) this.issue('seek', { to: 0, from: this.st.pos }, false);
    this.issue('play', {}, false);
  }

  pause(): void {
    this.user(() => this.issue('pause', {}, false));
  }

  /** Space / K: play or pause; during the "Back in 2" countdown it starts at once. */
  togglePlay(): void {
    this.user(() => {
      const s = this.st;
      const countingDown = s.playing && !s.hold && s.cd && this.sharedNow() < s.at;
      if (!s.playing || countingDown) this.playFromHere();
      else this.issue('pause', {}, false);
    });
  }

  /** Jump to a position (seek bar, Home/End). */
  seek(to: number): void {
    this.user(() => {
      this.flushNudge();
      this.issue('seek', { to: this.clampPos(to), from: this.positionNow() }, false);
    });
  }

  /**
   * One ←/→ step (key down, or a key repeat while held). Steps coalesce into one seek: call nudgeEnd() on
   * key-up, and the seek goes 400 ms later (more taps meanwhile add up); without a key-up it goes 1.5 s
   * after the last step.
   */
  nudge(deltaSec: number): void {
    this.user(() => {
      const now = this.sharedNow();
      if (!this.nudging) {
        const p = this.positionNow();
        this.nudging = { from: p, target: p, press: now, timer: null };
      }
      const n = this.nudging;
      n.target = this.clampPos(n.target + deltaSec);
      n.press = now;
      this.armNudge(this.T.nudgeHoldMaxMs);
    });
  }

  /** ←/→ let go. */
  nudgeEnd(): void {
    this.user(() => {
      if (this.nudging) this.armNudge(this.T.nudgeQuietMs);
    });
  }

  private armNudge(ms: number): void {
    const n = this.nudging;
    if (!n) return;
    if (n.timer !== null) this.local.clearTimeout(n.timer);
    n.timer = this.local.setTimeout(() => this.user(() => this.flushNudge()), ms);
  }

  private clampPos(x: number): number {
    const d = this.player.duration();
    return Math.max(0, d !== null && Number.isFinite(d) ? Math.min(d, x) : x);
  }

  private atEnd(pos: number, tol = this.T.endTolSec): boolean {
    const d = this.player.duration();
    return d !== null && Number.isFinite(d) && pos >= d - tol;
  }

  /** Dropped out: keep listening for the other person, no time limit. */
  chooseWait(): boolean {
    if (!this.droppedOut || this.linked) return false;
    this.waitChosen = true;
    this.updateView();
    return true;
  }

  /** Dropped out, host only: carry on alone. When the viewer comes back they join at the host's spot. */
  chooseAlone(): boolean {
    if (this.role !== 'host' || !this.droppedOut || this.linked) return false;
    this.solo = true;
    this.waitChosen = false;
    if (this.st.hold) this.issue('release', { cd: false }, false);
    else this.afterChange();
    return true;
  }

  // ---- what the room says ----

  /** A room `message` event with t === 'sync'. Anything malformed is counted and dropped. */
  receive(raw: unknown): void {
    if (this.disposed) return;
    const m = parseSyncMessage(raw);
    if (!m) {
      this.counters.dropped++;
      return;
    }
    this.counters.received++;
    this.lastHeard = this.sharedNow();
    switch (m.k) {
      case 'ping':
        this.seePeer(m.by);
        this.send({ k: 'pong', by: this.actor, ...this.clock.answer(m), ack: this.peerMax });
        this.takeAck(m.ack);
        if (this.role === 'viewer') this.checkDigest(m.dig);
        break;
      case 'pong':
        this.seePeer(m.by);
        this.clock.onPong(m);
        this.takeAck(m.ack);
        break;
      case 'action':
        if (m.a.r === this.role || m.a.by === this.actor) {
          this.counters.dropped++;
          break;
        }
        if (this.addAction(m.a, false)) this.afterChange();
        break;
      case 'status':
        this.onStatus(m);
        break;
      case 'resync':
        this.onResync(m);
        break;
      case 'state':
        this.onState(m);
        break;
    }
    this.flushQueue();
  }

  /** The other side is a new page (a reload): its clock has a new origin, so start the estimate again. */
  private seePeer(by: string): void {
    if (this.peerActor === by) return;
    if (this.peerActor !== null) {
      this.clock.reset();
      this.peerStatus = null;
    }
    this.peerActor = by;
  }

  /** The link to the other person is up: peer-connected or link-restored. */
  linkUp(): void {
    if (this.linked || this.disposed) return;
    this.linked = true;
    this.everLinked = true;
    this.wasDroppedOut = this.droppedOut;
    this.droppedOut = false;
    this.waitChosen = false;
    this.solo = false;
    this.clearTimer('dropTimer');
    this.peerStatus = null;
    this.peerSynced = false;
    this.synced = false;
    this.mismatchCount = 0;
    this.mismatchSince = null;
    this.lastStatusKey = '';
    this.lastHeard = this.sharedNow();
    this.clock.revalidate();
    this.schedulePing(0);
    if (this.role === 'viewer') this.sendResync('link');
    this.afterChange();
  }

  /** The link dropped: link-lost. Both hold; after droppedOutMs it is "dropped out". */
  linkDown(): void {
    if (!this.linked || this.disposed) return;
    this.linked = false;
    this.peerStatus = null;
    this.peerSynced = false;
    this.synced = false;
    this.clearTimer('pingTimer');
    this.clearTimer('resyncTimer');
    this.dropTimer = this.local.setTimeout(() => {
      this.dropTimer = null;
      if (!this.linked) {
        this.droppedOut = true;
        this.updateView();
      }
    }, this.T.droppedOutMs);
    const queued = this.queue;
    this.queue = [];
    const s = this.st;
    if (s.playing) {
      const now = this.sharedNow();
      const t = this.lastHeard !== null && now - this.lastHeard > this.T.silenceGraceMs ? this.lastHeard : now;
      this.issue('hold', { why: 'link', pos: expectedPosition(s, t) }, true);
    }
    for (const op of queued) op();
    this.afterChange();
  }

  /** The other person left on purpose (peer-left, reason bye): "dropped out" at once. */
  peerLeft(): void {
    this.linkDown();
    this.clearTimer('dropTimer');
    this.droppedOut = true;
    this.updateView();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.stopTick();
    this.unsubWaiting();
    for (const t of ['pingTimer', 'transitionTimer', 'resyncTimer', 'dropTimer', 'waitTimer'] as const) this.clearTimer(t);
    if (this.nudging?.timer) this.local.clearTimeout(this.nudging.timer);
    this.events.clear();
  }

  // ---- actions and the log ----

  private user(op: () => void): void {
    if (this.disposed) return;
    // While the viewer waits for the host's state after a (re)connect, or for its clock to agree with
    // the host's again, actions wait too (a few round trips), so they are never stamped on a wrong clock.
    if (this.mustQueue()) this.queue.push(op);
    else op();
  }

  private mustQueue(): boolean {
    return this.role === 'viewer' && this.linked && (!this.synced || !this.clock.ready);
  }

  private flushQueue(): void {
    if (!this.queue.length || this.mustQueue() || this.disposed) return;
    const queued = this.queue;
    this.queue = [];
    for (const op of queued) op();
  }

  private flushNudge(): void {
    const n = this.nudging;
    if (!n) return;
    if (n.timer !== null) this.local.clearTimeout(n.timer);
    this.nudging = null;
    this.issue('seek', { to: n.target, from: n.from }, false, n.press);
  }

  private lead(): number {
    const r = this.clock.recentMaxRtt;
    if (r === null) return this.T.defaultLeadMs;
    return Math.min(this.T.maxLeadMs, Math.max(this.T.minLeadMs, r / 2 + this.T.leadExtraMs));
  }

  private issue(kind: ActionKind, fields: Partial<SyncAction>, sys: boolean, press?: number): void {
    const now = this.sharedNow();
    // A coalesced seek keeps the time of its last step, unless it waited (a resync) past the base or for long.
    const p = press !== undefined && press > this.base.since && now - press < 5000 ? press : now;
    const eff = kind === 'hold' ? now : kind === 'release' ? now + (fields.cd ? this.T.countdownMs : this.lead()) : Math.max(p, now) + this.lead();
    const a: SyncAction = { ...fields, by: this.actor, r: this.role, n: ++this.myN, kind, press: p, eff, sys };
    if (!sys) this.lastUserN = a.n;
    if (!this.addAction(a, true)) return;
    if (this.linked && (this.role === 'host' || this.synced)) this.send({ k: 'action', a });
    this.afterChange();
  }

  private addAction(a: SyncAction, local: boolean): boolean {
    const key = actionKey(a);
    if (this.known.has(key)) {
      this.counters.duplicate++;
      return false;
    }
    if (!local && (!this.peerMax || this.peerMax.by !== a.by || a.n > this.peerMax.n)) {
      this.peerMax = { by: a.by, n: this.peerMax?.by === a.by ? Math.max(this.peerMax.n, a.n) : a.n };
    }
    if (a.press <= this.base.since) {
      this.counters.stale++;
      return false;
    }
    // Pressed far in this side's future: stamped on a wrong clock. Refused (the state check heals the difference).
    if (!local && this.clock.ready && a.press > this.sharedNow() + this.T.maxAheadMs + this.clock.errorBound) {
      this.counters.future++;
      return false;
    }
    this.known.add(key);
    this.log.push(a);
    this.recompute();
    if (!a.sys && NOTE_KINDS.includes(a.kind)) this.noteFor(a);
    return true;
  }

  private recompute(): void {
    const r = foldActions(this.base, this.log);
    this.st = r.state;
    this.after = r.after;
    this.sorted = r.sorted;
  }

  private prune(): void {
    const cutoff = this.sharedNow() - this.T.pruneAfterMs;
    if (!this.log.some((a) => a.press <= cutoff)) return;
    const old = this.log.filter((a) => a.press <= cutoff);
    this.base = { st: foldActions(this.base, old).state, since: cutoff };
    this.log = this.log.filter((a) => a.press > cutoff);
    for (const a of old) this.known.delete(actionKey(a));
    this.recompute();
  }

  private adopt(snap: Snapshot): void {
    // The snapshot replaces the whole log: entries kept from before could be on another page's timeline
    // (a reload) and would be folded twice. Anything pressed after it arrives as a new action.
    this.base = { st: { ...snap.st, hold: snap.st.hold ? { ...snap.st.hold } : null }, since: snap.since };
    this.log = [];
    this.known = new Set();
    this.settledN = this.myN;
    this.lastSeekTo = null;
    this.holdForWait = false;
    this.runWaitSince = null;
    this.recompute();
  }

  private hasUnsettled(): boolean {
    return this.lastUserN > Math.max(this.peerAckOfMe, this.settledN);
  }

  private isFresh(): boolean {
    return !this.seeded && this.base.st.ep === 0 && this.base.st.ver === 0 && this.log.length === 0;
  }

  private takeAck(ack: Ack | null): void {
    if (ack && ack.by === this.actor && ack.n > this.peerAckOfMe) this.peerAckOfMe = ack.n;
  }

  // ---- notes ----

  private whoOf(r: Role): Who {
    return r === this.role ? 'you' : 'them';
  }

  private ref(a: SyncAction): NoteRef {
    const r: NoteRef = { kind: a.kind as NoteKind, who: this.whoOf(a.r) };
    if (a.kind === 'seek') r.to = Math.max(0, a.to ?? 0);
    return r;
  }

  private noteAt(a: SyncAction): number {
    if (a.kind === 'seek') return Math.max(0, a.to ?? 0);
    return this.after.get(actionKey(a))?.pos ?? 0;
  }

  private noteFor(a: SyncAction): void {
    const key = actionKey(a);
    const users = this.sorted.filter((x) => !x.sys && NOTE_KINDS.includes(x.kind));
    const idx = users.findIndex((x) => actionKey(x) === key);
    const latest = users[users.length - 1];
    const ln = this.lastNote;
    if (actionKey(latest) !== key) {
      // An older action arrived late (messages crossed): it lost. It can only add "just after" to the winner's note.
      if (ln && ln.key === actionKey(latest)) {
        // The fold changed under the winner: its spot can move (a pause lands where the new order says).
        const at = this.noteAt(latest);
        const justAfter = !ln.note.justAfter && latest.r !== a.r && latest.press - a.press < this.T.justAfterMs ? this.ref(a) : ln.note.justAfter;
        if (at !== ln.note.at || justAfter !== ln.note.justAfter) {
          ln.note = { ...ln.note, at, justAfter };
          this.events.emit('note', ln.note);
        }
      }
      return;
    }
    const prev = idx > 0 ? users[idx - 1] : undefined;
    const at = this.noteAt(a);
    if (prev && ln && ln.key === actionKey(prev) && prev.r === a.r && prev.kind === a.kind && a.press - prev.press < this.T.mergeMs) {
      const note: ActionNote = { ...ln.note, at, merged: a.kind === 'seek' || ln.note.merged };
      this.lastNote = { key, note };
      this.events.emit('note', note);
      return;
    }
    const justAfter = prev && prev.r !== a.r && a.press - prev.press < this.T.justAfterMs ? this.ref(prev) : null;
    const note: ActionNote = { type: 'action', id: ++this.noteSeq, kind: a.kind as NoteKind, who: this.whoOf(a.r), at, merged: false, justAfter };
    if (a.kind === 'seek' && a.from !== undefined) note.from = a.from;
    this.lastNote = { key, note };
    this.events.emit('note', note);
  }

  // ---- messages ----

  private send(body: SyncBody): void {
    if (!this.linked) return;
    if (this.sendRaw({ v: 1, t: 'sync', ...body } as SyncMessage)) this.counters.sent++;
  }

  private schedulePing(delay: number): void {
    this.clearTimer('pingTimer');
    this.pingTimer = this.local.setTimeout(() => {
      this.pingTimer = null;
      if (!this.linked || this.disposed) return;
      const p = this.clock.makePing();
      const dig: Digest = { ep: this.st.ep, ver: this.st.ver, h: stateDigest(this.st) };
      this.send({ k: 'ping', by: this.actor, id: p.id, t0: p.t0, ack: this.peerMax, dig });
      this.schedulePing(this.clock.nextPingDelay());
    }, delay);
  }

  private sendStatus(repeat: boolean): void {
    if (!this.linked) return;
    // Not ready either while this side's clock is not: a start it cannot time would be out of step.
    const loading = this.stillLoads();
    const w = loading || !this.clock.ready;
    const why = loading ? (this.seekPending ? 'seek' : 'data') : w ? 'clock' : null;
    const key = `${w}|${why}|${this.st.ep}|${this.st.ver}`;
    const t = this.local.now();
    if (key === this.lastStatusKey && (!repeat || t - this.lastStatusAt < this.T.statusRepeatMs)) return;
    this.lastStatusKey = key;
    this.lastStatusAt = t;
    this.send({ k: 'status', by: this.actor, seq: ++this.statusSeq, waiting: w, why, ep: this.st.ep, ver: this.st.ver });
  }

  private onStatus(m: StatusMsg): void {
    const p = this.peerStatus;
    if (p && p.by === m.by && m.seq <= p.seq) return;
    this.peerStatus = m;
    this.checkRelease();
    this.updateView();
  }

  private checkDigest(d: Digest): void {
    if (!this.synced || !this.linked) return;
    const s = this.st;
    if (d.ep === s.ep && d.ver === s.ver && d.h === stateDigest(s)) {
      this.mismatchCount = 0;
      this.mismatchSince = null;
      return;
    }
    this.mismatchCount++;
    const t = this.local.now();
    if (this.mismatchSince === null) this.mismatchSince = t;
    if (this.mismatchCount >= 3 && t - this.mismatchSince >= this.T.mismatchMs) {
      this.mismatchCount = 0;
      this.mismatchSince = null;
      this.counters.mismatches++;
      this.synced = false;
      this.sendResync('mismatch');
    }
  }

  private sendResync(cause: 'link' | 'mismatch'): void {
    if (!this.linked) return;
    this.counters.resyncs++;
    const changed = this.hasUnsettled();
    if (cause === 'link') this.sentChanged = changed;
    this.send({ k: 'resync', snap: { st: this.st, since: this.base.since }, changed, fresh: this.isFresh(), cause });
    this.clearTimer('resyncTimer');
    this.resyncTimer = this.local.setTimeout(() => {
      this.resyncTimer = null;
      if (this.linked && !this.synced) this.sendResync(cause);
    }, this.T.resyncRetryMs);
  }

  /** Host: the viewer's state after a (re)connect. Decides the state both carry on from. */
  private onResync(m: ResyncMsg): void {
    if (this.role !== 'host') return;
    const now = this.sharedNow();
    const mine = this.st;
    const theirs = m.snap.st;
    let viewerWins = false;
    if (m.cause === 'link') {
      if (this.isFresh() && !m.fresh) viewerWins = true;
      else if (!this.wasDroppedOut && m.changed && !this.hasUnsettled()) viewerWins = true;
    }
    let chosen = viewerWins ? theirs : mine;
    if (m.cause === 'link' && chosen.playing && !chosen.hold) {
      // Playing (the host carried on alone): hold where the host is until the viewer has the spot, then
      // carry on without a countdown (like a seek: the viewer joins, nobody's movie was stopped).
      const pos = !viewerWins && this.cmdPlaying ? this.player.position() : expectedPosition(chosen, now);
      chosen = { ...chosen, pos, at: now, hold: { why: 'seek', who: 'host' }, cd: false };
    } else if (!isRunning(chosen, now)) {
      // Re-anchor on the host's timeline now: the viewer's `at` may be on an old one (a host reload).
      chosen = { ...chosen, at: now, cd: false };
    }
    const snap: Snapshot = { st: { ...chosen, ep: Math.max(mine.ep, theirs.ep) + 1 }, since: now };
    const theirPos = expectedPosition(theirs, now);
    const reconnect = m.cause === 'link' && this.hadPeer;
    this.adopt(snap);
    this.peerSynced = true;
    this.hadPeer = true;
    this.wasDroppedOut = false;
    this.send({ k: 'state', snap, cause: m.cause, kept: viewerWins });
    if (reconnect) this.backNote('them', Math.abs(snap.st.pos - theirPos));
    this.afterChange();
  }

  /** Viewer: the host's state to carry on from. */
  private onState(m: StateMsg): void {
    if (this.role !== 'viewer') return;
    if (m.snap.st.ep <= this.base.st.ep) {
      this.counters.stale++;
      return;
    }
    const before = this.positionNow();
    const reconnect = m.cause === 'link' && this.hadPeer;
    this.adopt(m.snap);
    this.synced = true;
    this.hadPeer = true;
    this.mismatchCount = 0;
    this.mismatchSince = null;
    this.clearTimer('resyncTimer');
    if (reconnect) this.backNote('you', Math.abs(m.snap.st.pos - before));
    if (m.cause === 'link' && this.sentChanged && !m.kept) this.events.emit('note', { type: 'undone', id: ++this.noteSeq });
    this.sentChanged = false;
    this.afterChange();
    this.flushQueue();
  }

  private backNote(jumped: Who, missed: number): void {
    this.events.emit('note', { type: 'back', id: ++this.noteSeq, jumped, missedSec: missed >= 2 ? missed : 0 });
  }

  // ---- driving the player ----

  private tick(): void {
    if (this.disposed) return;
    this.prune();
    this.flushQueue();
    this.afterChange();
    this.driftStep();
    this.sendStatus(true);
  }

  /** Re-evaluates everything after any change. Re-entrant calls (a player event fired inside seek()) run as another round. */
  private afterChange(): void {
    if (this.disposed) return;
    if (this.busy) {
      this.again = true;
      return;
    }
    this.busy = true;
    try {
      let rounds = 0;
      do {
        this.again = false;
        this.step();
      } while (this.again && ++rounds < 10 && !this.disposed);
    } finally {
      this.busy = false;
    }
  }

  private step(): void {
    this.reconcile();
    this.checkEnd();
    this.checkWaiting();
    this.checkRelease();
    this.sendStatus(false);
    const k = this.stateKey();
    if (k !== this.lastStateKey) {
      this.lastStateKey = k;
      this.events.emit('state', this.st);
    }
    this.updateView();
  }

  private stateKey(): string {
    return `${this.st.ep}|${this.st.ver}|${stateDigest(this.st)}`;
  }

  /** Makes the player do what the state says now. */
  private reconcile(): void {
    const s = this.st;
    const now = this.sharedNow();
    const p = this.player;
    if (isRunning(s, now)) {
      if (!this.cmdPlaying) {
        const exp = expectedPosition(s, now);
        if (Math.abs(p.position() - exp) > this.T.startSeekTolSec) this.seekPlayer(exp);
        this.lastSeekTo = null;
        p.play();
        this.cmdPlaying = true;
        this.startedAt = this.local.now();
        this.drift.reset(this.local.now());
      }
    } else if (!s.playing && !s.hold && now < s.at && this.cmdPlaying) {
      // A pause that takes effect at s.at: keep playing until then, so both stop on the same frame.
    } else {
      if (this.cmdPlaying) {
        p.pause();
        this.cmdPlaying = false;
      }
      this.setRate(1);
      if (this.lastSeekTo !== s.pos && Math.abs(p.position() - s.pos) > this.T.pauseSeekTolSec) this.seekPlayer(s.pos);
    }
    this.clearTimer('transitionTimer');
    let next: number | null = s.at > now && !s.hold && (s.playing || this.cmdPlaying) ? s.at : null;
    const d = this.player.duration();
    if (this.role === 'host' && s.playing && !s.hold && d !== null && Number.isFinite(d)) {
      const endAt = Math.max(s.at, now) + (d - expectedPosition(s, Math.max(s.at, now))) * 1000;
      if (endAt > now && (next === null || endAt < next)) next = endAt;
    }
    if (next !== null) {
      this.transitionTimer = this.local.setTimeout(() => {
        this.transitionTimer = null;
        this.afterChange();
      }, Math.max(1, Math.ceil(next - now)));
    }
  }

  /** Host: the movie reached its end: stop both there ("ended"). */
  private checkEnd(): void {
    if (this.role !== 'host') return;
    const s = this.st;
    const now = this.sharedNow();
    const d = this.player.duration();
    if (!isRunning(s, now) || d === null || !Number.isFinite(d)) return;
    if (expectedPosition(s, now) >= d - this.T.endTolSec) this.issue('pause', { pos: d }, true);
  }

  /** Near the end of the movie: a player waits there (nothing after the end), and drift does not matter. */
  private nearEnd(): boolean {
    return this.atEnd(expectedPosition(this.st, this.sharedNow()), this.T.endGuardSec);
  }

  private seekPlayer(to: number): void {
    this.player.seek(to);
    this.lastSeekTo = to;
    this.seekPending = true;
  }

  private setRate(r: number): void {
    if (this.cmdRate === r) return;
    this.cmdRate = r;
    this.player.setRate(r);
  }

  /** A waiting player: after a seek, hold both at once (no card); otherwise after bufferHoldMs ("catching up"). */
  private checkWaiting(): void {
    const t0 = this.local.now();
    if (this.player.waiting && this.driftSeekAt !== null) this.driftSeekWaited = true;
    if (!this.player.waiting || this.nearEnd()) {
      if (this.driftSeekAt !== null && this.driftSeekWaited) {
        // Learn how long a drift seek leaves the player waiting, so the next one aims that far ahead.
        const waited = Math.min(1, (t0 - this.driftSeekAt) / 1000);
        this.seekLeadSec = 0.6 * this.seekLeadSec + 0.4 * waited;
      }
      this.driftSeekAt = null;
      this.driftSeekWaited = false;
      this.seekPending = false;
      this.seekWaitSince = null;
      this.runWaitSince = null;
      this.holdForWait = false;
      this.clearTimer('waitTimer');
      return;
    }
    // A seek's refetch that takes too long is a wait like any other: "catching up", with choices after 10 s.
    if (this.st.hold?.why === 'seek') {
      if (this.seekWaitSince === null) this.seekWaitSince = t0;
      if (t0 - this.seekWaitSince >= this.T.seekStuckMs) {
        this.seekWaitSince = null;
        this.seekPending = false;
        this.issue('hold', { why: 'buffering' }, true);
        return;
      }
    } else {
      this.seekWaitSince = null;
    }
    if (!isRunning(this.st, this.sharedNow())) {
      this.runWaitSince = null;
      this.holdForWait = false;
      this.clearTimer('waitTimer');
      return;
    }
    const t = this.local.now();
    if (this.runWaitSince === null) {
      this.runWaitSince = t;
      this.waitTimer = this.local.setTimeout(() => {
        this.waitTimer = null;
        this.afterChange();
      }, this.T.bufferHoldMs);
    }
    if (this.holdForWait) return;
    if (this.seekPending) {
      this.holdForWait = true;
      this.issue('hold', { why: 'seek', pos: this.player.position() }, true);
    } else if (t - this.runWaitSince >= this.T.bufferHoldMs) {
      this.holdForWait = true;
      this.issue('hold', { why: 'buffering', pos: this.player.position() }, true);
    }
  }

  /** Not ready to go on: the player waits, or it is held with too little loaded to go on for a while. */
  private stillLoads(): boolean {
    const hold = this.st.hold;
    if (this.player.waiting || !hold) {
      this.thinSince = null;
      return this.player.waiting;
    }
    const ahead = this.player.ahead?.() ?? null;
    if (ahead === null) return false;
    const d = this.player.duration();
    const left = d !== null && Number.isFinite(d) ? d - this.player.position() - 1 : Infinity;
    if (ahead >= Math.min(left, hold.why === 'buffering' ? this.T.bufferCushionSec : this.T.seekCushionSec)) return false;
    this.thinSince ??= this.local.now();
    return this.local.now() - this.thinSince < this.T.cushionMaxMs;
  }

  /**
   * Host: lift a hold once both sides can play, or the host alone: when it chose to carry on alone, or when
   * nobody has watched with it yet.
   */
  private checkRelease(): void {
    if (this.role !== 'host') return;
    const s = this.st;
    if (!s.hold || this.stillLoads()) return;
    const ps = this.peerStatus;
    const alone = this.solo || (!this.linked && !this.everLinked);
    const peerOk = alone || (this.linked && this.peerSynced && ps !== null && !ps.waiting && ps.ep === s.ep && ps.ver === s.ver);
    if (!peerOk) return;
    this.issue('release', { cd: s.playing && s.hold.why !== 'seek' }, true);
  }

  private driftStep(): void {
    const s = this.st;
    const now = this.sharedNow();
    const t = this.local.now();
    const ok = isRunning(s, now) && this.cmdPlaying && !this.player.waiting && this.clock.ready && t - this.startedAt >= this.T.startSettleMs && !this.nearEnd();
    if (!ok) {
      this.setRate(1);
      this.drift.reset(t);
      return;
    }
    const d = this.drift.sample(t, this.player.position(), expectedPosition(s, now));
    if (d.kind === 'rate') this.setRate(d.rate);
    else if (d.kind === 'seek') {
      this.setRate(1);
      this.driftSeekAt = t;
      this.driftSeekWaited = false;
      this.player.seek(this.clampPos(d.to + this.seekLeadSec));
      this.lastSeekTo = null;
      this.driftSeeks++;
    }
  }

  // ---- view ----

  private computeView(): SyncView {
    const s = this.st;
    const now = this.sharedNow();
    let phase: SyncPhase;
    if (this.everLinked && !this.linked && !this.solo) phase = this.droppedOut ? 'dropped-out' : 'reconnecting';
    else if (this.role === 'viewer' && this.linked && !this.synced && this.hadPeer) phase = 'reconnecting';
    else if (s.hold) phase = s.hold.why === 'seek' ? 'seeking' : s.hold.why === 'buffering' ? 'catching-up' : 'reconnecting';
    else if (s.playing && now < s.at) phase = s.cd ? 'countdown' : 'starting';
    else if (!s.playing && this.atEnd(s.pos)) phase = 'ended';
    else phase = s.playing ? 'playing' : 'paused';
    const dropped = phase === 'dropped-out';
    return {
      phase,
      waiting: phase === 'catching-up' && s.hold ? this.whoOf(s.hold.who) : null,
      loading: phase === 'paused' || phase === 'seeking' ? this.whoLoads() : null,
      heldSince: s.hold ? s.at : null,
      startsAt: phase === 'countdown' || phase === 'starting' ? s.at : null,
      choices: dropped && !this.waitChosen ? (this.role === 'host' ? ['wait', 'alone'] : ['wait']) : [],
      waitingForPeer: dropped && this.waitChosen,
      solo: this.solo,
      linked: this.linked,
      clockReady: this.clock.ready,
    };
  }

  private whoLoads(): Who | null {
    if (this.stillLoads()) return 'you';
    const ps = this.peerStatus;
    return this.linked && ps !== null && ps.waiting && ps.why !== 'clock' && ps.ep === this.st.ep && ps.ver === this.st.ver ? 'them' : null;
  }

  private updateView(): void {
    const v = this.computeView();
    const key = JSON.stringify(v);
    if (key === this.lastViewKey) return;
    this.lastViewKey = key;
    this.events.emit('view', v);
  }

  private clearTimer(name: 'pingTimer' | 'transitionTimer' | 'resyncTimer' | 'dropTimer' | 'waitTimer'): void {
    if (this[name] !== null) {
      this.local.clearTimeout(this[name]);
      this[name] = null;
    }
  }
}
