// A private room for exactly two people. joinRoom() joins the signaling room (trystero, Nostr, the
// passphrase encrypts signaling), opens the control and bulk channels to the other person, and keeps a
// Link to them alive:
//
// - Retry: a peer that was seen but did not link within connectTimeoutMs (the first attempt failing is
//   normal), or a peer-connect-failed error, makes the room rejoin signaling from scratch (a fresh
//   attempt) with backoff.
//   Signaling stays joined while waiting to retry, so the other side can still find this one; with no
//   one seen at all, there is nothing to retry and it just stays joined.
// - Exactly two: a third person's hello is answered with room-full and their link is closed; they try
//   once more (in case the person they would replace is in fact gone), then see 'room-full'
//   (rejected-us) and stop. The two inside see 'room-full' (rejected-other) and carry on. A newcomer with
//   the same client id as the current peer is that peer reconnecting, not a third one; the client id is
//   kept in sessionStorage, so a reload is the same person.
// - Who gets the seat (the place of the other person), decided by each side when someone says hello:
//   1. The same client id as the seat's: that person on a newer link takes over their own seat.
//   2. Never someone with this side's own role while the seat holds the other role.
//   3. If the seat holds this side's own role (two viewers, two hosts: no pair), someone with the other
//      role takes it at once; the one dropped gets room-full on its live link, which means "keep
//      looking", not "stop".
//   4. Otherwise a newcomer gets the seat only when its holder has been silent for aliveSilenceMs. That
//      holds while this side is reconnecting too: a seat is kept for the person who just dropped.
//   So a working pair always stays together, and a reload (same client id) always gets its seat back.
//   Once a link is live, the other links stop saying hello and only answer.
// - The door (options.door; see door.ts): having the link is not enough. A laptop this room knows walks in, and gets
//   its seat back; for any other the person inside is asked (`door`, answerDoor), once. Until both sides have let
//   each other in nothing is said or heard, and nobody loses a seat. Someone who came by a link and knows no laptop
//   of this room yet takes the one who made the room and lets them in for the right one. While a person is being
//   asked, neither side gives up or rejoins. A full room turns people away without asking.
// - Bye: a Leave frees the seat at once ('peer-left', bye). The bye a page sends as it goes away (closed
//   or reloading; it cannot tell which) keeps the seat: 'link-lost', and 'peer-left' (bye) only if they
//   are not back within pageGoneMs.
// - Reconnect: when the link drops without a bye, the room says 'link-lost', keeps retrying, and when the
//   same person is back on a new link (new session ids) says 'link-restored'.
//   A drop that takes the network with it also takes the relay connections: while they are all down,
//   the room wakes them every relayWakeMs (trystero's own retry delay doubles on every failure, to a
//   minute). Once they are back the attempt carries on (its relays subscribe and announce again). In
//   the drop check the first handshake after the network returns often hangs on the side that answers
//   until trystero gives up on it, 23 s later (most likely it answered an offer from before the drop,
//   sent again by a relay: trystero subscribes from 60 s back), while a fresh attempt links in about a
//   second. So if not linked relinkMs after the relays came back, the room rejoins signaling: the host
//   first, the viewer 1.5 s later, then each every 4 s, so that the two never rejoin together (each
//   would cut the other's handshake).
//   The same hang follows a reload when either side rejoins while the reloaded page's handshake is under
//   way: the other one waits 23 s for an answer to nobody. So a side whose person's page went away stays
//   where it is, and from then on, while not linked, the two rejoin in turns: a page that came back
//   returnMs after it opened, the one that stayed stayMs after the drop, then each every turnEveryMs.
//   After a drop both noticed, the viewer takes the first turn and the host the second. When both pages came
//   back, the viewer goes returnStaggerMs after the host: at the same time, each would cut the other's
//   handshake in every turn. A turn waits until the relays have been open for relinkMs, and
//   for a handshake that got a step further within handshakeMs: on a slow laptop one takes some seconds.
//   Outstanding requests of the
//   old link fail with reason 'link-lost' and its partial windows are dropped; what the other side had
//   asked of this side is void ('cancelled', all). Request ids never repeat within a room, and supply()
//   and failRequest() name the link a request came on, so an answer can never reach a different request.

import { Emitter, every, errText, randomId, randomU32, realClock, type Clock } from './channel.ts';
import { connectionWords, describePair, selectedPair, type PairInfo } from './candidates.ts';
import type { Visitor } from './door.ts';
import type { LaptopKey } from './laptop.ts';
import { Link, type HelloDecision, type LinkEvents, type LinkStats, type PeerHello, type SelfInfo } from './link.ts';
import { NetLog, type LogValue } from './log.ts';
import { isIndex, type Extensions, type Role } from './protocol.ts';
import type { ReassemblerLimits } from './reassembler.ts';
import type { MediaConnection } from './media.ts';
import { chooseRelays } from './relays.ts';
import { DEFAULT_SCHEDULER, type SchedulerConfig } from './scheduler.ts';
import type { PeerChannels, Signaling, SignalingError, SignalingFactory } from './signaling.ts';
import { browserTabs, roomKey, type RoomHold, type TabSeat, type Tabs } from './tabs.ts';
import { createTrysteroSignaling } from './trysteroSignaling.ts';

export const APP_ID = 'popcornsync-app-v1';

/** 'elsewhere': this room is open in another tab of this browser; this one waits (see useThisTab). */
/** 'shut': the person inside did not let this side in. */
export type RoomPhase = 'waiting' | 'connecting' | 'connected' | 'reconnecting' | 'room-full' | 'shut' | 'elsewhere' | 'left';

/** Someone at the door: 'in' asks this person, 'out' waits for the other one, 'shut' was told no. */
export interface DoorView {
  side: 'in' | 'out' | 'shut';
  laptop: string;
  name: string;
  /** The same three figures on both screens. */
  number: string;
}

export interface RoomTiming {
  /** A peer seen but not linked after this long: rejoin signaling. */
  connectTimeoutMs: number;
  /** After a peer-connect-failed error, wait this long for trystero's own retry before rejoining. */
  connectFailedGraceMs: number;
  /** Delays before each rejoin, by consecutive failure count (the last one repeats). */
  retryDelaysMs: number[];
  /** After the link drops, rejoin this soon if nothing else is connecting. */
  lostRetryMs: number;
  /** After the link drops: how often to look at the relay connections. */
  relayCheckMs: number;
  /** Relays all down after the link dropped: wake them this often, for giveUpMs after the drop... */
  relayWakeMs: number;
  /** ...then this often, until relayWakeForMs after the drop. */
  relayWakeSlowMs: number;
  relayWakeForMs: number;
  /**
   * Relays back after all were down and still not linked this long after: rejoin signaling (a fresh
   * attempt), then every relinkEveryMs, at most relinkMax times. The viewer starts relinkStaggerMs
   * later, so the two sides' fresh attempts never start together (each would cut the other's handshake).
   */
  relinkMs: number;
  relinkStaggerMs: number;
  relinkEveryMs: number;
  relinkMax: number;
  /** Not linked since a reload or a drop: the turns in which the two rejoin (see the header). */
  returnMs: number;
  returnStaggerMs: number;
  /** A turn waits this long for a handshake's next step, and at most handshakeMaxMs in all. */
  handshakeMs: number;
  handshakeMaxMs: number;
  stayMs: number;
  turnEveryMs: number;
  /** A link heard from within this long is alive (a newcomer with another client id is then a third person). */
  aliveSilenceMs: number;
  /** A link silent this long is closed. */
  deadSilenceMs: number;
  /** A lost peer not back after this long counts as gone ('peer-left', reason 'lost'). */
  giveUpMs: number;
  /** After a page's bye (closed or reloading), wait this long for them before 'peer-left' (reason 'bye'). */
  pageGoneMs: number;
  statsIntervalMs: number;
  /** Someone heard counts as there for this long: a handshake that fails (25 s), the longest pause, and the next one. */
  nearMs: number;
  /** For this long after a link ended, what is heard may be old. */
  echoMs: number;
}

