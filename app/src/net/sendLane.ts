// The sender's view of the lanes (extra connections that carry only the movie, see lanes.ts).
//
// SendLane is one of them: what is on its way there, how fast it delivers, how much more it may take.
// SendLanes is all of them together: which lane gets the next frame, how fast all may go together, and
// what has to be sent again.
// - A frame goes to the lane that will be done with it first, of those that take one more. Each lane may
//   have a little more on its way than its own measured rate needs, so none runs dry and none builds a pile.
// - A lane that confirms nothing for a while (a lost packet that had to time out) gets nothing new, and what
//   is on its way there goes out again on others; so does everything on a lane that is gone.
// - All together: a pace (token bucket) under the ceiling, and a bound on the bytes on their way. The queue
//   they build in the line is seen on the first connection's ping, which carries no movie: its round trip
//   above the lowest one. Lost packets do not disturb that, unlike the frames' own round trips. A long queue
//   lowers the pace to a little under what gets through, so voice and play/pause stay quick; when three
//   cuts do not help, the queue is not ours (or the way got longer) and its round trip becomes the normal one.
//   When the line was dead for a moment, next to nothing got through and the pace falls to the floor: it then
//   climbs back fast to most of what the line did before.
import type { ChannelLike } from './channel.ts';
import { MAX_FRAME_BYTES } from './protocol.ts';
import { WindowedExtreme } from './rate.ts';

/** A lane always may have this much on its way: one frame leaving, one waiting behind it. */
const MIN_OUTSTANDING = 2 * MAX_FRAME_BYTES;
/** Room to grow: this many times what the measured rate needs. A lane that can do more then shows it. */
const GAIN = 1.5;
/** On top of the round trip: the receiver's confirmations come every 50 ms, and a frame is 64 KiB. */
const HEADROOM_MS = 120;
const RATE_SPAN_MS = 300;
const RATE_WINDOW_MS = 3000;
/** Assumed until a lane has delivered something (1 Mbps). */
const UNKNOWN_BPS = 125_000;
/** Nothing confirmed for this long plus four round trips, with something on its way: stalled. */
export const LANE_STALL_MS = 500;

export interface LaneFrame<T> {
  what: T;
  len: number;
  /** The lane's byte count once it was sent. */
  end: number;
  at: number;
  /** Already sent again on another lane. */
  copied: boolean;
}

export class SendLane<T> {
  readonly id: number;
  readonly channel: ChannelLike;
  /** Not confirmed yet, oldest first (the channel is ordered). */
  frames: LaneFrame<T>[] = [];
  private sent = 0;
  private acked = 0;
  private confirmedAt: number;
  private readonly rates = new WindowedExtreme(RATE_WINDOW_MS, 'max');
  private lastRate = 0;
  private history: { at: number; acked: number }[];

  constructor(id: number, channel: ChannelLike, now: number) {
    this.id = id;
    this.channel = channel;
    this.confirmedAt = now;
    this.history = [{ at: now, acked: 0 }];
  }

  get outstanding(): number {
    return this.sent - this.acked;
  }

  /** Bytes per second it has been delivering, or null before it delivered anything. */
  bps(now: number): number | null {
    const r = this.rates.get(now);
    if (r !== null) this.lastRate = r;
    return this.lastRate > 0 ? this.lastRate : null;
  }

  takes(len: number, now: number, rttMs: number): boolean {
    if (this.channel.readyState !== 'open' || this.stalled(now, rttMs)) return false;
    const cap = Math.max(MIN_OUTSTANDING, (GAIN * (this.bps(now) ?? 0) * (rttMs + HEADROOM_MS)) / 1000);
    return this.outstanding === 0 || this.outstanding + len <= cap;
  }

  /** When a frame given to it now would be through, in ms. */
  eta(len: number, now: number): number {
    return ((this.outstanding + len) * 1000) / Math.max(UNKNOWN_BPS, this.bps(now) ?? 0);
  }

  stalled(now: number, rttMs: number): boolean {
    return this.frames.length > 0 && now - Math.max(this.confirmedAt, this.frames[0].at) > LANE_STALL_MS + 4 * rttMs;
  }

  push(what: T, len: number, now: number): void {
    // After a rest, the time without anything to send says nothing about its rate.
    if (this.outstanding === 0) this.history = [{ at: now, acked: this.acked }];
    this.sent += len;
    this.frames.push({ what, len, end: this.sent, at: now, copied: false });
  }

