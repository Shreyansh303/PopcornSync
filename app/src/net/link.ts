// One link session with the other person over a control channel and a bulk channel: hello handshake,
// ping/pong, window requests in both directions, cancel, window-done, errors and extension messages.
// It knows nothing about trystero: Room makes a new Link (with a fresh session id) for every connection
// attempt, and tests run it on fake channels.

import { Door, type DoorOptions, type Visitor } from './door.ts';
import { Lanes, type LaneConn } from './lanes.ts';
import { Emitter, every, errText, randomU32, realClock, type ChannelLike, type Clock } from './channel.ts';
import {
  encodeControl,
  isIndex,
  MAX_CONTROL_CHARS,
  MAX_ERROR_CODE_CHARS,
  MAX_ERROR_MESSAGE_CHARS,
  MAX_ITEMS_PER_MESSAGE,
  MAX_NAME_CHARS,
  parseControl,
  PROTOCOL_VERSION,
  type CoreMessage,
  type ExtensionMsg,
  type Extensions,
  type HelloMsg,
  type Role,
  type WithoutV,
} from './protocol.ts';
import { Reassembler, type DropCounts, type ReassemblerLimits, type WindowFailed, type WindowReceived } from './reassembler.ts';
import { SendScheduler, type SchedulerConfig } from './scheduler.ts';

export const HELLO_INTERVAL_MS = 500;
export const HELLO_SLOW_AFTER_MS = 30_000;
export const HELLO_SLOW_INTERVAL_MS = 2000;
export const PING_INTERVAL_MS = 1000;
/** The receiver confirms bulk bytes at least this often while data arrives... */
export const PROGRESS_INTERVAL_MS = 50;
/** ...or after this many bytes, whichever comes first. */
export const PROGRESS_BYTES = 1024 * 1024;
/** Pings while the movie goes over lanes. */
const BUSY_PING_MS = 100;
const RTT_WINDOW_MS = 10_000;
const MAX_LOGGED_DROPS = 20;

export interface SelfInfo {
  client: string;
  name: string;
  role: Role;
}

export interface PeerHello {
  client: string;
  name: string;
  role: Role;
  /** The peer's session id for this link. */
  sid: number;
  /** The laptop it proved to be (door.ts); absent on a link without a door. */
  laptop?: string;
}

export type LinkState = 'opening' | 'linked' | 'closed';
export type HelloDecision = 'accept' | 'room-full';
export type LogData = Record<string, string | number | boolean | null>;

export interface LinkEvents {
  linked: PeerHello;
  /** They have shown who they are: answerDoor(). */
  visitor: Visitor;
  /** What they say about this side. */
  'door-answer': 'yes' | 'no' | 'wait';
  closed: { reason: string };
  /** The other side asked for a window. It is already queued: call supply(id, bytes) or failRequest(id, ...). */
  request: { id: number; index: number; urgent: boolean };
  /** The other side cancelled requests (already removed from the queue). */
  cancelled: { ids: number[]; all: boolean };
  window: WindowReceived;
  'window-failed': WindowFailed;
  /** An extension message (sync, chat, dev tools, ...). */
  message: ExtensionMsg;
  'room-full': void;
  /** The other person turned a third one away. */
  'turned-away': { client: string; name: string };
  /** page: the other page is going away (closed or reloading), not a Leave. */
  bye: { page: boolean };
  'version-mismatch': { ours: number; theirs: number };
  'peer-error': { code: string; message: string; id: number | null };
  rtt: number;
}

export interface LinkOptions {
  control: ChannelLike;
  bulk: ChannelLike;
  self: SelfInfo;
  clock?: Clock;
  scheduler?: Partial<SchedulerConfig>;
  limits?: Partial<ReassemblerLimits>;
  extensions?: Extensions;
  /** Send hello on our own. When false, wait for the peer's hello (used while another link is live). */
  active?: boolean;
  /** Decides on the peer's hello or hello-ack. Default: accept. */
  decide?: (peer: PeerHello) => HelloDecision;
  /** Ids for this side's requests. Room passes one counter for all its links, so an id never repeats in a room. Default: 1, 2, 3, ... per link. */
  nextRequestId?: () => number;
  /** Nothing is said or heard before both sides have let each other in (door.ts). */
  door?: Pick<DoorOptions, 'key' | 'certificates' | 'room'>;
  /** Makes an extra connection to the same person (lanes.ts). Left out: the movie goes over `bulk` only. */
  openLane?: () => LaneConn;
  lanes?: number;
  log?: (type: string, data?: LogData) => void;
}