const PEER_LEFT = 'peer left the room';

export const DEFAULT_TIMING: RoomTiming = {
  connectTimeoutMs: 20_000,
  connectFailedGraceMs: 6000,
  retryDelaysMs: [1000, 2000, 4000, 8000, 15_000],
  lostRetryMs: 1000,
  relayCheckMs: 250,
  relayWakeMs: 1000,
  relayWakeSlowMs: 5000,
  relayWakeForMs: 600_000,
  relinkMs: 2000,
  relinkStaggerMs: 1500,
  relinkEveryMs: 4000,
  relinkMax: 3,
  returnMs: 4000,
  returnStaggerMs: 2500,
  handshakeMs: 3000,
  handshakeMaxMs: 8000,
  stayMs: 9000,
  turnEveryMs: 10_000,
  aliveSilenceMs: 3500,
  deadSilenceMs: 20_000,
  giveUpMs: 60_000,
  pageGoneMs: 10_000,
  statsIntervalMs: 2000,
  nearMs: 80_000,
  echoMs: 65_000,
};

export interface RoomOptions {
  role: Role;
  /** Default: trystero (Nostr). Tests pass FakeSignalingHub.factory. */
  signaling?: SignalingFactory;
  clock?: Clock;
  /** Nostr relays. Default: the ?relays= override on the page URL, else the built-in list. */
  relayUrls?: string[];
  /** Ask for priority "high" on the control channel (default true). */
  controlPriority?: boolean;
  scheduler?: Partial<SchedulerConfig>;
  limits?: Partial<ReassemblerLimits>;
  extensions?: Extensions;
  timing?: Partial<RoomTiming>;
  /** Who this side is (16 hex digits). Default: from `tabs` (per tab, kept over a reload). */
  clientId?: string;
  /** Without it, whoever has the room's name and passphrase comes in (the dev panels). */
  door?: { key: Promise<LaptopKey>; /** Laptops let in before. */ known: readonly string[] };
  /**
   * This browser's tabs: one client id per live tab, one tab per room, and the seat kept over a
   * reload. Default: browserTabs() in a page; none in Node (tests pass a fake).
   */
  tabs?: Tabs | null;
}

export interface PeerSummary { name: string; role: Role }

/** Which request, on which link: pass the 'request' event back to supply() or failRequest(). */
export interface RequestRef { id: number; link: number }
export type RoomRequest = LinkEvents['request'] & { link: number };

/**
 * Someone without a link. 'there': their part of a handshake came, so they are online. 'blocked': it came
 * again after one that led nowhere, so the two networks don't let the laptops reach each other.
 */
export type Near = 'no' | 'there' | 'blocked';

export interface RoomEvents {
  status: RoomPhase;
  /** `near` changed. */
  near: Near;
  /** Signaling found someone; the link to them is being set up. */
  'peer-arrived': { peerId: string };
  'peer-connected': PeerSummary & { restored: boolean };
  /** 'room-full': they were two of a role and took someone with the other role; this side keeps looking. */
  'peer-left': PeerSummary & { reason: 'bye' | 'lost' | 'replaced' | 'room-full' };
  'link-lost': { reason: string };
  /** The same person is back on a new link: ask again for what is still needed. */
  'link-restored': PeerSummary;
  'room-full': { side: 'rejected-us' | 'rejected-other'; name: string | null };
  'connection-kind': { pair: PairInfo | null; text: string; words: string };
  retrying: { attempt: number; reason: string; inMs: number };
  error: { code: string; message: string };
  /** `door` changed. */
  door: void;
  /** This laptop belongs to the room from now on: pass it in door.known next time. */
  'laptop-known': { laptop: string };
  /**
   * This room is already open in another tab of this browser. This tab waits (phase 'elsewhere'):
   * useThisTab() takes the room over, and it starts by itself once the other tab leaves.
   */
  elsewhere: void;
  /** Another tab of this browser took this room over (its useThisTab()); this one has left. */
  'taken-over': void;
  // From the current link:
  /** The other side asked for a window: answer with supply(request, bytes) or failRequest(request, ...). */
  request: RoomRequest;
  /** The other side cancelled requests. Also { ids: [], all: true } when a link ends: nothing asked on it can be answered. */
  cancelled: LinkEvents['cancelled'] & { link: number };
  window: LinkEvents['window'];
  'window-failed': LinkEvents['window-failed'];
  message: LinkEvents['message'];
  rtt: number;
}

export interface RoomStats {
  phase: RoomPhase;
  room: string;
  self: PeerSummary;
  peer: PeerSummary | null;
  attempt: number;
  relays: { open: number; total: number };
  connection: PairInfo | null;
  connectionText: string;
  controlPriority: string | null;
  /** The current link's number (the 'link' of its requests). */
  linkNumber: number | null;
  link: LinkStats | null;
}

interface Entry {
  peerId: string;
  channels: PeerChannels;
  link: Link;
  /** Set when it becomes the live link; requests on it carry this number. */
  serial: number;
  /** The peer said bye on this link: by leaving, or as its page went away. */
  bye: 'leave' | 'page' | null;
  /** Closed on purpose because a newer link took over: from the same person, or someone else. */
  replacedBy: 'same' | 'other' | null;
  /** The other side turned us away on this (live) link: it took someone else. */
  dropped: boolean;
  /** Linked on this side only: the other side turned us away (our accept crossed its refusal). */
  refused: boolean;
  /** At the door: this person is asked about them, or this side waits for their yes. */
  at: 'in' | 'out' | null;
  unsubs: (() => void)[];
}

/** The client id is told to anyone at the door; the laptop is what they prove. */
const samePerson = (a: Pick<PeerHello, 'client' | 'laptop'>, b: Pick<PeerHello, 'client' | 'laptop'>) => a.client === b.client && a.laptop === b.laptop;

const CLIENT_ID_RE = /^[0-9a-f]{16}$/;

/** Joins a room. The passphrase goes to the signaling layer and nowhere else. */
export function joinRoom(roomName: string, passphrase: string, displayName: string, options: RoomOptions): Room {
  return new Room(roomName, passphrase, displayName, options);
}

export class Room {
  readonly events = new Emitter<RoomEvents>();
  readonly roomName: string;
  readonly displayName: string;
  readonly role: Role;
  private client: string;
  readonly log: NetLog;
  phase: RoomPhase = 'waiting';