  /** The receiver has `total` bytes from this lane. Returns how many are new. */
  confirm(total: number, now: number): number {
    const t = Math.min(total, this.sent);
    const fresh = t - this.acked;
    if (!(fresh > 0)) return 0;
    this.acked = t;
    this.confirmedAt = now;
    let n = 0;
    while (n < this.frames.length && this.frames[n].end <= t) n++;
    if (n) this.frames.splice(0, n);
    this.history.push({ at: now, acked: t });
    while (this.history.length > 2 && now - this.history[1].at >= RATE_SPAN_MS) this.history.shift();
    const from = this.history[0];
    if (now - from.at >= 100) this.rates.add(now, ((t - from.acked) * 1000) / (now - from.at));
    return fresh;
  }
}

const ADJUST_MS = 200;
/** The pace when the first lane comes up (24 Mbps), and its growth per ADJUST_MS until the first queue, and after. */
const START_BPS = 3_000_000;
const GROW_FIRST = 1.5;
const GROW = 1.08;
/**
 * The queue: hold the pace above the first, lower it above the second. Not only the line's: Chrome does all
 * of WebRTC, voice included, on one thread, which is full at about 60 Mbps on a thin laptop. The ping waits
 * for that thread too, so this also leaves room for voice there.
 */
const QUEUE_HOLD_MS = 40;
const QUEUE_CUT_MS = 80;
/** To this share of what gets through, at most once per CUT_EVERY_MS. */
const CUT_GAIN = 0.85;
const CUT_EVERY_MS = 800;
const CUTS_IN_VAIN = 3;
/** After a sudden fall to less than half of the usual rate: fast growth up to this share of it. */
const CLIMB_TO = 0.7;
/** The usual rate forgets this share of itself per ADJUST_MS in which something got through (half in 7 s). */
const USUAL_DECAY = 0.02;
/** The lowest ping of this long is the line's round trip now, of that long its normal one. */
const PING_SPAN_MS = 700;
const PING_BASE_MS = 60_000;
/** Bytes on their way on all lanes: twice what the delivered rate needs, and at least this. */
const MIN_ON_THE_WAY = 8 * MAX_FRAME_BYTES;
const TOTAL_GAIN = 2;
const TOTAL_HEADROOM_MS = 150;
const DELIVERED_SPAN_MS = 400;
/** Unused credit: at most this much time at the pace. */
const CREDIT_MS = 100;

export class SendLanes<T> {
  private readonly lanes = new Map<number, SendLane<T>>();
  /** To be sent again, before anything new. */
  private again: T[] = [];
  /** The pace, bytes per second. */
  private pace = START_BPS;
  private starting = true;
  private credit = MAX_FRAME_BYTES;
  private creditAt: number;
  private adjustedAt: number;
  private paceBound = false;
  private readonly pings = new WindowedExtreme(PING_SPAN_MS, 'min');
  private basePings = new WindowedExtreme(PING_BASE_MS, 'min');
  private lastPing: number | null = null;
  private cutAt = -Infinity;
  private cuts = 0;
  /** What usually gets through, bytes per second. */
  private usual = 0;
  /** Up to here the pace grows fast again; 0: not climbing back. */
  private climbTo = 0;
  /** The pace grew fast since the last cut. */
  private climbed = false;
  private delivered = 0;
  private deliveredLog: { at: number; bytes: number }[] = [];
  private readonly best = new WindowedExtreme(RATE_WINDOW_MS, 'max');
  private lastBest = 0;
  /** Counted by whoever sends them. */
  resent = 0;

  constructor(now: number) {
    this.creditAt = now;
    this.adjustedAt = now;
  }

  get size(): number {
    return this.lanes.size;
  }

  add(id: number, channel: ChannelLike, now: number): void {
    this.lanes.set(id, new SendLane<T>(id, channel, now));
  }

  /** The lane is gone: what was on its way there goes out again. */
  remove(id: number): void {
    const lane = this.lanes.get(id);
    if (!lane) return;
    this.lanes.delete(id);
    for (const f of lane.frames) if (!f.copied) this.again.push(f.what);
  }

  /** The receiver has `total` bytes from lane `id`. */
  confirm(id: number, total: number, now: number): void {
    this.delivered += this.lanes.get(id)?.confirm(total, now) ?? 0;
  }

  /** A round trip on the first connection. */
  ping(ms: number, now: number): void {
    this.lastPing = ms;
    this.pings.add(now, ms);
    this.basePings.add(now, ms);
  }

  get rttMs(): number {
    return Math.min(1000, this.base ?? 100);
  }

  private base: number | null = null;

  /** The queue in the line, ms. */
  queueMs(now: number): number {
    const ping = this.pings.get(now) ?? this.lastPing;
    this.base = this.basePings.get(now) ?? this.base;
    return ping === null || this.base === null ? 0 : Math.max(0, ping - this.base);
  }

  onTheWay(now: number): number {
    let n = 0;
    for (const l of this.lanes.values()) if (!l.stalled(now, this.rttMs)) n += l.outstanding;
    return n;
  }