export interface LinkStats {
  state: LinkState;
  sessionId: number;
  peer: { name: string; role: Role } | null;
  rttMs: number | null;
  /** Highest RTT in the last 10 s. */
  rttMaxMs: number | null;
  sendBps: number;
  recvBps: number;
  bufferedAmount: number;
  controlBufferedAmount: number;
  maxBufferedSeen: number;
  pacingBps: number | null;
  inFlightBytes: number;
  inFlightCapBytes: number;
  /** Measured bandwidth to the peer, bytes per second. */
  deliveryBps: number;
  /** Minimum RTT the flow control uses (data, else control ping). */
  minRttMs: number | null;
  /** Estimated queue on the way to the peer. */
  queueMs: number | null;
  flowMode: string | null;
  queueLength: number;
  queuedBytes: number;
  outstandingRequests: number;
  assemblingBytes: number;
  /** Extra connections in use, and frames sent again because one stalled or was lost. */
  lanes: number;
  framesResent: number;
  windowsSent: number;
  windowsReceived: number;
  framesDropped: DropCounts;
  controlDropped: number;
  silentMs: number;
}

export class Link {
  readonly events = new Emitter<LinkEvents>();
  readonly sessionId = randomU32();
  state: LinkState = 'opening';
  peer: PeerHello | null = null;
  /** The last hello received on this link, accepted or not (who turned us away, for example). */
  heard: PeerHello | null = null;
  /**
   * The other side has shown that it accepted this side too: a hello-ack, or any message after the
   * handshake. Until then a link this side accepted may still be refused (room-full).
   */
  confirmed = false;
  readonly createdAt: number;
  /** When the hello handshake completed. */
  linkedAt: number | null = null;
  lastHeardAt: number;

  private readonly opts: LinkOptions;
  private readonly clock: Clock;
  private readonly control: ChannelLike;
  private readonly bulk: ChannelLike;
  private readonly reassembler: Reassembler;
  private scheduler: SendScheduler | null = null;
  private readonly log: (type: string, data?: LogData) => void;
  private stopHello: (() => void) | null = null;
  private stopPing: (() => void) | null = null;
  private ownRequestId = 1;
  /** Turning this peer away: room-full is sent and the link closes shortly. */
  private rejecting = false;
  private pingN = 0;
  private rttMs: number | null = null;
  private readonly rttSamples: { at: number; ms: number }[] = [];
  private controlDropped = 0;
  private versionReported = false;
  /** Something was heard at the door. */
  private knocked = false;
  private lanes: Lanes | null = null;
  private readonly door: Door | null;
  private readonly beforeOpen: WithoutV<CoreMessage>[] = [];
  /** Per lane: bytes received, and how many of them the other side was told of. */
  private readonly laneRx = new Map<number, { bytes: number; told: number }>();
  private pingAt = -Infinity;
  /** Received on all channels, and how much of it on lanes. */
  private rxBytes = 0;
  private laneBytes = 0;
  private progressSentBytes = 0;
  private progressSentAt = -Infinity;
  private progressTimer: unknown = null;
  private readonly detach: () => void;