  private readonly clock: Clock;
  private readonly timing: RoomTiming;
  private readonly opts: RoomOptions;
  private readonly factory: SignalingFactory;
  private readonly relayUrls: string[];
  private readonly newSignaling: () => Signaling;
  private signaling: Signaling | null = null;
  private attempt = 0;
  private failures = 0;
  private sawPeerThisAttempt = false;
  near: Near = 'no';
  /** When someone's part of a handshake last came, and when one last led nowhere. */
  private heardAt = 0;
  private deadEndAt = -Infinity;
  /** When the last link ended. */
  private unlinkedAt = -Infinity;
  private readonly entries = new Map<string, Entry>();
  private main: Entry | null = null;
  /** The seat: who this side is paired with, or waiting for after a drop (while lostAt is set). */
  private lastPeer: PeerHello | null = null;
  private lostAt: number | null = null;
  /** When the seat's holder was last heard from, once their link is gone. */
  private seatHeardAt = 0;
  /** How long after lostAt they count as gone, and with which reason. */
  private giveUp: { afterMs: number; reason: 'lost' | 'bye' } = { afterMs: 0, reason: 'lost' };
  private connectDeadline: number | null = null;
  private recycleTimer: unknown = null;
  private lostRetryTimer: unknown = null;
  /** The relay status last logged ("open/total"). */
  private lastRelayKey = '';
  /** The link dropped at (while not linked again): the relay watch runs. */
  private recoverSince: number | null = null;
  private relayTimer: unknown = null;
  private lastWakeAt = -Infinity;
  private relayWakes = 0;
  /** All relays were seen down (on an attempt at least 5 s old): watch for them coming back. */
  private relaysDown = false;
  private attemptAt = 0;
  /** After the relays came back: rejoin at this time if still not linked (see relinkMs). */
  private relinkAt: number | null = null;
  private relinks = 0;
  /** A turn is waiting for a handshake since then. */
  private relinkHeldAt: number | null = null;
  private relinkEvery = 0;
  private pair: PairInfo | null = null;
  private controlPriority: string | null = null;
  private lastStatsAt = 0;
  private statsBusy = false;
  private readonly turnedAway = new Map<string, number>();
  private retriedRoomFull = false;
  private linkSerial = 0;
  private readonly known: Set<string>;
  private ownLaptop: string | null = null;
  /** How often each laptop was told no here. */
  private readonly toldNo = new Map<string, number>();
  private shutBy: DoorView | null = null;
  /** Request ids for the whole room's life (random start, so a reload is unlikely to reuse them either). */
  private nextRequestId = (randomU32() % 0x7fffffff) + 1;
  private readonly takeRequestId = (): number => {
    const id = this.nextRequestId;
    this.nextRequestId = id >= 0xffffffff ? 1 : id + 1;
    return id;
  };
  private maxRate: { bps: number | null } | null = null;
  /** Named extra ceilings (limitRate), bytes per second. */
  private readonly rateLimits = new Map<string, number>();
  private readonly stopTick: () => void;
  private readonly onPageHide = () => {
    for (const e of this.entries.values()) if (e === this.main || e.at !== null) e.link.sendBye(true);
  };
  private readonly tabs: Tabs | null;
  private hold: RoomHold | null = null;
  /** This room for `tabs`: a hash of the room name and passphrase (see roomKey). */
  private tabKey: Promise<string> | null = null;
  private tabRoom: string | null = null;
  private cancelWait: (() => void) | null = null;

  constructor(roomName: string, passphrase: string, displayName: string, options: RoomOptions) {
    this.roomName = roomName.trim();
    this.displayName = displayName.trim().slice(0, 64);
    this.role = options.role;
    this.opts = options;
    this.clock = options.clock ?? realClock;
    this.timing = { ...DEFAULT_TIMING, ...options.timing };
    if (options.clientId !== undefined && !CLIENT_ID_RE.test(options.clientId)) throw new Error('clientId must be 16 hex digits');
    this.tabs = options.tabs === undefined ? browserTabs() : options.tabs;
    this.client = options.clientId ?? randomId(8);
    this.factory = options.signaling ?? createTrysteroSignaling;
    this.known = new Set(options.door?.known);
    options.door?.key.then((k) => (this.ownLaptop = k.id), () => undefined);
    this.log = new NetLog(() => this.clock.now());
    this.events.onListenerError = (type, e) => this.logEvent('listener-error', { event: type, message: errText(e) });
    if (!this.roomName) throw new Error('room name is empty');
    if (!passphrase) throw new Error('passphrase is empty');
    if (options.relayUrls) this.relayUrls = [...options.relayUrls];
    else {
      const relays = chooseRelays(typeof location === 'undefined' ? '' : location.search);
      this.relayUrls = relays.urls;
      if (relays.ignored.length) this.logEvent('relays-ignored', { count: relays.ignored.length });
      this.logEvent('relay-list', { source: relays.source, urls: relays.urls.join(' ') });
    }
    // The passphrase lives only in this closure (not on the object, so it is never serialized or logged).
    const cfg = { appId: APP_ID, roomName: this.roomName, relayUrls: this.relayUrls, controlPriority: options.controlPriority !== false };
    this.newSignaling = () => this.factory({ ...cfg, passphrase });
    if (this.tabs) this.tabKey = roomKey(this.roomName, passphrase);
    this.logEvent('joined', { room: this.roomName, role: this.role, appId: APP_ID });
    this.begin();
    this.stopTick = every(this.clock, 1000, () => this.onTick());
    if (typeof window !== 'undefined') window.addEventListener('pagehide', this.onPageHide);
  }

  // ---- public API -------------------------------------------------------------------------------

  /** Who this side is: kept across reconnects, and per tab across a reload. */
  get clientId(): string {
    return this.client;
  }

  private taking = false;

  /** Someone at the door, the first of them if there are more. */
  get door(): DoorView | null {
    if (this.shutBy) return this.shutBy;
    for (const at of ['in', 'out'] as const) {
      if (at === 'out' && this.main) continue;
      for (const e of this.entries.values()) {
        const v = e.link.visitor;
        if (e.at === at && v) return { side: at, laptop: v.laptop, name: v.name, number: v.number };
      }
    }
    return null;
  }

  /** The person's answer about someone at the door. */
  answerDoor(laptop: string, letIn: boolean): void {
    if (this.over) return;
    this.logEvent('door-answered', { letIn });
    if (letIn) this.know(laptop);
    else this.toldNo.set(laptop, (this.toldNo.get(laptop) ?? 0) + 1);
    for (const e of [...this.entries.values()]) {
      if (e.at !== 'in' || e.link.visitor?.laptop !== laptop) continue;
      e.at = null;
      e.link.answerDoor(letIn ? 'yes' : 'no');
    }
    if (!letIn) this.afterNo();
    this.events.emit('door', undefined);
  }

  /** Someone was kept out: with nobody else around, this side just waits again. */
  private afterNo(): void {
    if (this.main || this.phase !== 'connecting' || [...this.entries.values()].some((e) => e.link.live)) return;
    this.connectDeadline = null;
    this.sawPeerThisAttempt = false;
    this.setPhase('waiting');
  }

  private know(laptop: string): void {
    if (laptop === this.ownLaptop || this.known.has(laptop)) return;
    this.known.add(laptop);
    this.events.emit('laptop-known', { laptop });
  }

  /** A person is being asked, here or there: that takes as long as it takes. */
  private atDoor(): boolean {
    return [...this.entries.values()].some((e) => e.at !== null && e.link.live);
  }

  /** Nothing more happens in this room. (A getter, so that TypeScript does not narrow `phase`.) */
  private get over(): boolean {
    return this.phase === 'left' || this.phase === 'room-full' || this.phase === 'shut';
  }

  /** In phase 'elsewhere': take the room over in this tab. The other tab gets 'taken-over' and leaves. */
  async useThisTab(): Promise<void> {
    // A second press while the first is under way would take the room from this very tab.
    if (this.phase !== 'elsewhere' || !this.tabs || this.taking) return;
    this.taking = true;
    try {
      this.cancelWait?.();
      this.cancelWait = null;
      this.logEvent('use-this-tab');
      this.onHeld(await this.tabs.takeRoom(this.tabRoom!, () => this.onTakenOver()));
    } finally {
      this.taking = false;
    }
  }

  get linked(): boolean {
    return Boolean(this.main?.link.linked);
  }

  /** The current link, if any. Prefer the methods below, which survive reconnects. */
  get link(): Link | null {
    return this.main?.link.linked ? this.main.link : null;
  }

  /** Asks the current link for windows (see Link.request): ids, or null when not linked. A bad index throws a RangeError. */
  request(indexes: number[], opts?: { urgent?: boolean }): number[] | null {
    for (const i of indexes) if (!isIndex(i)) throw new RangeError(`not a window index: ${String(i)}`);
    return this.link?.request(indexes, opts) ?? null;
  }

  cancel(ids: number[] | 'all'): void {
    this.link?.cancel(ids);
  }

  /** How a request is getting on (see Link.progressOf); null when not linked. */
  progressOf(id: number): { own: number | null; any: number | null } | null {
    return this.link?.progressOf(id) ?? null;
  }

  /**
   * The bytes for a request (pass the 'request' event). False if it can no longer be answered: cancelled,
   * or asked on a link that has since ended (it is never matched to another request).
   */
  supply(req: RequestRef, bytes: Uint8Array<ArrayBuffer>): boolean {
    return this.linkFor(req)?.supply(req.id, bytes) ?? false;
  }

