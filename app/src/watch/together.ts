// Watching together: one SyncSession on the room, driving this side's player through a PlayerPort.
//
// - Messages: the room's `message` events with t 'sync' go to the session; t 'watch' carries each
//   side's position once a second (for the gap shown to people and to the stats hook) and "stop".
// - When the sync link is up:
//   - Viewer: when it starts watching while the room is linked, and on every peer-connected or
//     link-restored. Its session then asks the host for the state (resync) until it gets an answer.
//   - Host: when the viewer's first sync message arrives. A viewer that has not started watching never
//     holds the host up (no buffering holds waiting for its status, no pings).
//   - Either side: on the other side's "start" (sent when it starts watching and on every reconnect),
//     and when a sync message arrives while down (the other side started again after a "stop").
// - Down: link-lost -> linkDown (both hold, "reconnecting"); peer-left with reason bye, or "stop" ->
//   peerLeft ("dropped out" at once); other peer-left reasons -> linkDown.
// - The host's playback is the time base: its shared clock is its own clock.
import { type Clock, realClock } from '../net/channel.ts';
import type { Role, Room } from '../net/index.ts';
import { type PlayerPort, SyncSession, type SyncSessionOptions } from '../sync/session.ts';
import { type PlaybackState, expectedPosition, initialState } from '../sync/state.ts';
import { type PosMsg, WATCH_TYPE, parseWatchMessage } from './messages.ts';

export type WatchRoom = Pick<Room, 'events' | 'send' | 'linked'>;

/** A PlayerPort that may also say whether the picture is moving and at what rate (MediaPort does). */
export type WatchPort = PlayerPort & { readonly moving?: boolean; readonly rate?: number };

export interface WatchTogetherOptions {
  role: Role;
  room: WatchRoom;
  port: WatchPort;
  /** This side's monotonic clock (default performance.now()). */
  clock?: Clock;
  /** The state to start from, e.g. the host's player already playing (see stateFromPort). */
  initial?: PlaybackState;
  /** How often each side sends its position (ms). */
  posIntervalMs?: number;
  /** Seconds loaded ahead, told to the other side with the position. */
  aheadSec?: () => number | null;
  timing?: SyncSessionOptions['timing'];
  clockConfig?: SyncSessionOptions['clockConfig'];
  driftConfig?: SyncSessionOptions['driftConfig'];
}

/** One seek of this side's player, timed from the moment sync commanded it. */
export interface SeekRecord {
  fromSec: number;
  toSec: number;
  /** Local ms when the player was told to seek. */
  at: number;
  /** The first window at the new spot arrived (viewer: from the cache or the host), ms after `at`. */
  firstWindowMs: number | null;
  /** ...and was appended to the player, ms after `at`. */
  appendedMs: number | null;
  /** The player could play there (not waiting), ms after `at`. */
  readyMs: number | null;
  /** The picture moved again (both sides started), ms after `at`; null while paused. */
  playingMs: number | null;
}

export interface GapStats {
  /** The last gap to the other side (ms, positive: this side is ahead), or null. */
  lastMs: number | null;
  samples: number;
  p50Ms: number | null;
  p95Ms: number | null;
  maxMs: number | null;
}

export interface WatchStats {
  role: Role;
  /** Shared clock ms when these numbers were read. */
  sharedNowMs: number;
  /** This player's position (movie seconds) at sharedNowMs. */
  positionSec: number;
  /** Where the shared state says the movie is at sharedNowMs. */
  expectedSec: number;
  moving: boolean;
  rate: number;
  phase: string;
  linked: boolean;
  clockReady: boolean;
  /** Viewer: the estimated offset of the host's clock (ms) and its error bound. Host: 0 and 0. */
  offsetMs: number;
  errorBoundMs: number;
  minRttMs: number | null;
  rateNudges: number;
  hardSeeks: number;
  driftSeeks: number;
  resyncs: number;
  mismatches: number;
  /** Gap to the other side, measured from its position messages while both were moving. */
  gap: GapStats;
  /** The other side's last position message. */
  peer: { posSec: number; atMs: number; moving: boolean; rate: number; errorBoundMs: number; ageMs: number } | null;
  seeks: SeekRecord[];
}

/** Seeks shorter than this are drift corrections, not timed. */
const TIMED_SEEK_SEC = 1;
const MAX_GAP_SAMPLES = 3600;
const MAX_SEEKS = 30;

/** A state that continues what the player is doing now (the host attaching sync to a movie already playing). */
export function stateFromPort(port: WatchPort, playing: boolean, nowMs: number): PlaybackState {
  return { ...initialState(), playing, pos: port.position(), at: nowMs };
}

const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))];