  constructor(opts: LinkOptions) {
    this.opts = opts;
    this.clock = opts.clock ?? realClock;
    this.control = opts.control;
    this.bulk = opts.bulk;
    this.log = opts.log ?? (() => {});
    this.createdAt = this.clock.now();
    this.lastHeardAt = this.createdAt;
    this.events.onListenerError = (type, e) => this.log('listener-error', { event: type, message: errText(e) });
    this.control.binaryType = 'arraybuffer';
    this.bulk.binaryType = 'arraybuffer';
    this.reassembler = new Reassembler({
      session: this.sessionId,
      clock: this.clock,
      limits: opts.limits,
      onWindow: (w) => this.events.emit('window', w),
      onFailed: (f) => {
        if (f.reason !== 'cancelled' && f.reason !== 'link-lost' && !f.reason.startsWith('peer-error')) this.sendCancel([f.id]);
        this.events.emit('window-failed', f);
      },
    });

    const { door } = opts;
    this.door = !door ? null : new Door({
      ...door,
      self: { ...opts.self, name: opts.self.name.slice(0, MAX_NAME_CHARS) },
      // Chrome can bring their first message before it says that the channel is open. Each answer is given only once.
      send: (m) => {
        if (this.control.readyState === 'open') this.sendCore(m);
        else this.beforeOpen.push(m);
      },
      onVisitor: (v) => {
        this.log('door-visitor', { role: v.role });
        this.events.emit('visitor', v);
      },
      onAnswer: (a) => {
        this.log('door-answer', { answer: a });
        this.events.emit('door-answer', a);
        this.afterDoor();
      },
      onFailed: (reason) => {
        this.log('door-failed', { reason });
        this.close('not known at the door');
      },
    });

    const onCtlOpen = () => {
      for (const m of this.beforeOpen.splice(0)) this.sendCore(m);
      this.startHello();
    };
    const onCtlMsg = (e: Event) => this.onControl((e as MessageEvent).data);
    const onBulkMsg = (e: Event) => this.onBulk((e as MessageEvent).data);
    const onClose = () => this.close('channel closed');
    const onErr = (name: string) => (e: Event) => {
      const err = (e as Event & { error?: { message?: string } }).error;
      this.log('channel-error', { channel: name, message: err?.message ?? 'unknown' });
    };
    const onCtlErr = onErr('control');
    const onBulkErr = onErr('bulk');
    this.control.addEventListener('open', onCtlOpen);
    this.control.addEventListener('message', onCtlMsg);
    this.control.addEventListener('close', onClose);
    this.control.addEventListener('error', onCtlErr);
    this.bulk.addEventListener('message', onBulkMsg);
    this.bulk.addEventListener('close', onClose);
    this.bulk.addEventListener('error', onBulkErr);
    this.detach = () => {
      this.control.removeEventListener('open', onCtlOpen);
      this.control.removeEventListener('message', onCtlMsg);
      this.control.removeEventListener('close', onClose);
      this.control.removeEventListener('error', onCtlErr);
      this.bulk.removeEventListener('message', onBulkMsg);
      this.bulk.removeEventListener('close', onClose);
      this.bulk.removeEventListener('error', onBulkErr);
    };
    if (this.control.readyState === 'open') this.clock.setTimeout(() => this.startHello(), 0);
  }

  /** Neither closed nor turning this peer away. */
  get live(): boolean {
    return this.state !== 'closed' && !this.rejecting;
  }

  /** Linked and usable (not turning this peer away). */
  get linked(): boolean {
    return this.state === 'linked' && !this.rejecting;
  }

  // ---- the door ---------------------------------------------------------------------------------

  /** Who is there, once they have shown it; null on a link without a door. */
  get visitor(): Visitor | null {
    return this.door?.visitor ?? null;
  }

  /** 'no' also ends the link. */
  answerDoor(answer: 'yes' | 'no' | 'wait'): void {
    if (this.state !== 'opening' || this.rejecting) return;
    this.door?.answer(answer);
    this.log('door-said', { answer });
    if (answer === 'no') this.turnAway('not let in');
    else this.afterDoor();
  }

  private afterDoor(): void {
    // The other side says hello as well, but it may be waiting behind another link.
    if (this.door?.passed && this.state === 'opening' && this.opts.active !== false) this.sendCore(this.helloMsg('hello'));
  }

  // ---- handshake --------------------------------------------------------------------------------