  /** Answers a request with an error (code and message are cut to 64 and 500 characters). False as for supply(). */
  failRequest(req: RequestRef, code: string, message: string): boolean {
    return this.linkFor(req)?.failRequest(req.id, code, message) ?? false;
  }

  private linkFor(req: RequestRef): Link | null {
    const m = this.main;
    return m && m.serial === req.link && m.link.linked ? m.link : null;
  }

  /** Sends an extension message (registered in options.extensions on the other side). False when not linked or longer than 16 KiB of JSON. */
  send(msg: { t: string; [field: string]: unknown }): boolean {
    return this.link?.send(msg) ?? false;
  }

  /** Ceiling on the send rate in bytes per second (positive and finite), or null for none; kept for later links. */
  setMaxRate(bytesPerSec: number | null): void {
    if (bytesPerSec !== null && !(typeof bytesPerSec === 'number' && Number.isFinite(bytesPerSec) && bytesPerSec > 0)) {
      throw new RangeError('max rate must be a positive, finite number of bytes per second, or null');
    }
    this.maxRate = { bps: bytesPerSec };
    this.link?.setMaxRate(this.effectiveMaxRate());
  }

  /**
   * A named extra ceiling on the send rate (bytes per second, positive and finite), or null to remove
   * it. The link sends at most the lowest of these and setMaxRate's ceiling (or the scheduler's default
   * when setMaxRate was never called). Kept for later links. Voice uses 'voice'.
   */
  limitRate(name: string, bytesPerSec: number | null): void {
    if (bytesPerSec !== null && !(typeof bytesPerSec === 'number' && Number.isFinite(bytesPerSec) && bytesPerSec > 0)) {
      throw new RangeError('rate limit must be a positive, finite number of bytes per second, or null');
    }
    if (bytesPerSec === null) {
      if (!this.rateLimits.delete(name)) return;
    } else this.rateLimits.set(name, bytesPerSec);
    this.link?.setMaxRate(this.effectiveMaxRate());
  }

  /** The ceiling without the named limits: setMaxRate's, else the scheduler's default (null: none). */
  baseMaxRate(): number | null {
    if (this.maxRate) return this.maxRate.bps;
    const cfg = this.opts.scheduler?.maxRateBps;
    return cfg !== undefined ? cfg : DEFAULT_SCHEDULER.maxRateBps;
  }

  /** The ceiling the link uses: the lowest of the base and the named limits (null: none). */
  effectiveMaxRate(): number | null {
    let bps = this.baseMaxRate() ?? Infinity;
    for (const v of this.rateLimits.values()) bps = Math.min(bps, v);
    return bps === Infinity ? null : bps;
  }

  /** The current link's media side (voice), or null when not linked or the connection has none. */
  media(): MediaConnection | null {
    const m = this.main;
    return m && m.link.linked ? (m.channels.media ?? null) : null;
  }

  /** For another connection to the same person, or null when not linked (or a fake). */
  configuration(): RTCConfiguration | null {
    const m = this.main;
    return m && m.link.linked ? (m.channels.configuration?.() ?? null) : null;
  }

  stats(): RoomStats {
    const peer = this.main?.link.peer ?? this.lastPeer;
    return {
      phase: this.phase,
      room: this.roomName,
      self: { name: this.displayName, role: this.role },
      peer: peer ? { name: peer.name, role: peer.role } : null,
      attempt: this.attempt,
      relays: this.signaling?.relayStatus() ?? { open: 0, total: 0 },
      connection: this.pair,
      connectionText: this.pair ? `${connectionWords(this.pair)}; ${describePair(this.pair)}` : 'unknown',
      controlPriority: this.controlPriority,
      linkNumber: this.main?.link.linked ? this.main.serial : null,
      link: this.main ? this.main.link.stats() : null,
    };
  }

  /** Leaves the room: says bye, closes every link and leaves signaling. */
  async leave(): Promise<void> {
    if (this.phase === 'left') return;
    const main = this.main;
    this.setPhase('left');
    this.saveSeat(null); // leaving on purpose: a later visit is not a reload
    // A link still being made must not come up while the bye goes out: it would bring the room back to life.
    for (const e of [...this.entries.values()]) if (e !== main) e.link.close('left the room');
    if (main?.link.linked) {
      main.link.sendBye();
      // Let the bye leave before the channels close and trystero announces the leave.
      await this.wait(() => main.channels.control.bufferedAmount === 0, 500);
      await this.wait(() => false, 150);
    }
    await this.shutdown('left the room');
    this.logEvent('left');
  }

  /** Resolves when cond() is true (checked every 20 ms) or after maxMs. */
  private wait(cond: () => boolean, maxMs: number): Promise<void> {
    const until = this.clock.now() + maxMs;
    return new Promise((resolve) => {
      const check = () => (cond() || this.clock.now() >= until ? resolve() : this.clock.setTimeout(check, 20));
      check();
    });
  }

  // ---- attempts and retry -----------------------------------------------------------------------

  /** Claims this tab's client id and the room, then starts (or waits, if another tab has the room open). */
  private begin(): void {
    const tabs = this.tabs;
    if (!tabs) {
      this.startAttempt();
      return;
    }
    void (async () => {
      const room = await this.tabKey!;
      this.tabRoom = room;
      let seat: TabSeat | null = null;
      if (this.opts.clientId === undefined) {
        const { id, kept } = await tabs.claimClient();
        this.client = id;
        // A reload of this tab: keep the seat for the person it was paired with.
        if (kept) seat = tabs.seat(room);
      }
      if (this.hasLeft()) return;
      const hold = await tabs.holdRoom(room, () => this.onTakenOver());
      if (hold) {
        this.onHeld(hold, seat);
        return;
      }
      if (this.hasLeft()) return;
      this.setPhase('elsewhere');
      this.logEvent('elsewhere');
      this.events.emit('elsewhere', undefined);
      this.cancelWait = tabs.waitRoom(room, () => this.onTakenOver(), (h) => this.onHeld(h, seat));
    })().catch((e: unknown) => this.emitError('tabs', errText(e)));
  }

  /** The seat this tab keeps over a reload (see Tabs). */
  private saveSeat(seat: TabSeat | null): void {
    if (this.tabs && this.tabRoom !== null) this.tabs.setSeat(this.tabRoom, seat);
  }

  /** (A method, so that TypeScript does not narrow `phase` across awaits.) */
  private hasLeft(): boolean {
    return this.phase === 'left';
  }

  private onHeld(hold: RoomHold, seat: TabSeat | null = null): void {
    this.cancelWait = null;
    if (this.phase === 'left' || this.signaling) {
      hold.release();
      return;
    }
    this.hold = hold;
    if (seat && Boolean(seat.laptop) === Boolean(this.opts.door)) {
      // Reserved for them until they had the chance to answer: from the first peer seen, aliveSilenceMs.
      this.lastPeer = { client: seat.client, name: seat.name, role: seat.role, sid: 0, laptop: seat.laptop };
      this.lostAt = this.clock.now();
      this.seatHeardAt = Infinity;
      this.giveUp = { afterMs: this.timing.giveUpMs, reason: 'lost' };
      this.logEvent('seat-kept', { role: seat.role });
      this.takeTurns(this.timing.returnMs + (this.role === 'viewer' ? this.timing.returnStaggerMs : 0));
    }
    this.setPhase('waiting');
    this.startAttempt();
  }

  private onTakenOver(): void {
    if (this.phase === 'left') return;
    this.hold = null;
    this.logEvent('taken-over');
    this.events.emit('taken-over', undefined);
    void this.leave();
  }