export class WatchTogether {
  readonly session: SyncSession;
  readonly role: Role;
  private readonly room: WatchRoom;
  private readonly port: WatchPort;
  private readonly clock: Clock;
  private readonly offs: (() => void)[] = [];
  private linked = false;
  private disposed = false;
  private posTimer: unknown = null;
  private seekTimer: unknown = null;
  private readonly posIntervalMs: number;
  private readonly aheadSec: () => number | null;
  private peerPos: (PosMsg & { receivedAt: number }) | null = null;
  private gaps: number[] = [];
  private lastGap: number | null = null;
  private readonly seekLog: SeekRecord[] = [];
  private open: SeekRecord | null = null;

  constructor(o: WatchTogetherOptions) {
    this.role = o.role;
    this.room = o.room;
    this.port = o.port;
    this.clock = o.clock ?? realClock;
    this.posIntervalMs = o.posIntervalMs ?? 1000;
    this.aheadSec = o.aheadSec ?? (() => null);
    const port = o.port;
    // The session sees the port through this, so every seek it commands is timed.
    const seen: PlayerPort = {
      position: () => port.position(),
      ahead: () => port.ahead?.() ?? null,
      get waiting() {
        return port.waiting;
      },
      play: () => port.play(),
      pause: () => port.pause(),
      seek: (sec) => {
        const from = port.position();
        port.seek(sec);
        this.beginSeek(from, sec);
      },
      setRate: (r) => port.setRate(r),
      onWaitingChange: (fn) => port.onWaitingChange(fn),
      duration: () => port.duration(),
    };
    this.session = new SyncSession({
      role: o.role,
      clock: this.clock,
      player: seen,
      send: (m) => this.room.send(m as unknown as { t: string; [field: string]: unknown }),
      initial: o.initial,
      timing: o.timing,
      clockConfig: o.clockConfig,
      driftConfig: o.driftConfig,
    });
    const ev = o.room.events;
    this.offs.push(
      ev.on('message', (m) => this.onMessage(m)),
      ev.on('peer-connected', () => this.announce()),
      ev.on('link-restored', () => this.announce()),
      ev.on('link-lost', () => this.unlink(false)),
      ev.on('peer-left', (e) => this.unlink(e.reason === 'bye')),
      port.onWaitingChange(() => this.checkSeek()),
    );
    if (o.room.linked) this.announce();
    this.schedulePos();
  }

  /** How long ago the other side last said where it is (ms), or null: their player is not watching. */
  get peerAgeMs(): number | null {
    return this.peerPos ? this.clock.now() - this.peerPos.receivedAt : null;
  }

  /** Seconds the other side has loaded from its position on, or null: it does not say, or not yet since a jump. */
  get peerAheadSec(): number | null {
    const p = this.peerPos;
    if (p?.ahead === undefined || Math.abs(p.pos - this.session.positionNow()) > 10) return null;
    return p.ahead;
  }

  /** Whether the sync link is up (the other side is watching and the room is linked). */
  get syncLinked(): boolean {
    return this.linked;
  }

  /** The viewer's player: a window is being appended ('start': it has arrived) or was appended ('end'). */
  noteAppend(_index: number, phase: 'start' | 'end'): void {
    const r = this.open;
    if (!r) return;
    const ms = this.clock.now() - r.at;
    if (phase === 'start' && r.firstWindowMs === null) r.firstWindowMs = Math.round(ms);
    if (phase === 'end' && r.appendedMs === null) r.appendedMs = Math.round(ms);
  }

  /** This player's position (movie seconds) at shared time `sharedMs` (extrapolated while it moves). */
  positionAt(sharedMs: number): number {
    const now = this.session.sharedNow();
    const moving = this.isMoving();
    return this.port.position() + (moving ? ((sharedMs - now) / 1000) * (this.port.rate ?? 1) : 0);
  }

  stats(): WatchStats {
    const s = this.session.stats();
    const now = this.session.sharedNow();
    const sorted = [...this.gaps].map(Math.abs).sort((a, b) => a - b);
    const p = this.peerPos;
    return {
      role: this.role,
      sharedNowMs: now,
      positionSec: this.port.position(),
      expectedSec: expectedPosition(this.session.state, now),
      moving: this.isMoving(),
      rate: this.port.rate ?? 1,
      phase: this.session.view.phase,
      linked: this.linked,
      clockReady: s.clockReady,
      offsetMs: s.offsetMs,
      errorBoundMs: s.errorBoundMs,
      minRttMs: s.minRttMs,
      rateNudges: s.drift.rateChanges,
      hardSeeks: s.drift.hardSeeks,
      driftSeeks: s.driftSeeks,
      resyncs: s.counters.resyncs,
      mismatches: s.counters.mismatches,
      gap: {
        lastMs: this.lastGap,
        samples: sorted.length,
        p50Ms: sorted.length ? pct(sorted, 0.5) : null,
        p95Ms: sorted.length ? pct(sorted, 0.95) : null,
        maxMs: sorted.length ? sorted[sorted.length - 1] : null,
      },
      peer: p && { posSec: p.pos, atMs: p.at, moving: p.run, rate: p.rate, errorBoundMs: p.err, ageMs: this.clock.now() - p.receivedAt },
      seeks: this.seekLog.map((r) => ({ ...r })),
    };
  }