  private helloMsg(t: 'hello' | 'hello-ack'): WithoutV<HelloMsg> {
    const s = this.opts.self;
    return { t, client: s.client, name: s.name.slice(0, MAX_NAME_CHARS), role: s.role, sid: this.sessionId };
  }

  private startHello(): void {
    if (this.state !== 'opening' || this.stopHello || this.opts.active === false) return;
    // Pre-negotiated channels drop messages until the other side has created theirs, so keep saying
    // hello until it is answered: every 500 ms for 30 s, then every 2 s.
    const started = this.clock.now();
    let slow = false;
    const send = () => (this.door && !this.door.passed ? this.door.knock() : this.sendCore(this.helloMsg('hello')));
    send();
    let stop = every(this.clock, HELLO_INTERVAL_MS, () => {
      if (this.state !== 'opening') return this.stopHello?.();
      send();
      if (!slow && this.clock.now() - started > HELLO_SLOW_AFTER_MS) {
        slow = true;
        stop();
        stop = every(this.clock, HELLO_SLOW_INTERVAL_MS, () => (this.state === 'opening' ? send() : this.stopHello?.()));
        this.log('hello-slow', { message: 'no answer for 30 s; still saying hello every 2 s' });
      }
    });
    this.stopHello = () => {
      stop();
      this.stopHello = null;
    };
  }

  /** Makes a passive link start saying hello (the live link it waited behind is gone). */
  activate(): void {
    this.opts.active = true;
    if (this.control.readyState === 'open') this.startHello();
  }

  /** Stops saying hello (another link became the live one); still answers the peer's hello. */
  deactivate(): void {
    this.opts.active = false;
    this.stopHello?.();
  }

  private onHello(msg: HelloMsg): void {
    if (this.rejecting) return;
    // Who they are was settled at the door, and does not change afterwards.
    const v = this.visitor;
    const peer: PeerHello = v ? { client: v.client, name: v.name, role: v.role, sid: msg.sid, laptop: v.laptop } : { client: msg.client, name: msg.name, role: msg.role, sid: msg.sid };
    this.heard = peer;
    if (this.state === 'linked') {
      // The peer missed our ack and said hello again.
      if (msg.t === 'hello' && this.peer && msg.sid === this.peer.sid) this.sendCore(this.helloMsg('hello-ack'));
      return;
    }
    if (this.state !== 'opening') return;
    const decision = this.opts.decide ? this.opts.decide(peer) : 'accept';
    if (decision === 'room-full') {
      this.rejectRoomFull();
      return;
    }
    if (msg.t === 'hello') this.sendCore(this.helloMsg('hello-ack'));
    else this.confirmed = true; // a hello-ack: they accepted ours
    this.markLinked(peer);
  }

  /**
   * Tells this peer the room is full, then closes the link. Sending stops at once and this side's
   * outstanding requests fail ('link-lost') right away; the channels close a moment later, so the
   * message can leave first.
   */
  rejectRoomFull(): void {
    if (this.state === 'closed' || this.rejecting) return;
    this.turnAway('room full (sent)', () => this.sendCore({ t: 'room-full' }));
  }

  private turnAway(reason: string, say?: () => void): void {
    this.rejecting = true;
    this.stopHello?.();
    this.stopPing?.();
    this.scheduler?.close();
    this.lanes?.close();
    this.reassembler.close('link-lost');
    say?.();
    this.clock.setTimeout(() => this.close(reason), 1000);
  }

  private markLinked(peer: PeerHello): void {
    this.peer = peer;
    this.state = 'linked';
    this.linkedAt = this.clock.now();
    this.stopHello?.();
    this.scheduler = new SendScheduler(this.bulk, {
      session: peer.sid,
      clock: this.clock,
      config: this.opts.scheduler,
      onDone: (d) => this.sendCore({ t: 'window-done', id: d.id, index: d.index, bytes: d.bytes, sha256: d.sha256 }),
      onError: (where, message) => this.log('send-error', { where, message }),
    });
    this.stopPing = every(this.clock, PING_INTERVAL_MS, () => this.ping());
    this.ping();
    if (this.confirmed) this.startLanes();
    this.events.emit('linked', peer);
  }