  private startAttempt(): void {
    this.attempt++;
    this.sawPeerThisAttempt = false;
    let sig: Signaling;
    try {
      sig = this.newSignaling();
    } catch (e) {
      this.emitError('signaling', errText(e));
      this.scheduleRecycle('signaling failed to start');
      return;
    }
    this.signaling = sig;
    this.attemptAt = this.clock.now();
    this.logEvent('attempt', { n: this.attempt });
    sig.onPeerJoin((peerId) => this.signaling === sig && this.onPeerJoin(sig, peerId));
    sig.onPeerLeave((peerId) => this.signaling === sig && this.onPeerLeave(peerId));
    sig.onError((e) => this.signaling === sig && this.onSignalingError(e));
    sig.onHeard?.(() => this.onHeard()); // also from one being left: they are there all the same
    if (this.phase === 'connecting' || this.phase === 'reconnecting') this.connectDeadline = this.clock.now() + this.timing.connectTimeoutMs;
  }

  /**
   * After a backoff delay, leaves the current signaling attempt and starts a new one right away. The
   * current one stays joined during the delay (the other side can still find this one, and a link that
   * comes up meanwhile cancels the retry).
   */
  private scheduleRecycle(reason: string, delayMs?: number): void {
    if (this.recycleTimer !== null || this.over) return;
    this.failures++;
    const d = this.timing.retryDelaysMs;
    // Both sides fail at the same moment. The viewer starts again a little later, and not at all if it hears
    // the host's new try by then (onHeard): starting together, each would cut the other's handshake.
    const later = this.role === 'viewer' && this.phase !== 'reconnecting' ? this.timing.returnStaggerMs : 0;
    const delay = delayMs ?? (d[Math.min(this.failures - 1, d.length - 1)] ?? 1000) + later;
    this.connectDeadline = null;
    this.logEvent('retrying', { attempt: this.attempt + 1, reason, inMs: delay });
    this.events.emit('retrying', { attempt: this.attempt + 1, reason, inMs: delay });
    this.recycleTimer = this.clock.setTimeout(() => {
      this.recycleTimer = null;
      if (this.over || this.main?.link.linked) return;
      if (this.atDoor()) this.connectDeadline = this.clock.now() + this.timing.connectTimeoutMs;
      else void this.recycle();
    }, delay);
  }

  /** The person asks for another try now. False when there is nothing to try: linked, over, or in another tab. */
  tryAgain(): boolean {
    if (this.over || this.phase === 'elsewhere' || this.main) return false;
    if (this.recycleTimer !== null) this.clock.clearTimeout(this.recycleTimer);
    this.recycleTimer = null;
    this.failures = 0;
    this.connectDeadline = null;
    this.logEvent('retrying', { attempt: this.attempt + 1, reason: 'asked', inMs: 0 });
    this.deadEndAt = -Infinity;
    if (this.near !== 'no') {
      this.heardAt = this.clock.now(); // they were there a moment ago
      this.setNear('there');
    }
    if (this.phase === 'connecting') this.setPhase('waiting');
    void this.recycle();
    return true;
  }

  private async recycle(): Promise<void> {
    const old = this.signaling;
    this.signaling = null;
    for (const e of [...this.entries.values()]) if (e !== this.main) e.link.close('retrying');
    if (old) {
      // trystero allows joining again once the old room is leaving; wait briefly for its goodbyes.
      const left = old.leave().catch((e: unknown) => this.logEvent('error', { where: 'signaling.leave', message: errText(e) }));
      await Promise.race([left, new Promise<void>((resolve) => this.clock.setTimeout(resolve, 300))]);
    }
    if (!this.over && !this.signaling) this.startAttempt();
  }

  /** The link dropped: watch the relay connections until linked again (see the header). */
  private startRelayWatch(now: number): void {
    this.recoverSince ??= now;
    if (this.relayTimer === null) this.relayTimer = this.clock.setTimeout(() => this.checkRelays(), this.timing.relayCheckMs);
  }

  /** Not linked: rejoin signaling after this long, then every turnEveryMs, in turns with the other side. */
  private takeTurns(firstMs: number): void {
    const now = this.clock.now();
    this.startRelayWatch(now);
    this.relinks = 0;
    this.relinkHeldAt = null;
    this.relinkEvery = this.timing.turnEveryMs;
    this.relinkAt = now + firstMs;
  }

  private stopRelayWatch(): void {
    if (this.relayTimer !== null) this.clock.clearTimeout(this.relayTimer);
    this.relayTimer = null;
    this.recoverSince = null;
    this.relaysDown = false;
    this.relinkAt = null;
    this.relinks = 0;
    this.relinkHeldAt = null;
  }

  private firstRelinkDelay(): number {
    return this.timing.relinkMs + (this.role === 'viewer' ? this.timing.relinkStaggerMs : 0);
  }

  private checkRelays(): void {
    this.relayTimer = null;
    const since = this.recoverSince;
    if (since === null || this.main || this.over || this.phase === 'elsewhere') return;
    const now = this.clock.now();
    if (now - since > this.timing.relayWakeForMs) {
      this.stopRelayWatch();
      return;
    }
    const sig = this.signaling;
    const r = sig?.relayStatus();
    if (sig && r && r.total > 0) {
      if (r.open === 0) {
        // A fresh attempt's relays take a moment to open; only an older attempt's count as down.
        if (now - this.attemptAt >= 5000) this.relaysDown = true;
        if (this.relinkAt !== null) this.relinkAt = Math.max(this.relinkAt, now + this.timing.relinkMs);
        const every = now - since < this.timing.giveUpMs ? this.timing.relayWakeMs : this.timing.relayWakeSlowMs;
        const offline = typeof navigator !== 'undefined' && navigator.onLine === false; // trystero waits for 'online' itself
        if (sig.wakeRelays && !offline && now - this.lastWakeAt >= every) {
          this.lastWakeAt = now;
          this.relayWakes++;
          if (this.relayWakes === 1 || this.relayWakes % 10 === 0) this.logEvent('relay-wake', { n: this.relayWakes });
          sig.wakeRelays();
        }
      } else if (this.relaysDown) {
        this.relaysDown = false;
        this.logEvent('relays-back', { open: r.open, total: r.total, afterMs: Math.round(now - since) });
        if (this.recycleTimer !== null) {
          // A rejoin waiting out a backoff made for relays that were down: the attempt can work now.
          this.clock.clearTimeout(this.recycleTimer);
          this.recycleTimer = null;
        }
        this.relinks = 0;
        this.relinkEvery = this.timing.relinkEveryMs;
        this.relinkAt = now + this.firstRelinkDelay();
      }
    }
    if (this.relinkAt !== null && now >= this.relinkAt) {
      if (this.atDoor() || [...this.entries.values()].some((e) => e.link.state === 'opening' && now - e.link.createdAt < 3000)) {
        this.relinkAt = now + 1000; // connected just now, and saying hello
      } else if (this.handshaking(now)) {
        this.relinkHeldAt ??= now;
        this.relinkAt = now + 500;
      } else if (this.relinks < this.timing.relinkMax) {
        this.relinks++;
        this.relinkHeldAt = null;
        this.relinkAt = now + this.relinkEvery;
        if (this.recycleTimer !== null) this.clock.clearTimeout(this.recycleTimer);
        this.recycleTimer = null;
        this.scheduleRecycle(this.relinkEvery === this.timing.relinkEveryMs ? 'no link since the relays came back' : 'not linked yet', 0);
      } else this.relinkAt = null;
    }
    this.relayTimer = this.clock.setTimeout(() => this.checkRelays(), this.timing.relayCheckMs);
  }

  /** A handshake is getting somewhere. The viewer waits longer for the next step, so that the two never give up together. */
  private handshaking(now: number): boolean {
    if (this.relinkHeldAt !== null && now - this.relinkHeldAt >= this.timing.handshakeMaxMs) return false;
    const age = this.signaling?.handshakeAgeMs?.() ?? null;
    return age !== null && age < this.timing.handshakeMs + (this.role === 'viewer' ? this.timing.returnStaggerMs : 0);
  }

