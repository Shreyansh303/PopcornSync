// Lanes: extra connections to the same person that carry only the movie, side by side.
//
// Why: Chrome's data channels run SCTP, which halves its speed after every lost packet, like TCP. Over a
// line that loses one packet in 2,000 (ordinary Wi-Fi or 5G) one connection brings about 16 Mbps at a
// 30 ms round trip and 4 Mbps at 5G's, however fast the line is. A 4K movie needs more. Each connection
// has its own speed, so many side by side add up, which is also how speed tests and download managers
// fill a line.
//
// The first connection (control, voice, the old bulk channel) stays as it is. Once linked, the leading side
// makes an offer per lane over the control channel, and the other answers; the addresses each side finds for
// itself follow as they come up. Nobody else is needed for it. The movie goes over the first connection
// until the first lane is up, and again if they are all gone. The other side may be an older page that does
// not know lanes: it never answers, and nothing changes.
import { every, errText, type ChannelLike, type Clock } from './channel.ts';
import type { LaneMsg, WithoutV } from './protocol.ts';

/** One extra connection. The real one wraps an RTCPeerConnection (trysteroSignaling.ts). */
export interface LaneConn {
  readonly channel: ChannelLike;
  offer(): Promise<string>;
  /** Takes the other side's offer and gives the answer to it. */
  answer(offer: string): Promise<string>;
  accept(answer: string): Promise<void>;
  /** An address this side found for itself, for the other side. */
  onCandidate(fn: (candidate: string) => void): void;
  /** One from the other side. Safe to call before the offer or answer has been taken in. */
  addCandidate(candidate: string): void;
  /** The connection failed. (The channel closing is noticed on the channel.) */
  onFailed(fn: () => void): void;
  close(): void;
}

export const LANE_COUNT = 16;
/** Addresses kept for a connection whose description is not there yet; a laptop has a handful. */
export const MAX_EARLY = 64;
/** Offers go out this many at a time, so that the first lanes are up soon and nothing is swamped. */
const BATCH = 4;
const BATCH_EVERY_MS = 250;
const CONNECT_MS = 12_000;
/** A lane that broke is replaced after this long; with no luck, later and later. */
const REPLACE_MS = [1000, 3000, 10_000, 30_000];

interface Lane {
  id: number;
  conn: LaneConn;
  up: boolean;
  timer: unknown;
}

export interface LanesOptions {
  clock: Clock;
  open: () => LaneConn;
  /** This side makes the offers. */
  leads: boolean;
  count?: number;
  send: (msg: WithoutV<LaneMsg>) => boolean;
  onUp: (id: number, channel: ChannelLike) => void;
  onDown: (id: number) => void;
  log?: (type: string, data?: Record<string, string | number | boolean | null>) => void;
}

export class Lanes {
  private readonly o: LanesOptions;
  private readonly count: number;
  private readonly lanes = new Map<number, Lane>();
  private nextId = 1;
  private closed = false;
  private stopBatches: (() => void) | null = null;
  private replaceTimer: unknown = null;
  /** Lanes that failed since one last came up. */
  private failures = 0;

  constructor(o: LanesOptions) {
    this.o = o;
    this.count = o.count ?? LANE_COUNT;
    if (o.leads) this.fill();
  }

  get up(): number {
    let n = 0;
    for (const l of this.lanes.values()) if (l.up) n++;
    return n;
  }

  onMessage(m: WithoutV<LaneMsg>): void {
    if (this.closed) return;
    const lane = this.lanes.get(m.n);
    if (m.k === 'offer') {
      if (this.o.leads || lane || this.lanes.size >= 2 * this.count) return;
      const made = this.make(m.n);
      if (!made) return;
      made.conn.answer(m.sdp ?? '').then(
        (sdp) => {
          if (this.lanes.get(m.n) === made) this.o.send({ t: 'lane', k: 'answer', n: m.n, sdp });
        },
        (e: unknown) => this.drop(made, errText(e)),
      );
    } else if (m.k === 'answer') {
      if (this.o.leads && lane && !lane.up) lane.conn.accept(m.sdp ?? '').catch((e: unknown) => this.drop(lane, errText(e)));
    } else if (m.k === 'ice') lane?.conn.addCandidate(m.sdp ?? '');
    else if (lane) this.drop(lane, 'the other side closed it', false);
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.stopBatches?.();
    if (this.replaceTimer !== null) this.o.clock.clearTimeout(this.replaceTimer);
    for (const l of [...this.lanes.values()]) this.drop(l, 'closed', false);
  }

  /** Makes offers until there are `count` lanes, a few at a time. */
  private fill(): void {
    if (this.stopBatches || this.closed) return;
    const batch = () => {
      for (let i = 0; i < BATCH && this.lanes.size < this.count; i++) {
        const lane = this.make(this.nextId++);
        if (!lane) return this.stopFilling();
        lane.conn.offer().then(
          (sdp) => {
            if (this.lanes.get(lane.id) === lane) this.o.send({ t: 'lane', k: 'offer', n: lane.id, sdp });
          },
          (e: unknown) => this.drop(lane, errText(e)),
        );
      }
      if (this.lanes.size >= this.count) this.stopFilling();
    };
    this.stopBatches = every(this.o.clock, BATCH_EVERY_MS, batch);
    batch();
  }

  private stopFilling(): void {
    this.stopBatches?.();
    this.stopBatches = null;
  }

  private make(id: number): Lane | null {
    let conn: LaneConn;
    try {
      conn = this.o.open();
    } catch (e) {
      this.o.log?.('lane-failed', { lane: id, reason: errText(e) });
      return null;
    }
    const lane: Lane = { id, conn, up: false, timer: null };
    this.lanes.set(id, lane);
    lane.timer = this.o.clock.setTimeout(() => this.drop(lane, 'not connected in time'), CONNECT_MS);
    const opened = () => {
      if (this.lanes.get(id) !== lane || lane.up) return;
      lane.up = true;
      this.failures = 0;
      this.o.clock.clearTimeout(lane.timer);
      if (this.up === 1 || this.up === this.count) this.o.log?.('lanes', { up: this.up });
      this.o.onUp(id, conn.channel);
    };
    conn.channel.addEventListener('open', opened);
    conn.channel.addEventListener('close', () => this.drop(lane, 'channel closed'));
    conn.onCandidate((c) => {
      if (this.lanes.get(id) === lane) this.o.send({ t: 'lane', k: 'ice', n: id, sdp: c });
    });
    conn.onFailed(() => this.drop(lane, 'connection failed'));
    if (conn.channel.readyState === 'open') opened();
    return lane;
  }

  private drop(lane: Lane, reason: string, tell = true): void {
    if (this.lanes.get(lane.id) !== lane) return;
    this.lanes.delete(lane.id);
    this.o.clock.clearTimeout(lane.timer);
    if (lane.up) this.o.onDown(lane.id);
    else this.failures++;
    try {
      lane.conn.close();
    } catch {
      // already closing
    }
    if (this.closed) return;
    this.o.log?.('lane-lost', { lane: lane.id, wasUp: lane.up, reason, left: this.up });
    if (tell) this.o.send({ t: 'lane', k: 'gone', n: lane.id });
    if (!this.o.leads || this.replaceTimer !== null) return;
    // With some lanes up, a few that cannot connect are soon tried again; with none, ever more seldom.
    const step = Math.min(REPLACE_MS.length - 1, Math.floor(this.failures / this.count));
    this.replaceTimer = this.o.clock.setTimeout(() => {
      this.replaceTimer = null;
      this.fill();
    }, REPLACE_MS[step]);
  }
}