  private ping(): void {
    this.pingAt = this.clock.now();
    this.sendCore({ t: 'ping', n: ++this.pingN, ts: this.pingAt });
  }

  /** Once both sides have accepted each other: the extra connections for the movie (lanes.ts). */
  private startLanes(): void {
    const { openLane } = this.opts;
    if (this.lanes || !openLane || !this.peer || this.state !== 'linked' || this.rejecting) return;
    this.lanes = new Lanes({
      clock: this.clock,
      open: openLane,
      // One of the two makes the offers; which one does not matter.
      leads: this.sessionId < this.peer.sid,
      count: this.opts.lanes,
      send: (m) => this.sendCore(m),
      onUp: (id, channel) => {
        channel.binaryType = 'arraybuffer';
        channel.addEventListener('message', (e) => this.onBulk((e as MessageEvent).data, id));
        this.scheduler?.addLane(id, channel);
      },
      onDown: (id) => {
        this.laneRx.delete(id);
        this.scheduler?.removeLane(id);
      },
      log: this.log,
    });
  }

  // ---- receiving --------------------------------------------------------------------------------

  private onControl(data: unknown): void {
    if (this.state === 'closed') return;
    this.lastHeardAt = this.clock.now();
    const r = parseControl(data, this.opts.extensions);
    if (r.kind === 'drop') {
      this.controlDropped++;
      if (this.controlDropped <= MAX_LOGGED_DROPS) this.log('control-dropped', { reason: r.reason });
      return;
    }
    if (r.kind === 'version') {
      if (!this.versionReported) {
        this.versionReported = true;
        this.log('version-mismatch', { ours: PROTOCOL_VERSION, theirs: r.theirs });
        this.sendCore({ t: 'error', code: 'version-mismatch', message: `this side speaks protocol v${PROTOCOL_VERSION}` });
        this.events.emit('version-mismatch', { ours: PROTOCOL_VERSION, theirs: r.theirs });
      }
      return;
    }
    if (this.door && !this.door.passed && !(r.kind === 'core' && this.atDoor(r.msg))) return;
    if (r.kind === 'ext') {
      if (this.state === 'linked') this.events.emit('message', r.msg);
      return;
    }
    this.onCore(r.msg);
    this.scheduler?.pump();
  }

  /** What counts from someone who is not in yet. */
  private atDoor(msg: CoreMessage): boolean {
    if (msg.t === 'door') this.knocked = true;
    else if (msg.t === 'hello' && !this.knocked && !this.versionReported) {
      // A page from before there was a door: it comes in once it is reloaded.
      this.versionReported = true;
      this.log('version-mismatch', { ours: PROTOCOL_VERSION, theirs: PROTOCOL_VERSION });
      this.events.emit('version-mismatch', { ours: PROTOCOL_VERSION, theirs: PROTOCOL_VERSION });
    }
    return msg.t === 'door' || msg.t === 'room-full' || msg.t === 'bye';
  }