  private onTick(): void {
    const now = this.clock.now();
    const main = this.main;
    const relays = this.signaling?.relayStatus() ?? null;
    const relayKey = relays ? `${relays.open}/${relays.total}` : '';
    if (relayKey !== this.lastRelayKey) {
      this.lastRelayKey = relayKey;
      if (relays) this.logEvent('relays', { open: relays.open, total: relays.total });
    }
    // Really linked (the other side accepted too): a later refusal gets its own second try.
    if (main?.link.confirmed) this.retriedRoomFull = false;
    if (main && main.link.linked && now - main.link.lastHeardAt > this.timing.deadSilenceMs) {
      main.link.close(`no message for ${Math.round(this.timing.deadSilenceMs / 1000)} s`);
    }
    if (this.near !== 'no' && now - this.heardAt >= this.timing.nearMs) this.setNear('no');
    if (this.atDoor() && this.connectDeadline !== null) this.connectDeadline = now + this.timing.connectTimeoutMs;
    if (!this.main && this.connectDeadline !== null && now >= this.connectDeadline) {
      this.connectDeadline = null;
      if (this.sawPeerThisAttempt) this.scheduleRecycle('connect timeout');
      else if (this.phase === 'reconnecting') {
        // Nobody seen: rejoining would only make this side unreachable for a moment. Unless the relays are gone.
        if ((this.signaling?.relayStatus().open ?? 0) === 0) this.scheduleRecycle('no relay connection');
        else this.connectDeadline = now + this.timing.connectTimeoutMs;
      } else if (this.phase === 'connecting') this.setPhase('waiting');
    }
    if (!this.main && this.lostAt !== null && now - this.lostAt >= this.giveUp.afterMs) {
      const p = this.lastPeer;
      const reason = this.giveUp.reason;
      this.lostAt = null;
      this.lastPeer = null;
      if (this.phase === 'reconnecting') this.setPhase('waiting');
      this.saveSeat(null);
      if (p) {
        this.logEvent('peer-left', { reason });
        this.events.emit('peer-left', { name: p.name, role: p.role, reason });
      }
    }
    if (this.main && now - this.lastStatsAt >= this.timing.statsIntervalMs) this.pollStats();
  }

  // ---- peers ------------------------------------------------------------------------------------

  private mainAlive(): boolean {
    const m = this.main;
    return Boolean(m && m.link.linked && this.clock.now() - m.link.lastHeardAt < this.timing.aliveSilenceMs);
  }

  private onPeerJoin(sig: Signaling, peerId: string): void {
    if (this.over) return;
    this.setNear('no'); // from here on the phase says it
    this.logEvent('peer-arrived', { peerId });
    this.events.emit('peer-arrived', { peerId });
    this.sawPeerThisAttempt = true;
    if (this.seatHeardAt === Infinity) this.seatHeardAt = this.clock.now(); // a seat kept over a reload
    this.entries.get(peerId)?.link.close('peer joined again');
    let channels: PeerChannels | null;
    try {
      channels = sig.openChannels(peerId);
    } catch (e) {
      this.emitError('channels', errText(e));
      return;
    }
    if (!channels) {
      this.emitError('channels', 'signaling exposed no connection for this peer');
      return;
    }
    if (channels.controlPriority !== null || this.controlPriority === null) this.controlPriority = channels.controlPriority;
    const self: SelfInfo = { client: this.clientId, name: this.displayName, role: this.role };
    const entry = {} as Entry;
    const link = new Link({
      control: channels.control,
      bulk: channels.bulk,
      self,
      clock: this.clock,
      scheduler: this.opts.scheduler,
      limits: this.opts.limits,
      extensions: this.opts.extensions,
      openLane: channels.openLane,
      door: this.opts.door && { key: this.opts.door.key, certificates: channels.certificates?.() ?? null, room: this.roomName },
      active: !this.mainAlive(),
      decide: (peer) => this.decide(entry, peer),
      nextRequestId: this.takeRequestId,
      log: (type, data) => this.logEvent(type, { peerId, ...data }),
    });
    Object.assign(entry, { peerId, channels, link, serial: 0, bye: null, replacedBy: null, dropped: false, refused: false, at: null, unsubs: [] });
    this.entries.set(peerId, entry);
    const ev = link.events;
    const fromMain = <K extends 'window' | 'window-failed' | 'message' | 'rtt'>(type: K) =>
      ev.on(type, (payload) => {
        if (this.main === entry) this.events.emit(type, payload as RoomEvents[K]);
      });
    entry.unsubs.push(
      ev.on('linked', () => this.onLinked(entry)),
      ev.on('visitor', (v) => this.onVisitor(entry, v)),
      ev.on('door-answer', (a) => this.onDoorAnswer(entry, a)),
      ev.on('closed', ({ reason }) => this.onClosed(entry, reason)),
      ev.on('room-full', () => this.onRoomFullMessage(entry)),
      ev.on('bye', ({ page }) => {
        entry.bye = page ? 'page' : 'leave';
        // The link is over; do not wait for the channels to close (a page that goes away may never close them).
        entry.link.close(page ? 'their page went away' : 'they left');
      }),
      ev.on('version-mismatch', ({ ours, theirs }) =>
        this.emitError('version-mismatch', ours === theirs ? 'The other page is an older one. It needs to be reloaded.' : `The other side uses protocol version ${theirs}; this page uses ${ours}. Both need to reload the page.`),
      ),
      ev.on('peer-error', ({ code, message }) => this.logEvent('peer-error', { code, message })),
      ev.on('turned-away', ({ client, name }) => {
        if (this.main === entry) this.noteTurnedAway(client, name);
      }),
      ev.on('request', (r) => {
        if (this.main === entry) this.events.emit('request', { ...r, link: entry.serial });
      }),
      ev.on('cancelled', (c) => {
        if (this.main === entry) this.events.emit('cancelled', { ...c, link: entry.serial });
      }),
      fromMain('window'),
      fromMain('window-failed'),
      fromMain('message'),
      fromMain('rtt'),
      channels.onConnectionState((state) => {
        this.logEvent('connection-state', { peerId, state });
        if (state === 'failed' || state === 'closed') link.close(`connection ${state}`);
      }),
    );
    if (!this.main) {
      if (this.phase === 'waiting') this.setPhase('connecting');
      this.connectDeadline ??= this.clock.now() + this.timing.connectTimeoutMs;
    }
  }

  /** The seat: the current peer, or the one this side is waiting for after a drop. */
  private seat(): PeerHello | null {
    return this.main?.link.peer ?? (this.lostAt !== null ? this.lastPeer : null);
  }

  /** What rules 1 to 4 (in the header) say about someone, without doing anything yet. */
  private placeFor(peer: Pick<PeerHello, 'client' | 'role' | 'laptop'>): 'free' | 'own' | 'no-pair' | 'silent' | 'full' {
    const seat = this.seat();
    if (!seat) return 'free';
    if (samePerson(peer, seat)) return 'own';
    const seatIsPair = seat.role !== this.role;
    const sameRole = peer.role === this.role;
    if (!seatIsPair && !sameRole) return 'no-pair';
    return !(seatIsPair && sameRole) && !this.seatAlive() ? 'silent' : 'full';
  }

  /** Someone has shown at the door which laptop they are. */
  private onVisitor(entry: Entry, v: Visitor): void {
    if (this.over) return;
    if (this.placeFor(v) === 'full') {
      this.turnAwayThird(entry, v);
      return;
    }
    // Came by a link that names no laptop: whoever made the room is taken at their word.
    const first = this.known.size === 0 && this.role === 'viewer' && v.role === 'host';
    if (v.laptop === this.ownLaptop || this.known.has(v.laptop) || first) {
      entry.link.answerDoor('yes');
      return;
    }
    if ((this.toldNo.get(v.laptop) ?? 0) >= 3) {
      entry.link.answerDoor('no');
      this.afterNo();
      return;
    }
    entry.at = 'in';
    entry.link.answerDoor('wait');
    this.events.emit('door', undefined);
  }