  /** Clears the gap samples (e.g. after a seek, to measure the next stretch on its own). */
  resetGap(): void {
    this.gaps = [];
  }

  /** Stops: tells the other side ("stop") and disposes the session. */
  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    if (this.room.linked) this.room.send({ v: 1, t: WATCH_TYPE, k: 'stop' });
    for (const off of this.offs) off();
    if (this.posTimer !== null) this.clock.clearTimeout(this.posTimer);
    if (this.seekTimer !== null) this.clock.clearTimeout(this.seekTimer);
    this.session.dispose();
  }

  // ------------------------------------------------------------------------------------------

  private isMoving(): boolean {
    return this.port.moving ?? (!this.port.waiting && this.session.view.phase === 'playing');
  }

  /** "I am watching" to the other side; the viewer also brings its sync link up (it asks for the state). */
  private announce(): void {
    if (this.disposed || !this.room.linked) return;
    this.room.send({ v: 1, t: WATCH_TYPE, k: 'start' });
    if (this.role === 'viewer') this.link();
  }

  private link(): void {
    if (this.disposed || this.linked || !this.room.linked) return;
    this.linked = true;
    this.session.linkUp();
  }

  private unlink(left: boolean): void {
    if (this.disposed) return;
    this.linked = false;
    this.peerPos = null;
    if (left) this.session.peerLeft();
    else this.session.linkDown();
  }

  private onMessage(m: { t: string; [k: string]: unknown }): void {
    if (this.disposed) return;
    if (m.t === 'sync') {
      // The other side is watching (again): bring the sync link up before it handles the message.
      if (!this.linked) this.link();
      this.session.receive(m);
      return;
    }
    if (m.t !== WATCH_TYPE) return;
    const w = parseWatchMessage(m);
    if (!w) return;
    if (w.k !== 'pos') {
      if (w.k === 'start') this.link();
      else if (this.linked) this.unlink(true);
      return;
    }
    this.peerPos = { ...w, receivedAt: this.clock.now() };
    this.measureGap(w);
  }

  private measureGap(w: PosMsg): void {
    if (!w.run || !this.isMoving() || !this.session.clock.ready) return;
    const now = this.session.sharedNow();
    const theirs = w.pos + ((now - w.at) / 1000) * w.rate;
    const gap = Math.round((this.port.position() - theirs) * 1000 * 10) / 10;
    this.lastGap = gap;
    this.gaps.push(gap);
    if (this.gaps.length > MAX_GAP_SAMPLES) this.gaps.shift();
  }

  private schedulePos(): void {
    this.posTimer = this.clock.setTimeout(() => {
      this.posTimer = null;
      if (this.disposed) return;
      if (this.linked) {
        const s = this.session.stats();
        const ahead = this.aheadSec();
        this.room.send({
          v: 1,
          t: WATCH_TYPE,
          k: 'pos',
          at: this.session.sharedNow(),
          pos: this.port.position(),
          run: this.isMoving(),
          rate: this.port.rate ?? 1,
          err: Math.min(1e9, Number.isFinite(s.errorBoundMs) ? s.errorBoundMs : 1e9),
          ...(ahead === null ? {} : { ahead: Math.round(ahead * 10) / 10 }),
        } satisfies PosMsg);
      }
      this.schedulePos();
    }, this.posIntervalMs);
  }

  /** After the port was told to seek (so `waiting` already says whether it has the new spot). */
  private beginSeek(from: number, to: number): void {
    if (Math.abs(to - from) < TIMED_SEEK_SEC) return;
    this.open = { fromSec: Math.round(from * 10) / 10, toSec: Math.round(to * 10) / 10, at: this.clock.now(), firstWindowMs: null, appendedMs: null, readyMs: null, playingMs: null };
    this.seekLog.push(this.open);
    if (this.seekLog.length > MAX_SEEKS) this.seekLog.shift();
    this.checkSeek();
  }

  /** Times the open seek: ready (not waiting), then moving (both started). Checks every 50 ms until done. */
  private checkSeek(): void {
    const r = this.open;
    if (!r || this.disposed) return;
    const ms = Math.round(this.clock.now() - r.at);
    if (r.readyMs === null && !this.port.waiting) r.readyMs = ms;
    if (r.readyMs !== null && r.playingMs === null && this.isMoving()) r.playingMs = ms;
    const st = this.session.state;
    const done = r.playingMs !== null || (r.readyMs !== null && !st.playing) || ms > 120_000;
    if (done) {
      this.open = null;
      return;
    }
    if (this.seekTimer === null) {
      this.seekTimer = this.clock.setTimeout(() => {
        this.seekTimer = null;
        this.checkSeek();
      }, 50);
    }
  }
}