  private onCore(msg: CoreMessage): void {
    if (msg.t === 'door') {
      if (!this.rejecting && this.state === 'opening') this.door?.onMessage(msg);
      return;
    }
    if (this.state === 'linked' && msg.t !== 'hello' && msg.t !== 'room-full' && msg.t !== 'turned-away') {
      this.confirmed = true;
      this.startLanes();
    }
    switch (msg.t) {
      case 'hello':
      case 'hello-ack':
        this.onHello(msg);
        return;
      case 'room-full':
        // From someone still at the door: only once it is known who they are.
        if (this.door && this.state === 'opening') this.door.after(() => this.events.emit('room-full', undefined));
        else this.events.emit('room-full', undefined);
        return;
      case 'bye':
        this.events.emit('bye', { page: msg.page === true });
        return;
      case 'turned-away':
        if (this.state === 'linked') this.events.emit('turned-away', { client: msg.client, name: msg.name });
        return;
      case 'error':
        if (msg.id !== undefined) this.reassembler.fail(msg.id, `peer-error: ${msg.code}`);
        this.events.emit('peer-error', { code: msg.code, message: msg.message, id: msg.id ?? null });
        return;
    }
    if (this.state !== 'linked') return;
    switch (msg.t) {
      case 'ping':
        this.sendCore({ t: 'pong', n: msg.n, ts: msg.ts });
        return;
      case 'pong': {
        const now = this.clock.now();
        const rtt = Math.round((now - msg.ts) * 10) / 10;
        if (rtt < 0) return;
        this.rttMs = rtt;
        this.scheduler?.noteControlRtt(rtt);
        this.rttSamples.push({ at: now, ms: rtt });
        while (this.rttSamples.length && now - this.rttSamples[0].at > RTT_WINDOW_MS) this.rttSamples.shift();
        this.events.emit('rtt', rtt);
        return;
      }
      case 'req':
        for (const it of msg.items) {
          const res = this.scheduler!.request(it.id, it.index, msg.urgent);
          if (res === 'ok') this.events.emit('request', { id: it.id, index: it.index, urgent: msg.urgent });
          else if (res === 'queue-full') this.sendCore({ t: 'error', code: 'queue-full', message: 'too many queued requests', id: it.id });
        }
        return;
      case 'cancel': {
        if (msg.all) this.scheduler!.cancelAll();
        else this.scheduler!.cancel(msg.ids);
        this.events.emit('cancelled', { ids: msg.ids, all: msg.all });
        return;
      }
      case 'window-done':
        this.reassembler.onDone(msg);
        return;
      case 'progress':
        this.scheduler!.onProgress(msg.bytes);
        if (msg.lanes) {
          this.scheduler!.onLaneProgress(msg.lanes);
          // The lanes' queue shows on the ping. Sent from here, not a timer: a hidden tab's timers are slow.
          if (this.clock.now() - this.pingAt >= BUSY_PING_MS) this.ping();
        }
        return;
      case 'lane':
        this.lanes?.onMessage(msg);
        return;
    }
  }

  /** Movie bytes received on this link. */
  get received(): number {
    return this.rxBytes;
  }

  /** When the last piece of a window came in. */
  lastBulkAt = -Infinity;

  private onBulk(data: unknown, lane = 0): void {
    if (this.state === 'closed') return;
    const now = this.clock.now();
    this.lastHeardAt = now;
    if (this.state !== 'linked') return;
    this.lastBulkAt = now;
    const size = data instanceof ArrayBuffer ? data.byteLength : 0;
    this.rxBytes += size;
    if (lane) {
      const rx = this.laneRx.get(lane);
      if (rx) rx.bytes += size;
      else this.laneRx.set(lane, { bytes: size, told: 0 });
      this.laneBytes += size;
    }
    this.reassembler.onFrame(data);
    // Event-driven (no timer while data keeps coming), so a hidden tab's timer throttling does not slow it.
    if (now - this.progressSentAt >= PROGRESS_INTERVAL_MS || this.rxBytes - this.progressSentBytes >= PROGRESS_BYTES) this.sendProgress();
    else if (this.progressTimer === null) {
      this.progressTimer = this.clock.setTimeout(() => {
        this.progressTimer = null;
        if (this.state === 'linked' && this.rxBytes > this.progressSentBytes) this.sendProgress();
      }, PROGRESS_INTERVAL_MS);
    }
  }

  private sendProgress(): void {
    this.progressSentAt = this.clock.now();
    this.progressSentBytes = this.rxBytes;
    const lanes: [number, number][] = [];
    for (const [id, rx] of this.laneRx) {
      if (rx.bytes === rx.told) continue;
      rx.told = rx.bytes;
      lanes.push([id, rx.bytes]);
    }
    this.sendCore({ t: 'progress', bytes: this.rxBytes - this.laneBytes, ...(lanes.length ? { lanes } : {}) });
  }

  // ---- sending ----------------------------------------------------------------------------------

  private sendCore(msg: WithoutV<CoreMessage>): boolean {
    return this.sendRaw(encodeControl(msg), msg.t);
  }