  private onDoorAnswer(entry: Entry, answer: 'yes' | 'no' | 'wait'): void {
    if (this.over) return;
    if (answer === 'yes') {
      if (entry.at === 'out') entry.at = null;
    } else if (answer === 'wait') {
      entry.at ??= 'out';
    } else {
      const v = entry.link.visitor!;
      // Only someone this side would let in speaks for the room.
      const theirRoom = entry.at !== 'in' && !this.main;
      entry.link.close('not let in');
      if (theirRoom) {
        this.shutBy = { side: 'shut', laptop: v.laptop, name: v.name, number: v.number };
        this.setPhase('shut');
        void this.shutdown('not let in');
      }
    }
    this.events.emit('door', undefined);
  }

  private turnAwayThird(entry: Entry, peer: Pick<PeerHello, 'client' | 'name'>): void {
    this.noteTurnedAway(peer.client, peer.name);
    this.main?.link.sendTurnedAway(peer.client, peer.name);
    entry.link.rejectRoomFull();
  }

  /** Who gets the seat when someone says hello (the rules are in the header). */
  private decide(entry: Entry, peer: PeerHello): HelloDecision {
    const main = this.main;
    if (main === entry) return 'accept';
    const place = this.placeFor(peer);
    if (place === 'free') return 'accept';
    if (place === 'own') {
      // 1. The same person on a newer link takes over their own seat; the old link is stale.
      if (main) {
        main.replacedBy = 'same';
        main.link.close('replaced by a newer link');
      }
      return 'accept';
    }
    if (place === 'no-pair') {
      // 3. Two of a role are no pair: someone with the other role takes the seat.
      this.logEvent('gave-way', { message: `two ${this.role}s are no pair; a ${peer.role} takes the place` });
      if (main) {
        main.replacedBy = 'other';
        main.link.rejectRoomFull();
        this.events.emit('cancelled', { ids: [], all: true, link: main.serial });
      }
      return 'accept';
    }
    // 2. Never someone with this side's own role while the seat holds the other role.
    // 4. Otherwise only once the seat's holder has been silent past aliveSilenceMs.
    if (place === 'silent') {
      if (main) {
        main.replacedBy = 'other';
        main.link.close('silent; replaced by someone else');
      }
      return 'accept';
    }
    this.noteTurnedAway(peer.client, peer.name);
    main?.link.sendTurnedAway(peer.client, peer.name);
    return 'room-full';
  }

  /** Whether the seat's holder (the current peer, or the one waited for after a drop) was heard from within aliveSilenceMs. */
  private seatAlive(): boolean {
    if (this.main) return this.mainAlive();
    return this.lastPeer !== null && this.lostAt !== null && this.clock.now() - this.seatHeardAt < this.timing.aliveSilenceMs;
  }

  /** Reports a third person turned away, once per person (both of us may turn them away and tell the other). */
  private noteTurnedAway(client: string, name: string): void {
    const now = this.clock.now();
    for (const [c, at] of this.turnedAway) if (now - at > 60_000) this.turnedAway.delete(c);
    if (this.turnedAway.has(client) || client === this.clientId) return;
    this.turnedAway.set(client, now);
    this.logEvent('room-full', { side: 'rejected-other' });
    this.events.emit('room-full', { side: 'rejected-other', name });
  }

  private onLinked(entry: Entry): void {
    if (this.hasLeft()) {
      entry.link.close('left the room');
      return;
    }
    const peer = entry.link.peer!;
    entry.serial = ++this.linkSerial;
    this.main = entry;
    this.connectDeadline = null;
    this.failures = 0;
    if (this.recycleTimer !== null) {
      // Linked while waiting to retry: no need.
      this.clock.clearTimeout(this.recycleTimer);
      this.recycleTimer = null;
    }
    for (const e of this.entries.values()) if (e !== entry) e.link.deactivate();
    if (this.maxRate || this.rateLimits.size) entry.link.setMaxRate(this.effectiveMaxRate());
    const prev = this.lastPeer;
    if (peer.laptop) this.know(peer.laptop); // they let this side in
    entry.at = null;
    // The seat is taken now: no need to ask about anyone else.
    for (const e of [...this.entries.values()]) {
      const v = e.link.visitor;
      if (e === entry || e.at !== 'in' || !v || this.placeFor(v) !== 'full') continue;
      e.at = null;
      this.turnAwayThird(e, v);
    }
    this.events.emit('door', undefined);
    const restored = prev !== null && samePerson(prev, peer);
    if (prev && !restored) {
      this.logEvent('peer-left', { reason: 'replaced' });
      this.events.emit('peer-left', { name: prev.name, role: prev.role, reason: 'replaced' });
    }
    this.lastPeer = peer;
    this.lostAt = null;
    this.saveSeat({ client: peer.client, role: peer.role, name: peer.name, laptop: peer.laptop });
    if (this.lostRetryTimer !== null) this.clock.clearTimeout(this.lostRetryTimer);
    this.lostRetryTimer = null;
    this.stopRelayWatch();
    this.setPhase('connected');
    this.logEvent('peer-connected', { peerId: entry.peerId, role: peer.role, restored, ms: Math.round(this.clock.now() - entry.link.createdAt) });
    this.events.emit('peer-connected', { name: peer.name, role: peer.role, restored });
    if (restored) this.events.emit('link-restored', { name: peer.name, role: peer.role });
    if (peer.role === this.role) this.emitError('role-conflict', `Both sides joined as ${peer.role}.`);
    this.pollStats();
  }

  private onClosed(entry: Entry, reason: string): void {
    for (const u of entry.unsubs) u();
    if (this.entries.get(entry.peerId) === entry) this.entries.delete(entry.peerId);
    if (entry.at !== null) this.events.emit('door', undefined);
    if (entry !== this.main) return;
    this.main = null;
    this.unlinkedAt = this.clock.now();
    this.setPair(null);
    if (this.over) return;
    const peer = entry.link.peer!;
    const now = this.clock.now();
    // Whatever the other side asked of this side on that link can no longer be answered.
    this.events.emit('cancelled', { ids: [], all: true, link: entry.serial });
    if (entry.replacedBy === 'other') return; // the newcomer's 'peer-connected' follows, with 'peer-left' (replaced)
    if (entry.replacedBy === 'same') {
      // The same person is on a newer link, accepted right now: 'link-restored' follows.
      this.lostAt ??= now;
      this.setPhase('reconnecting');
      this.logEvent('link-lost', { reason });
      this.events.emit('link-lost', { reason });
      return;
    }
    for (const e of this.entries.values()) e.link.activate();
    if (entry.refused) {
      // Never really linked: undo, then as for any refusal.
      this.lastPeer = null;
      this.lostAt = null;
      this.saveSeat(null);
      this.setPhase(this.entries.size > 0 ? 'connecting' : 'waiting');
      this.logEvent('peer-left', { reason: 'room-full' });
      this.events.emit('peer-left', { name: peer.name, role: peer.role, reason: 'room-full' });
      this.onTurnedAway(peer.name);
      return;
    }
    if (entry.dropped) {
      this.lastPeer = null;
      this.lostAt = null;
      this.setPhase(this.entries.size > 0 ? 'connecting' : 'waiting');
      this.connectDeadline = now + this.timing.connectTimeoutMs;
      this.saveSeat(null);
      this.logEvent('peer-left', { reason: 'room-full' });
      this.events.emit('peer-left', { name: peer.name, role: peer.role, reason: 'room-full' });
      // Nothing re-dials that peer by itself: ask again soon, to get in if a place is free or hear for sure
      // that it is not (the retry is skipped if a link comes up meanwhile).
      this.scheduleRecycle('the other side took someone who was waiting longer');
      return;
    }
    if (entry.bye === 'leave') {
      this.stopRelayWatch();
      this.lastPeer = null;
      this.lostAt = null;
      this.setPhase('waiting');
      this.saveSeat(null);
      this.logEvent('peer-left', { reason: 'bye' });
      this.events.emit('peer-left', { name: peer.name, role: peer.role, reason: 'bye' });
      return;
    }
    // Lost, or their page went away (closed or reloading): the seat is kept for them for now.
    const page = entry.bye === 'page';
    this.lostAt = now;
    this.seatHeardAt = entry.link.lastHeardAt;
    this.giveUp = page ? { afterMs: this.timing.pageGoneMs, reason: 'bye' } : { afterMs: this.timing.giveUpMs, reason: 'lost' };
    if (page) reason = 'their page was closed or reloaded';
    this.setPhase('reconnecting');
    this.logEvent('link-lost', { reason });
    this.events.emit('link-lost', { reason });
    this.connectDeadline = now + this.timing.connectTimeoutMs;
    // Their page went away, or they rejoined: they come to this side, which stays where it is.
    const coming = page || reason === PEER_LEFT;
    this.takeTurns(coming || this.role === 'host' ? this.timing.stayMs : this.timing.returnMs + this.timing.lostRetryMs);
    if (coming) return;
    this.lostRetryTimer = this.clock.setTimeout(() => {
      this.lostRetryTimer = null;
      const opening = [...this.entries.values()].some((e) => e.link.state === 'opening');
      if (!this.main && !opening) this.scheduleRecycle('link lost');
    }, this.timing.lostRetryMs);
  }