  /** What gets through on all lanes: the most in the last seconds, bytes per second. */
  deliveredBps(now: number): number {
    const b = this.best.get(now);
    if (b !== null) this.lastBest = b;
    return this.lastBest;
  }

  totalCap(now: number): number {
    // At the start the measurement lags what the line can do: the pace says how much may be out there.
    const bps = Math.max(TOTAL_GAIN * this.deliveredBps(now), this.starting ? this.pace : 0);
    return Math.max(MIN_ON_THE_WAY, (bps * (this.rttMs + TOTAL_HEADROOM_MS)) / 1000);
  }

  get paceBps(): number {
    return this.pace;
  }

  /** What was sent and may still be lost, and what is to be sent again. */
  unconfirmed(): T[] {
    return [...this.again, ...[...this.lanes.values()].flatMap((l) => l.frames.map((f) => f.what))];
  }

  /** What was lost on a lane and has to go first, if anything. */
  takeAgain(): T | undefined {
    return this.again.shift();
  }

  peekAgain(): T | undefined {
    return this.again[0];
  }

  /** Measures, and sets the pace. Called on every pump; does its work every ADJUST_MS. */
  adjust(now: number, ceiling: number, floor: number): void {
    this.pace = Math.min(ceiling, this.pace);
    const add = ((now - this.creditAt) * this.pace) / 1000;
    this.credit = Math.min(Math.max(MAX_FRAME_BYTES, (this.pace * CREDIT_MS) / 1000), this.credit + add);
    this.creditAt = now;

    // Frames on a lane that stalled go out again on the others, if any other still delivers.
    const stalled = [...this.lanes.values()].filter((l) => l.stalled(now, this.rttMs));
    if (stalled.length && stalled.length < this.lanes.size) {
      for (const l of stalled) {
        for (const f of l.frames) {
          if (f.copied) continue;
          f.copied = true;
          this.again.push(f.what);
        }
      }
    }

    if (now - this.adjustedAt < ADJUST_MS) return;
    this.adjustedAt = now;
    const log = this.deliveredLog;
    log.push({ at: now, bytes: this.delivered });
    while (log.length > 2 && now - log[1].at >= DELIVERED_SPAN_MS) log.shift();
    const recent = log.length > 1 ? ((this.delivered - log[0].bytes) * 1000) / (now - log[0].at) : 0;
    if (recent > 0) {
      this.best.add(now, recent);
      this.usual = Math.max(recent, this.usual * (1 - USUAL_DECAY));
    }

    const queue = this.queueMs(now);
    if (queue > QUEUE_CUT_MS && recent > 0) {
      if (now - this.cutAt >= CUT_EVERY_MS) {
        this.cutAt = now;
        if (++this.cuts > CUTS_IN_VAIN) {
          this.cuts = 0;
          this.basePings = new WindowedExtreme(PING_BASE_MS, 'min');
          this.basePings.add(now, this.pings.get(now) ?? this.lastPing!);
        } else {
          this.starting = false;
          // A queue while climbing back: the line is slower now than it was. Else a dead moment, if it fell that far.
          if (this.climbed) this.usual = recent;
          this.climbTo = recent < this.usual / 2 ? this.usual * CLIMB_TO : 0;
          this.climbed = false;
          this.pace = Math.min(ceiling, Math.max(floor, recent * CUT_GAIN));
        }
      }
    } else if (queue < QUEUE_HOLD_MS) {
      this.cuts = 0;
      const climbs = this.pace < this.climbTo;
      if (!climbs) this.climbTo = 0;
      if (this.paceBound) {
        this.pace = Math.min(ceiling, this.pace * (this.starting || climbs ? GROW_FIRST : GROW));
        this.climbed ||= climbs;
      }
    }
    this.paceBound = false;
  }

  /** The lane for a frame of `len` bytes now, or how long to wait (ms; null: until something is confirmed). */
  pick(len: number, now: number): SendLane<T> | number | null {
    if (this.credit <= 0) {
      this.paceBound = true;
      return Math.max(1, Math.ceil((-this.credit * 1000) / this.pace) + 1);
    }
    const way = this.onTheWay(now);
    if (way > 0 && way + len > this.totalCap(now)) return null;
    let best: SendLane<T> | null = null;
    let bestEta = Infinity;
    for (const l of this.lanes.values()) {
      if (!l.takes(len, now, this.rttMs)) continue;
      const eta = l.eta(len, now);
      if (eta < bestEta) {
        best = l;
        bestEta = eta;
      }
    }
    return best;
  }

  sent(lane: SendLane<T>, what: T, len: number, now: number): void {
    lane.push(what, len, now);
    this.credit -= len;
  }

  bufferedAmount(): number {
    let n = 0;
    for (const l of this.lanes.values()) n += l.channel.bufferedAmount;
    return n;
  }
}