  private sendRaw(text: string, type: string): boolean {
    if (text.length > MAX_CONTROL_CHARS) {
      // The other side would drop it unread: say so here instead of reporting it sent.
      this.log('control-too-long', { type, chars: text.length, max: MAX_CONTROL_CHARS });
      return false;
    }
    if (this.control.readyState !== 'open') return false;
    try {
      this.control.send(text);
      return true;
    } catch (e) {
      this.log('control-send-error', { type, message: errText(e) });
      return false;
    }
  }

  /**
   * Sends an extension message ({ t, ...fields }; v is added). Returns false when not linked, or when its
   * JSON is longer than MAX_CONTROL_CHARS (16 KiB), which the other side would drop.
   */
  send(msg: { t: string; [field: string]: unknown }): boolean {
    if (this.state !== 'linked' || this.rejecting) return false;
    return this.sendRaw(encodeControl(msg as Omit<ExtensionMsg, 'v'>), msg.t);
  }

  /**
   * Asks for windows by index. Returns the request ids (one per index), or null if not linked or too
   * many requests are outstanding. Each ends in a 'window' or 'window-failed' event. An index the
   * protocol does not allow (not an integer from 0 to 2^31 - 1) throws a RangeError: the other side
   * would drop the whole request, and it would never end.
   */
  request(indexes: number[], opts: { urgent?: boolean } = {}): number[] | null {
    for (const i of indexes) if (!isIndex(i)) throw new RangeError(`not a window index: ${String(i)}`);
    if (this.state !== 'linked' || this.rejecting || indexes.length === 0) return null;
    // All or nothing, so no id is ever handed out (or failed) for a request that was not made.
    if (indexes.length > this.reassembler.free()) return null;
    const items: { id: number; index: number }[] = [];
    for (const index of indexes) {
      let id = this.nextId();
      while (this.reassembler.has(id)) id = this.nextId();
      this.reassembler.expect(id, index);
      items.push({ id, index });
    }
    for (let i = 0; i < items.length; i += MAX_ITEMS_PER_MESSAGE) {
      this.sendCore({ t: 'req', items: items.slice(i, i + MAX_ITEMS_PER_MESSAGE), urgent: opts.urgent === true });
    }
    return items.map((it) => it.id);
  }

  private nextId(): number {
    if (this.opts.nextRequestId) return this.opts.nextRequestId();
    const id = this.ownRequestId;
    this.ownRequestId = id >= 0xffffffff ? 1 : id + 1;
    return id;
  }

  /** Cancels requests this side made (or all of them). Their 'window-failed' fires with reason 'cancelled'. */
  cancel(ids: number[] | 'all'): void {
    if (ids === 'all') {
      this.reassembler.failAll('cancelled');
      if (this.state === 'linked') this.sendCore({ t: 'cancel', ids: [], all: true });
      return;
    }
    const known = ids.filter((id) => this.reassembler.fail(id, 'cancelled'));
    if (known.length) this.sendCancel(known);
  }

  private sendCancel(ids: number[]): void {
    if (this.state !== 'linked') return;
    for (let i = 0; i < ids.length; i += MAX_ITEMS_PER_MESSAGE) this.sendCore({ t: 'cancel', ids: ids.slice(i, i + MAX_ITEMS_PER_MESSAGE), all: false });
  }

  /** The bytes for a window the other side requested. Returns false if the request is gone (cancelled). */
  supply(id: number, bytes: Uint8Array<ArrayBuffer>): boolean {
    if (!this.scheduler) return false;
    const r = this.scheduler.supply(id, bytes);
    if (r === 'too-large') {
      this.failRequest(id, 'too-large', 'window larger than the protocol limit');
      return false;
    }
    return r === 'ok';
  }