  private onRoomFullMessage(entry: Entry): void {
    if (entry === this.main) {
      if (!entry.link.confirmed) {
        // It never accepted us: this side took its hello while it was turning us away.
        entry.refused = true;
        entry.link.close('turned away: room full');
        return;
      }
      // They were two of a role and took someone with the other role: drop this link and keep looking.
      entry.dropped = true;
      entry.link.close('the other side took someone else');
      return;
    }
    if (this.main) {
      // An extra peer turned us away; we have our link (or are getting it back).
      entry.link.close('room-full from an extra peer');
      return;
    }
    const seat = this.lostAt !== null ? this.lastPeer : null;
    const from = entry.link.heard ?? entry.link.visitor;
    if (this.opts.door && entry.link.state === 'opening' && (!from || entry.at === 'in')) {
      // Someone this side has not let in does not speak for the room.
      entry.link.close('room-full from a stranger');
      return;
    }
    if (seat && from && !samePerson(from, seat)) {
      // Waiting for our own peer, and someone else (a third person) turned us away: not the room's answer.
      entry.link.close('room-full from someone else');
      return;
    }
    const name = entry.link.peer?.name ?? from?.name ?? null;
    entry.link.close('turned away: room full');
    this.onTurnedAway(name);
  }

  /** Turned away by someone inside: once more a little later, then 'room-full' for good. */
  private onTurnedAway(name: string | null): void {
    if (this.over) return;
    if (!this.retriedRoomFull) {
      // Once more, a little later: the person we would replace may be gone (a reload or crash with no bye)
      // and only look alive to the other side for aliveSilenceMs.
      this.retriedRoomFull = true;
      this.logEvent('room-full-retry', { inMs: this.timing.aliveSilenceMs + 500 });
      this.scheduleRecycle('room full; trying once more', this.timing.aliveSilenceMs + 500);
      return;
    }
    this.logEvent('room-full', { side: 'rejected-us' });
    this.setPhase('room-full');
    this.events.emit('room-full', { side: 'rejected-us', name });
    void this.shutdown('room full');
  }

  private onPeerLeave(peerId: string): void {
    this.logEvent('peer-left-signaling', { peerId });
    this.entries.get(peerId)?.link.close(PEER_LEFT);
  }

  private onHeard(): void {
    if (this.main) return; // it is their voice, or a third person
    const now = this.clock.now();
    // Who just left may still be heard: a relay keeps what they said for a minute. Who comes back is linked long before.
    if (this.over || now - this.unlinkedAt < this.timing.echoMs) return;
    this.heardAt = now;
    if (this.recycleTimer !== null && this.phase !== 'reconnecting') {
      // They have started again: their handshake counts, this side's own try would only cut it.
      this.clock.clearTimeout(this.recycleTimer);
      this.recycleTimer = null;
      this.sawPeerThisAttempt = true;
      this.connectDeadline = now + this.timing.connectTimeoutMs;
      this.logEvent('retry-held');
    }
    this.setNear(this.near === 'blocked' || now - this.deadEndAt < this.timing.nearMs ? 'blocked' : 'there');
  }

  private setNear(near: Near): void {
    if (near === 'no') this.deadEndAt = -Infinity;
    if (this.near === near) return;
    this.near = near;
    this.logEvent('near', { state: near });
    this.events.emit('near', near);
  }

  private onSignalingError(e: SignalingError): void {
    this.logEvent('signaling-error', { code: e.code, message: e.message, peerId: e.peerId ?? null });
    if (e.code === 'peer-connect-failed' || e.code === 'handshake-failed') {
      this.sawPeerThisAttempt = true;
      if (this.clock.now() - this.unlinkedAt >= this.timing.echoMs) this.deadEndAt = this.clock.now();
      if (!this.main) {
        if (this.phase === 'waiting') this.setPhase('connecting');
        const at = this.clock.now() + this.timing.connectFailedGraceMs;
        this.connectDeadline = Math.min(this.connectDeadline ?? Infinity, at);
      }
    } else if (e.code === 'decrypt-failed') {
      this.emitError('decrypt-failed', 'Someone is in this room with a different passphrase.');
    } else if (e.code === 'relay-failed') {
      this.emitError('relay-failed', e.message);
    }
  }

  // ---- stats, log, teardown ---------------------------------------------------------------------

  private pollStats(): void {
    const entry = this.main;
    if (!entry || this.statsBusy) return;
    this.statsBusy = true;
    this.lastStatsAt = this.clock.now();
    entry.channels.getStats().then(
      (report) => {
        this.statsBusy = false;
        if (this.main === entry) this.setPair(selectedPair(report));
      },
      (e: unknown) => {
        this.statsBusy = false;
        this.logEvent('error', { where: 'getStats', message: errText(e) });
      },
    );
  }

  private setPair(pair: PairInfo | null): void {
    const prev = this.pair;
    this.pair = pair;
    const text = pair ? describePair(pair) : 'unknown';
    if ((prev ? describePair(prev) : 'unknown') === text) return;
    this.logEvent('connection-kind', { text, relayed: pair?.relayed ?? null, family: pair?.family ?? null });
    this.events.emit('connection-kind', { pair, text, words: connectionWords(pair) });
  }

  private setPhase(p: RoomPhase): void {
    if (this.phase === p) return;
    this.phase = p;
    this.logEvent('status', { phase: p });
    this.events.emit('status', p);
  }

  private emitError(code: string, message: string): void {
    this.logEvent('error', { code, message });
    this.events.emit('error', { code, message });
  }

  private logEvent(type: string, data?: Record<string, LogValue>): void {
    this.log.push(type, data);
  }

  private async shutdown(reason: string): Promise<void> {
    this.stopTick();
    this.cancelWait?.();
    this.cancelWait = null;
    this.hold?.release();
    this.hold = null;
    if (this.recycleTimer !== null) this.clock.clearTimeout(this.recycleTimer);
    if (this.lostRetryTimer !== null) this.clock.clearTimeout(this.lostRetryTimer);
    this.recycleTimer = null;
    this.lostRetryTimer = null;
    this.stopRelayWatch();
    this.connectDeadline = null;
    if (typeof window !== 'undefined') window.removeEventListener('pagehide', this.onPageHide);
    for (const e of [...this.entries.values()]) e.link.close(reason);
    const sig = this.signaling;
    this.signaling = null;
    try {
      await sig?.leave();
    } catch (e) {
      this.logEvent('error', { where: 'signaling.leave', message: errText(e) });
    }
  }
}