  /**
   * Answers a request with an error instead of bytes (for example a window index that does not exist).
   * Code and message are cut to the protocol's limits (64 and 500 characters), so the answer always
   * arrives. Returns false if the request is not queued here (already answered, cancelled, or another link's).
   */
  failRequest(id: number, code: string, message: string): boolean {
    if (!this.scheduler || !this.scheduler.has(id)) return false;
    this.scheduler.cancel([id]);
    return this.sendCore({ t: 'error', code: String(code).slice(0, MAX_ERROR_CODE_CHARS), message: String(message).slice(0, MAX_ERROR_MESSAGE_CHARS), id });
  }

  setMaxRate(bytesPerSec: number | null): void {
    this.scheduler?.setMaxRate(bytesPerSec);
  }

  /** page: this page is going away (pagehide), as opposed to leaving on purpose. */
  sendBye(page = false): void {
    this.sendCore(page ? { t: 'bye', page: true } : { t: 'bye' });
  }

  /** Tells the other person that this side turned someone away. */
  sendTurnedAway(client: string, name: string): void {
    if (this.state === 'linked') this.sendCore({ t: 'turned-away', client, name: name.slice(0, MAX_NAME_CHARS) });
  }

  stats(): LinkStats {
    const now = this.clock.now();
    const s = this.scheduler?.stats();
    let rttMax: number | null = null;
    for (const r of this.rttSamples) if (now - r.at <= RTT_WINDOW_MS) rttMax = Math.max(rttMax ?? 0, r.ms);
    return {
      state: this.state,
      sessionId: this.sessionId,
      peer: this.peer ? { name: this.peer.name, role: this.peer.role } : null,
      rttMs: this.rttMs,
      rttMaxMs: rttMax,
      sendBps: s?.sendBps ?? 0,
      recvBps: this.reassembler.receiveBps(),
      bufferedAmount: s?.bufferedAmount ?? this.bulk.bufferedAmount,
      controlBufferedAmount: this.control.bufferedAmount,
      maxBufferedSeen: s?.maxBufferedSeen ?? 0,
      pacingBps: s ? s.pacingBps : null,
      inFlightBytes: s?.inFlightBytes ?? 0,
      inFlightCapBytes: s?.inFlightCapBytes ?? 0,
      deliveryBps: s?.deliveryBps ?? 0,
      minRttMs: s?.minRttMs ?? null,
      queueMs: s?.queueMs ?? null,
      flowMode: s?.mode ?? null,
      queueLength: s?.queueLength ?? 0,
      queuedBytes: s?.queuedBytes ?? 0,
      outstandingRequests: this.reassembler.outstanding().length,
      assemblingBytes: this.reassembler.assembling(),
      lanes: s?.lanes ?? 0,
      framesResent: s?.framesResent ?? 0,
      windowsSent: s?.windowsSent ?? 0,
      windowsReceived: this.reassembler.windowsReceived,
      framesDropped: { ...this.reassembler.drops },
      controlDropped: this.controlDropped,
      silentMs: Math.round(now - this.lastHeardAt),
    };
  }

  /** Outstanding requests this side made: what to ask for again after a reconnect. */
  outstanding(): { id: number; index: number }[] {
    return this.reassembler.outstanding();
  }

  /** How a request is getting on: milliseconds since the last piece of its own window, and of any window (null: none yet). */
  progressOf(id: number): { own: number | null; any: number | null } {
    return { own: this.reassembler.sincePiece(id), any: this.lastBulkAt === -Infinity ? null : this.clock.now() - this.lastBulkAt };
  }

  /** Ends the link: timers stop, queued windows are dropped, outstanding requests fail with 'link-lost'. */
  close(reason: string): void {
    if (this.state === 'closed') return;
    this.state = 'closed';
    this.door?.close();
    this.stopHello?.();
    this.stopPing?.();
    if (this.progressTimer !== null) this.clock.clearTimeout(this.progressTimer);
    this.scheduler?.close();
    this.lanes?.close();
    this.reassembler.close('link-lost');
    this.detach();
    for (const ch of [this.control, this.bulk]) {
      if (ch.readyState === 'open' || ch.readyState === 'connecting') {
        try {
          ch.close();
        } catch {
          // already closing
        }
      }
    }
    this.log('link-closed', { reason });
    this.events.emit('closed', { reason });
  }
}
