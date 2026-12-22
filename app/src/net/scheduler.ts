// Sender side of the bulk channel: a queue of outgoing windows, cut into frames and fed to the channel.
//
// - Order: windows go out in request order; urgent ones (seeks) jump ahead of everything not urgent,
//   even a window that is half sent (it resumes afterwards). A window whose bytes are not supplied yet
//   is skipped until they are, so a slow producer does not block the ones behind it.
// - Flow control, three limits on every frame:
//   1. bufferedAmount never goes above maxBufferedBytes (about 1 MiB).
//   2. Bytes in flight (sent, but not yet confirmed by the receiver's progress messages) stay under
//      max(minInFlightBytes, bandwidth x (minimum RTT + inFlightHeadroomMs)): a bound in time, about
//      inFlightHeadroomMs on top of the round trip whatever the rate. The browser moves data out of
//      bufferedAmount into its SCTP stack faster than the network carries it, so bufferedAmount alone
//      does not bound the queue a control message waits behind; the receiver's confirmations do.
//   3. Pacing at the current rate (token bucket). Credit builds up only while the pacer is what holds
//      the sender back; time spent blocked by limit 1 or 2, or with nothing to send, earns none, so when
//      such a limit lifts (the end of probe-rtt, a drained buffer) sending resumes at the pacing rate,
//      not in a burst.
//   Refills are event-driven (bufferedamountlow and every control message, progress included); a
//   timer is only used while pacing waits for credit, plus one every rampIntervalMs.
// - Measurements. None of them is derived from the queue it limits:
//   - Data RTT: from handing a frame to the channel to the progress message that confirms it.
//   - Minimum RTT: the lowest data RTT seen (the control channel's ping RTT stands in until there is
//     one). It only goes down, so a standing queue cannot raise it; when it was not seen again for
//     probeRttIntervalMs, in flight drops to minInFlightBytes for probeRttMs (any queue empties) and
//     what that shows becomes the minimum, higher or lower, as in BBR's ProbeRTT.
//   - Bandwidth: the highest delivery rate (confirmed bytes per second over about 400 ms) of the last
//     2 s. A sample taken while there was too little to send only counts if it is higher.
//   - Queue: this interval's latest data RTT minus the minimum RTT (or, when nothing was confirmed, the
//     age of the oldest unconfirmed frame minus the minimum RTT).
// - Modes, re-decided every rampIntervalMs:
//   - startup: gentle start at startRateBps, x rampFactor per interval while the pacer is the limit and
//     the queue stays under rampExcessMs. A queue over rampExcessMs, a full channel buffer or reaching
//     the ceiling ends it.
//   - steady: like startup but x slowRampFactor; a queue over rampExcessMs holds the rate just under the
//     measured bandwidth until it is gone.
//   - drain: after a queue over backoffExcessMs, the bandwidth is reset to what was just delivered and the
//     rate drops to drainGain x bandwidth until the queue is down to about drainTargetMs.
//   - probe-rtt: see above; afterwards the rate it had before the probe, through the pacer.
//   After idleResetMs with nothing to send, the next window starts gently again, and a stall (a queue
//   while less than minRateBps was delivered) restarts from startRateBps. An urgent window (a seek)
//   after at most idleMemoryMs of idle time starts instead at urgentResumeShare of the bandwidth
//   measured before (never below startRateBps), and ramps from there as usual.
// - A progress total above what was sent (a peer counting bytes it should not) is taken as "everything
//   sent arrived": the error is bounded and can never stop sending.
// - Lanes: once extra connections are up (lanes.ts), all frames go over them instead and this channel stays
//   free; everything above is then replaced by SendLanes (sendLane.ts). When the last lane is gone, this
//   channel carries the movie again.
// - Cancel removes queued frames at once. Up to maxBufferedBytes already handed to the channel can still
//   arrive; the receiver discards them (unknown request id).

import { every, errText, realClock, type ChannelLike, type Clock } from './channel.ts';
import { CHUNK_PAYLOAD_BYTES, chunkCountFor, encodeFrame, FRAME_HEADER_BYTES, MAX_FRAME_BYTES, MAX_WINDOW_BYTES, sha256Hex } from './protocol.ts';
import { RateMeter, WindowedExtreme } from './rate.ts';
import { SendLanes } from './sendLane.ts';

export interface SchedulerConfig {
  maxBufferedBytes: number;
  lowWaterBytes: number;
  /** Bytes per second at the start, after idle time and after a stall. */
  startRateBps: number;
  /** The pacing rate never goes below this (unless the ceiling is lower). */
  minRateBps: number;
  /** Rate multiplier per ramp interval in startup... */
  rampFactor: number;
  /** ...and in steady mode. */
  slowRampFactor: number;
  rampIntervalMs: number;
  /** Rate as a share of the bandwidth while draining a queue. */
  drainGain: number;
  /** Bytes in flight allowed at least (and in probe-rtt, at most). */
  minInFlightBytes: number;
  /** Bytes in flight: this much time at the measured bandwidth on top of the minimum RTT. It covers the receiver's confirmation interval (50 ms) and about 100 ms of queue. */
  inFlightHeadroomMs: number;
  /** Ramp only while the queue is at most this long. */
  rampExcessMs: number;
  /** Drain when it is longer than this. */
  backoffExcessMs: number;
  /** Draining ends when bytes in flight are down to the bandwidth x (minimum RTT + this). */
  drainTargetMs: number;
  /** Enter probe-rtt when the minimum RTT was not seen again for this long. */
  probeRttIntervalMs: number;
  /** Time held at minInFlightBytes in probe-rtt. */
  probeRttMs: number;
  idleResetMs: number;
  /** An urgent window after idle time up to this long starts from the bandwidth measured before it. */
  idleMemoryMs: number;
  /** ...at this share of that bandwidth. */
  urgentResumeShare: number;
  /** Ceiling in bytes per second, or null for none (lower it, for example, to leave room for voice later). */
  maxRateBps: number | null;
  /** Unused send credit is capped at this much time at the current rate. */
  maxCreditMs: number;
  /** Most requests queued at once; more are refused. */
  maxQueuedRequests: number;
}

export const DEFAULT_SCHEDULER: SchedulerConfig = {
  maxBufferedBytes: 1024 * 1024,
  lowWaterBytes: 512 * 1024,
  startRateBps: 1_000_000, // 8 Mbps
  minRateBps: 125_000, // 1 Mbps
  rampFactor: 2,
  slowRampFactor: 1.25,
  rampIntervalMs: 200,
  drainGain: 0.5,
  minInFlightBytes: 2 * MAX_FRAME_BYTES,
  inFlightHeadroomMs: 150,
  rampExcessMs: 40,
  backoffExcessMs: 120,
  drainTargetMs: 50,
  probeRttIntervalMs: 10_000,
  probeRttMs: 200,
  idleResetMs: 5000,
  idleMemoryMs: 60_000,
  urgentResumeShare: 0.5,
  // 120 Mbps: about 6x a 4K movie's average bitrate. Probing far above what is needed made Chrome's SCTP
  // stack stall for 0.5-3 s on a fast link (two tabs on one machine went quiet at ~256 Mbps); null removes it.
  maxRateBps: 15_000_000,
  maxCreditMs: 100,
  maxQueuedRequests: 256,
};

/** Before any RTT sample. */
const DEFAULT_RTT_MS = 100;
/** The minimum RTT used for the in-flight bound is capped at this. */
const MAX_BASE_RTT_MS = 1000;
const CONTROL_RTT_WINDOW_MS = 10_000;
const BANDWIDTH_WINDOW_MS = 2000;
const DELIVERY_SPAN_MS = 400;
const MAX_DRAIN_MS = 1000;
const MAX_PROBE_RTT_MS = 1000;
/** While a small queue stands, pace at this share of the bandwidth so it drains. */
const HOLD_GAIN = 0.9;
/** Ramp only when an interval sent at least this share of what the pacing rate allowed. */
const PACER_BOUND_SHARE = 0.75;
/** Ack clocking: at most this much credit from confirmations after a blocked pump (2 frames; with the one frame credit may go negative, a batch stays within 3). */
const ACK_CLOCK_BYTES = 2 * (FRAME_HEADER_BYTES + CHUNK_PAYLOAD_BYTES);
/** A credit timer this late means timers are throttled (a hidden tab fires them once a second). */
const LATE_TIMER_MS = 50;
const MAX_MARKS = 8192;

export type FlowMode = 'startup' | 'steady' | 'drain' | 'probe-rtt' | 'lanes';

export interface DoneInfo { id: number; index: number; bytes: number; sha256: string }

export interface SchedulerOptions {
  /** The receiver's session id, written into every frame. */
  session: number;
  clock?: Clock;
  config?: Partial<SchedulerConfig>;
  /** Called once per window after its last frame was handed to the channel and its hash is known. */
  onDone: (info: DoneInfo) => void;
  onError?: (where: string, message: string) => void;
}

interface Entry {
  id: number;
  index: number;
  urgent: boolean;
  bytes: Uint8Array<ArrayBuffer> | null;
  chunkCount: number;
  nextChunk: number;
  hash: Promise<string> | null;
  cancelled: boolean;
}

/** One frame of a window. */
interface Piece {
  entry: Entry;
  chunk: number;
}

export interface SchedulerStats {
  queueLength: number;
  queuedBytes: number;
  bufferedAmount: number;
  maxBufferedSeen: number;
  sendBps: number;
  /** Current pacing rate in bytes per second. */
  pacingBps: number;
  /** Sent but not yet confirmed by the receiver, and the current limit on it. */
  inFlightBytes: number;
  inFlightCapBytes: number;
  /** Measured bandwidth (delivery rate), bytes per second. */
  deliveryBps: number;
  /** Minimum RTT (data, else control), and the latest data RTT. */
  minRttMs: number | null;
  dataRttMs: number | null;
  /** Estimated queue in ms (data RTT above the minimum), at the last interval. */
  queueMs: number | null;
  mode: FlowMode;
  windowsSent: number;
  framesSent: number;
  /** Extra connections in use, and frames sent again because one stalled or was lost. */
  lanes: number;
  framesResent: number;
}

export type RequestResult = 'ok' | 'duplicate' | 'queue-full';
export type SupplyResult = 'ok' | 'unknown' | 'too-large' | 'already-supplied';

function checkNumber(name: string, v: number, min: number, minAllowed: boolean): void {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min || (!minAllowed && v === min)) {
    throw new RangeError(`${name} must be a finite number ${minAllowed ? 'of at least' : 'above'} ${min}`);
  }
}

function checkRate(name: string, v: number | null, allowNull: boolean): void {
  if (v === null && allowNull) return;
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) {
    throw new RangeError(`${name} must be a positive, finite number of bytes per second${allowNull ? ', or null' : ''}`);
  }
}

export class SendScheduler {
  private readonly cfg: SchedulerConfig;
  private readonly clock: Clock;
  private readonly channel: ChannelLike;
  private readonly session: number;
  private readonly onDone: (info: DoneInfo) => void;
  private readonly onError: (where: string, message: string) => void;
  private queue: Entry[] = [];
  private closed = false;
  private creditTimer: unknown = null;
  private readonly meter = new RateMeter(2000);
  private readonly onLow = () => this.pump();
  private readonly stopRamp: () => void;

  // pacing state
  private mode: FlowMode = 'startup';
  private modeSince: number;
  private afterProbe: FlowMode = 'startup';
  private rateBeforeProbe = 0;
  private probeLowAt: number | null = null;
  private rate: number;
  private credit = 0;
  private creditAt: number;
  /** Set when sending stopped for a reason other than credit: the time until the next pump earns none. */
  private creditFrozen = false;
  /** Bytes confirmed while frozen: they may be sent again at the next pump (ack clocking), up to ACK_CLOCK_BYTES. */
  private ackCredit = 0;
  /** The last credit timer fired over LATE_TIMER_MS late: progress messages have to clock sending. */
  private timersLate = false;
  private creditDueAt = 0;
  private progressAheadLogged = false;
  private lastWorkAt = -Infinity;
  // the current interval
  private intervalStart: number;
  private intervalSent = 0;
  /** The latest data RTT sample in this interval. */
  private intervalRtt: number | null = null;
  private bufferLimited = false;
  private creditLimited = false;
  private appLimited = false;
  // receiver confirmations
  private sentBytes = 0;
  private ackedBytes = 0;
  /** One per frame in flight: the byte count once it was sent, and when. */
  private readonly marks: { end: number; at: number }[] = [];
  private ackHistory: { at: number; acked: number; appLimited: boolean }[] = [];
  // estimates
  private readonly bandwidth = new WindowedExtreme(BANDWIDTH_WINDOW_MS, 'max');
  private lastBandwidth = 0;
  /** Lowest data RTT since it was last measured afresh (in probe-rtt), and when it was set. */
  private minDataRtt: number | null = null;
  private minDataRttAt: number;
  private probeMin: number | null = null;
  private readonly controlRttMin = new WindowedExtreme(CONTROL_RTT_WINDOW_MS, 'min');
  private dataRtt: number | null = null;
  private queueMs: number | null = null;
  private maxBufferedSeen = 0;
  private readonly lanes: SendLanes<Piece>;
  private windowsSent = 0;
  private framesSent = 0;

  constructor(channel: ChannelLike, opts: SchedulerOptions) {
    this.cfg = { ...DEFAULT_SCHEDULER, ...opts.config };
    if (this.cfg.lowWaterBytes >= this.cfg.maxBufferedBytes - (FRAME_HEADER_BYTES + CHUNK_PAYLOAD_BYTES)) {
      throw new Error('lowWaterBytes must be below maxBufferedBytes minus one frame');
    }
    checkRate('maxRateBps', this.cfg.maxRateBps, true);
    checkRate('startRateBps', this.cfg.startRateBps, false);
    checkRate('minRateBps', this.cfg.minRateBps, false);
    checkNumber('rampIntervalMs', this.cfg.rampIntervalMs, 0, false);
    checkNumber('maxCreditMs', this.cfg.maxCreditMs, 0, true);
    this.clock = opts.clock ?? realClock;
    this.channel = channel;
    this.session = opts.session;
    this.onDone = opts.onDone;
    this.onError = opts.onError ?? (() => {});
    const now = this.clock.now();
    this.rate = this.cappedStart();
    this.creditAt = now;
    this.intervalStart = now;
    this.modeSince = now;
    this.minDataRttAt = now;
    this.lanes = new SendLanes<Piece>(now);
    this.ackHistory = [{ at: now, acked: 0, appLimited: false }];
    channel.bufferedAmountLowThreshold = this.cfg.lowWaterBytes;
    channel.addEventListener('bufferedamountlow', this.onLow);
    this.stopRamp = every(this.clock, this.cfg.rampIntervalMs, () => this.pump());
  }

  private cappedStart(): number {
    return this.cfg.maxRateBps === null ? this.cfg.startRateBps : Math.min(this.cfg.startRateBps, this.cfg.maxRateBps);
  }

  private clampRate(bps: number): number {
    return Math.min(this.cfg.maxRateBps ?? Infinity, Math.max(this.cfg.minRateBps, bps));
  }

  /** Reserves a place in the queue for a requested window; its bytes come later with supply(). */
  request(id: number, index: number, urgent: boolean): RequestResult {
    if (this.closed) return 'queue-full';
    if (this.queue.some((e) => e.id === id)) return 'duplicate';
    if (this.queue.length >= this.cfg.maxQueuedRequests) return 'queue-full';
    const entry: Entry = { id, index, urgent, bytes: null, chunkCount: 0, nextChunk: 0, hash: null, cancelled: false };
    if (urgent) {
      // After the urgent ones already queued, before everything else.
      const at = this.queue.findIndex((e) => !e.urgent);
      if (at < 0) this.queue.push(entry);
      else this.queue.splice(at, 0, entry);
    } else this.queue.push(entry);
    return 'ok';
  }

  /** The bytes of a requested window. Hashing starts now; sending as soon as it is its turn. */
  supply(id: number, bytes: Uint8Array<ArrayBuffer>): SupplyResult {
    const entry = this.queue.find((e) => e.id === id);
    if (!entry) return 'unknown';
    if (entry.bytes) return 'already-supplied';
    if (bytes.byteLength > MAX_WINDOW_BYTES) return 'too-large';
    entry.bytes = bytes;
    entry.chunkCount = chunkCountFor(bytes.byteLength);
    entry.hash = sha256Hex(bytes);
    entry.hash.catch(() => {});
    this.pump();
    return 'ok';
  }

  has(id: number): boolean {
    return this.queue.some((e) => e.id === id);
  }

  /** Removes these requests and their unsent frames. Returns how many were queued. */
  cancel(ids: Iterable<number>): number {
    const drop = new Set(ids);
    const before = this.queue.length;
    // Also those handed out whole: a lane may still lose pieces of them.
    for (const e of [...this.queue, ...this.lanes.unconfirmed().map((p) => p.entry)]) if (drop.has(e.id)) e.cancelled = true;
    this.queue = this.queue.filter((e) => !drop.has(e.id));
    return before - this.queue.length;
  }

  cancelAll(): number {
    const n = this.queue.length;
    for (const e of [...this.queue, ...this.lanes.unconfirmed().map((p) => p.entry)]) e.cancelled = true;
    this.queue = [];
    return n;
  }

  /** A positive, finite number of bytes per second, or null for no ceiling. Anything else throws a RangeError. */
  setMaxRate(bytesPerSec: number | null): void {
    checkRate('max rate', bytesPerSec, true);
    this.cfg.maxRateBps = bytesPerSec;
    if (bytesPerSec !== null && this.rate > bytesPerSec) this.rate = bytesPerSec;
    this.pump();
  }

  /** The receiver's progress message: total bulk bytes it has received on this link. */
  onProgress(totalBytes: number): void {
    if (!Number.isFinite(totalBytes)) return;
    if (totalBytes > this.sentBytes) {
      // Impossible from a correct peer. Taken as "all of it arrived": at most what is in flight now is
      // wrongly confirmed, once, and sending never stops.
      if (!this.progressAheadLogged) this.onError('progress', `confirmed ${totalBytes} bytes, but only ${this.sentBytes} were sent`);
      this.progressAheadLogged = true;
      totalBytes = this.sentBytes;
    }
    if (totalBytes <= this.ackedBytes) return;
    // Ack clocking: what just arrived may be replaced at once, even if no timer fires (a hidden tab's
    // timers fire once a second; its messages do not wait).
    if (this.creditFrozen) this.ackCredit = Math.min(ACK_CLOCK_BYTES, this.ackCredit + totalBytes - this.ackedBytes);
    this.ackedBytes = totalBytes;
    const now = this.clock.now();
    let last: { end: number; at: number } | undefined;
    while (this.marks.length && this.marks[0].end <= totalBytes) last = this.marks.shift();
    if (last) this.addDataRtt(now, now - last.at);
    this.pump();
  }

  /** A control channel RTT sample (ping/pong). Used for the in-flight bound until data RTTs exist, and to see the lanes' queue. */
  noteControlRtt(ms: number): void {
    if (!Number.isFinite(ms) || ms < 0) return;
    this.controlRttMin.add(this.clock.now(), ms);
    this.lanes.ping(ms, this.clock.now());
  }

  /** An extra connection is up: from now on the movie goes over the lanes. */
  addLane(id: number, channel: ChannelLike): void {
    if (this.closed) return;
    this.lanes.add(id, channel, this.clock.now());
    this.pump();
  }

  /** It is gone: what was on its way there is sent again. */
  removeLane(id: number): void {
    this.lanes.remove(id);
    this.pump();
  }

  /** The receiver's progress message: total bytes received per lane ([lane, bytes]). */
  onLaneProgress(totals: readonly (readonly [number, number])[]): void {
    const now = this.clock.now();
    for (const [id, bytes] of totals) this.lanes.confirm(id, bytes, now);
    this.pump();
  }

  close(): void {
    if (this.closed) return;
    this.closed = true;
    this.queue = [];
    this.stopRamp();
    if (this.creditTimer !== null) this.clock.clearTimeout(this.creditTimer);
    this.creditTimer = null;
    this.channel.removeEventListener('bufferedamountlow', this.onLow);
  }

  stats(): SchedulerStats {
    const now = this.clock.now();
    let queuedBytes = 0;
    for (const e of this.queue) {
      if (e.bytes) queuedBytes += Math.max(0, e.bytes.byteLength - e.nextChunk * CHUNK_PAYLOAD_BYTES);
    }
    const minRtt = this.minRtt(now);
    const common = {
      queueLength: this.queue.length,
      queuedBytes,
      maxBufferedSeen: this.maxBufferedSeen,
      sendBps: this.meter.rate(now),
      windowsSent: this.windowsSent,
      framesSent: this.framesSent,
      lanes: this.lanes.size,
      framesResent: this.lanes.resent,
    };
    if (this.lanes.size > 0) {
      return {
        ...common,
        bufferedAmount: this.lanes.bufferedAmount(),
        pacingBps: this.lanes.paceBps,
        inFlightBytes: this.lanes.onTheWay(now),
        inFlightCapBytes: Math.round(this.lanes.totalCap(now)),
        deliveryBps: Math.round(this.lanes.deliveredBps(now)),
        minRttMs: Math.round(this.lanes.rttMs * 10) / 10,
        dataRttMs: null,
        queueMs: Math.round(this.lanes.queueMs(now)),
        mode: 'lanes',
      };
    }
    return {
      ...common,
      bufferedAmount: this.channel.bufferedAmount,
      pacingBps: this.rate,
      inFlightBytes: this.sentBytes - this.ackedBytes,
      inFlightCapBytes: Math.round(this.inFlightCap(now)),
      deliveryBps: Math.round(this.bandwidthNow(now)),
      minRttMs: minRtt === null ? null : Math.round(minRtt * 10) / 10,
      dataRttMs: this.dataRtt === null ? null : Math.round(this.dataRtt * 10) / 10,
      queueMs: this.queueMs === null ? null : Math.round(this.queueMs),
      mode: this.mode,
    };
  }

  /** The window whose next frame goes out: the first ready urgent one, else the first ready one. */
  private next(): Entry | null {
    let firstReady: Entry | null = null;
    for (const e of this.queue) {
      if (!e.bytes) continue;
      if (e.urgent) return e;
      firstReady ??= e;
    }
    return firstReady;
  }

  private refill(now: number): void {
    if (this.creditFrozen) {
      // Blocked by something else since the last pump: that time earns no credit, but bytes confirmed
      // meanwhile do (at most ACK_CLOCK_BYTES, so never a burst).
      this.creditFrozen = false;
      this.creditAt = Math.max(this.creditAt, now);
      if (this.ackCredit > 0) this.credit = Math.min(ACK_CLOCK_BYTES, this.credit + this.ackCredit);
      this.ackCredit = 0;
      return;
    }
    if (now > this.creditAt) {
      const cap = Math.max(FRAME_HEADER_BYTES + CHUNK_PAYLOAD_BYTES, (this.rate * this.cfg.maxCreditMs) / 1000);
      this.credit = Math.min(cap, this.credit + ((now - this.creditAt) * this.rate) / 1000);
    }
    this.creditAt = Math.max(this.creditAt, now);
  }

  private addDataRtt(now: number, ms: number): void {
    this.dataRtt = ms;
    this.intervalRtt = ms;
    // The minimum only goes down between probes, so a standing queue cannot raise it.
    if (this.minDataRtt === null || ms <= this.minDataRtt) {
      this.minDataRtt = ms;
      this.minDataRttAt = now;
    }
    if (this.mode === 'probe-rtt' && this.probeLowAt !== null) this.probeMin = Math.min(this.probeMin ?? Infinity, ms);
  }

  private minRtt(now: number): number | null {
    return this.minDataRtt ?? this.controlRttMin.get(now);
  }

  private bandwidthNow(now: number): number {
    const bw = this.bandwidth.get(now);
    if (bw !== null) this.lastBandwidth = bw;
    return this.lastBandwidth;
  }

  private addBandwidth(now: number, bps: number, appLimited: boolean): void {
    // Too little to send says nothing about the link, unless it still delivered more than we knew of.
    if (appLimited && bps <= this.bandwidthNow(now)) return;
    this.bandwidth.add(now, bps);
  }

  private resetBandwidth(now: number, bps: number): void {
    this.bandwidth.clear();
    this.bandwidth.add(now, bps);
    this.lastBandwidth = bps;
  }

  private inFlightCap(now: number): number {
    const cfg = this.cfg;
    if (this.mode === 'probe-rtt') return cfg.minInFlightBytes;
    const base = Math.min(MAX_BASE_RTT_MS, this.minRtt(now) ?? DEFAULT_RTT_MS);
    const measured = this.bandwidthNow(now);
    // In startup the measurement lags the rate by a few hundred ms: allow up to twice what was measured.
    const bw = this.mode !== 'startup' ? Math.max(measured, cfg.minRateBps) : measured > 0 ? Math.max(measured, Math.min(this.rate, 2 * measured)) : this.rate;
    return Math.max(cfg.minInFlightBytes, (bw * (base + cfg.inFlightHeadroomMs)) / 1000);
  }

  /** Sending stopped for a reason other than credit: keep at most one frame of credit, and earn none until the next pump. */
  private freezeCredit(): void {
    this.credit = Math.min(this.credit, FRAME_HEADER_BYTES + CHUNK_PAYLOAD_BYTES);
    this.creditFrozen = true;
  }

  private setMode(mode: FlowMode, now: number): void {
    if (mode === this.mode) return;
    this.mode = mode;
    this.modeSince = now;
  }

  /** Gentle start: at the beginning, after idle time and after a stall. */
  private restart(now: number, resumeBps = 0): void {
    this.setMode('startup', now);
    this.rate = resumeBps > 0 ? this.clampRate(Math.max(this.cappedStart(), resumeBps)) : this.cappedStart();
    this.credit = 1;
    this.creditAt = now;
    this.creditFrozen = false;
    this.ackCredit = 0;
    this.bandwidth.clear();
    this.lastBandwidth = 0;
    this.minDataRttAt = now;
    this.probeLowAt = null;
    this.probeMin = null;
    this.ackHistory = [{ at: now, acked: this.ackedBytes, appLimited: false }];
    this.startInterval(now);
  }

  private startInterval(now: number): void {
    this.intervalStart = now;
    this.intervalSent = 0;
    this.intervalRtt = null;
    this.bufferLimited = false;
    this.creditLimited = false;
    this.appLimited = false;
  }

  /** Once per ramp interval: measure, then pick the mode and the rate. */
  private adjust(now: number): void {
    if (now - this.intervalStart < this.cfg.rampIntervalMs) return;
    const cfg = this.cfg;
    const inFlight = this.sentBytes - this.ackedBytes;
    const active = this.intervalSent > 0 || inFlight > 0;
    const buffered = this.channel.bufferedAmount;

    // Delivery rate over the last ~400 ms.
    this.ackHistory.push({ at: now, acked: this.ackedBytes, appLimited: this.appLimited });
    while (this.ackHistory.length > 2 && now - this.ackHistory[1].at >= DELIVERY_SPAN_MS) this.ackHistory.shift();
    const from = this.ackHistory[0];
    let delivered: number | null = null;
    if (active && now > from.at) {
      delivered = ((this.ackedBytes - from.acked) * 1000) / (now - from.at);
      this.addBandwidth(now, delivered, this.ackHistory.slice(1).some((h) => h.appLimited));
    }

    // Queue: data RTT above its minimum.
    const base = this.minDataRtt;
    let queue = 0;
    if (base !== null) {
      if (this.intervalRtt !== null) queue = this.intervalRtt - base;
      else if (inFlight > 0 && this.marks.length) queue = now - this.marks[0].at - base;
      queue = Math.max(0, queue);
      this.queueMs = queue;
    }

    const bw = Math.max(this.bandwidthNow(now), cfg.minRateBps);
    const minRtt = Math.min(MAX_BASE_RTT_MS, this.minRtt(now) ?? DEFAULT_RTT_MS);
    const ceiling = cfg.maxRateBps ?? Infinity;
    const backoff = active && queue > cfg.backoffExcessMs;
    // The pacer was the limit: this interval sent close to what the rate allowed (not held back by the in-flight bound).
    const pacerBound = this.intervalSent >= (PACER_BOUND_SHARE * this.rate * (now - this.intervalStart)) / 1000;

    if (backoff && delivered !== null && delivered < cfg.minRateBps) {
      // A stall: nearly nothing got through. Start over gently once confirmations come back.
      this.restart(now);
      return;
    }
    if (this.mode !== 'probe-rtt' && active && base !== null && now - this.minDataRttAt > cfg.probeRttIntervalMs) {
      this.afterProbe = this.mode === 'startup' ? 'startup' : 'steady';
      this.rateBeforeProbe = this.rate;
      this.setMode('probe-rtt', now);
      this.probeLowAt = null;
      this.probeMin = null;
    }

    switch (this.mode) {
      case 'startup':
      case 'steady': {
        if (backoff) {
          // A queue: while it stood, the link was busy, so what was delivered is its capacity.
          if (delivered !== null) this.resetBandwidth(now, Math.max(cfg.minRateBps, delivered));
          this.setMode('drain', now);
          this.rate = this.clampRate(Math.max(this.bandwidthNow(now), cfg.minRateBps) * cfg.drainGain);
        } else if (active && (queue > cfg.rampExcessMs || this.bufferLimited)) {
          this.setMode('steady', now);
          this.rate = this.clampRate(bw * HOLD_GAIN);
        } else if (this.creditLimited && pacerBound && buffered <= cfg.lowWaterBytes) {
          this.rate = Math.min(ceiling, this.rate * (this.mode === 'startup' ? cfg.rampFactor : cfg.slowRampFactor));
        }
        // At the ceiling there is nothing left to find out: startup's looser in-flight bound ends.
        if (this.mode === 'startup' && this.rate >= ceiling) this.setMode('steady', now);
        break;
      }
      case 'drain':
        this.rate = this.clampRate(bw * cfg.drainGain);
        if (inFlight <= (bw * (minRtt + cfg.drainTargetMs)) / 1000 || now - this.modeSince >= MAX_DRAIN_MS) {
          this.setMode('steady', now);
          this.rate = this.clampRate(bw);
        }
        break;
      case 'probe-rtt':
        this.rate = this.clampRate(bw);
        if (this.probeLowAt === null && inFlight <= cfg.minInFlightBytes) this.probeLowAt = now;
        if ((this.probeLowAt !== null && now - this.probeLowAt >= cfg.probeRttMs) || now - this.modeSince >= MAX_PROBE_RTT_MS) {
          // What the drained path showed is the minimum now, even if it is higher than before (the route changed).
          if (this.probeMin !== null) this.minDataRtt = this.probeMin;
          this.minDataRttAt = now;
          this.probeMin = null;
          this.setMode(this.afterProbe, now);
          // Back to the rate from before the probe, through the pacer: no credit carried over, no burst.
          this.rate = this.clampRate(this.rateBeforeProbe);
          this.credit = Math.min(this.credit, 0);
        }
        break;
    }
    this.startInterval(now);
  }

  private frameOf({ entry, chunk }: Piece): ArrayBuffer {
    const bytes = entry.bytes!;
    const start = chunk * CHUNK_PAYLOAD_BYTES;
    return encodeFrame(
      { session: this.session, requestId: entry.id, windowIndex: entry.index, chunkIndex: chunk, chunkCount: entry.chunkCount, totalLength: bytes.byteLength },
      bytes.subarray(start, Math.max(start, Math.min(start + CHUNK_PAYLOAD_BYTES, bytes.byteLength))),
    );
  }

  /** The next piece to go out: what a lane lost first (unless something urgent is new), then the next window's. */
  private nextPiece(): (Piece & { again: boolean }) | null {
    let lost = this.lanes.peekAgain();
    while (lost?.entry.cancelled) {
      this.lanes.takeAgain();
      lost = this.lanes.peekAgain();
    }
    const entry = this.next();
    if (lost && (lost.entry.urgent || !entry?.urgent)) return { ...lost, again: true };
    return entry ? { entry, chunk: entry.nextChunk, again: false } : null;
  }

  private pumpLanes(now: number): void {
    this.lanes.adjust(now, this.cfg.maxRateBps ?? Infinity, this.cfg.minRateBps);
    for (let p = this.nextPiece(); p; p = this.nextPiece()) {
      const start = p.chunk * CHUNK_PAYLOAD_BYTES;
      const len = FRAME_HEADER_BYTES + Math.max(0, Math.min(CHUNK_PAYLOAD_BYTES, p.entry.bytes!.byteLength - start));
      const lane = this.lanes.pick(len, now);
      if (lane === null) return; // progress wakes us
      if (typeof lane === 'number') {
        this.armCreditTimer(lane);
        return;
      }
      try {
        lane.channel.send(this.frameOf(p));
      } catch (e) {
        this.onError('lane.send', errText(e));
        return;
      }
      this.lanes.sent(lane, { entry: p.entry, chunk: p.chunk }, len, now);
      this.framesSent++;
      this.meter.add(now, len);
      if (p.again) {
        this.lanes.takeAgain();
        this.lanes.resent++;
      }
      else if (++p.entry.nextChunk >= p.entry.chunkCount) this.finish(p.entry);
    }
  }

  pump(): void {
    if (this.closed) return;
    const ch = this.channel;
    if (ch.readyState !== 'open') return;
    const now = this.clock.now();
    if (this.lanes.size > 0) {
      this.pumpLanes(now);
      return;
    }
    this.resendHere();
    let entry = this.next();
    if (entry && now - this.lastWorkAt > this.cfg.idleResetMs) {
      // A seek after a pause should not wait for the gentle start: resume near the rate the link had.
      const recent = entry.urgent && now - this.lastWorkAt <= this.cfg.idleMemoryMs;
      this.restart(now, recent ? this.lastBandwidth * this.cfg.urgentResumeShare : 0);
    }
    this.adjust(now);
    this.refill(now);
    const cap = this.inFlightCap(now);
    while (entry) {
      this.lastWorkAt = now;
      const bytes = entry.bytes!;
      const chunk = entry.nextChunk;
      const start = chunk * CHUNK_PAYLOAD_BYTES;
      const payloadLen = Math.min(CHUNK_PAYLOAD_BYTES, bytes.byteLength - start);
      const frameLen = FRAME_HEADER_BYTES + Math.max(0, payloadLen);
      if (ch.bufferedAmount + frameLen > this.cfg.maxBufferedBytes) {
        this.bufferLimited = true;
        this.freezeCredit();
        return; // bufferedamountlow wakes us
      }
      const inFlight = this.sentBytes - this.ackedBytes;
      if (inFlight > 0 && inFlight + frameLen > cap) {
        this.freezeCredit();
        return; // progress wakes us
      }
      if (this.credit <= 0) {
        this.creditLimited = true;
        if (this.timersLate && inFlight === 0) {
          // Timers are throttled and nothing is in flight, so no progress would wake us either: one frame
          // goes now (older debt forgiven), and its confirmation clocks the next send.
          this.credit = 0;
        } else {
          // Credit may go one frame negative, so the average is exactly the rate.
          this.armCreditTimer((-this.credit * 1000) / this.rate + 1);
          return;
        }
      }
      try {
        ch.send(this.frameOf({ entry, chunk }));
      } catch (e) {
        this.onError('bulk.send', errText(e));
        return;
      }
      this.framesSent++;
      this.sentBytes += frameLen;
      this.marks.push({ end: this.sentBytes, at: now });
      if (this.marks.length > MAX_MARKS) this.marks.shift();
      this.intervalSent += frameLen;
      this.meter.add(now, frameLen);
      this.credit -= frameLen;
      this.maxBufferedSeen = Math.max(this.maxBufferedSeen, ch.bufferedAmount);
      entry.nextChunk++;
      if (entry.nextChunk >= entry.chunkCount) {
        this.finish(entry);
        entry = this.next();
      }
    }
    // Nothing (more) ready to send: this interval says little about the link's capacity.
    this.appLimited = true;
    this.freezeCredit();
  }

  /** The last lane is gone: windows with pieces lost there go out again from the first such piece, on this channel. */
  private resendHere(): void {
    for (let p = this.lanes.takeAgain(); p; p = this.lanes.takeAgain()) {
      if (p.entry.cancelled) continue;
      this.lanes.resent++;
      p.entry.nextChunk = Math.min(p.entry.nextChunk, p.chunk);
      if (!this.queue.includes(p.entry)) this.queue.unshift(p.entry);
    }
  }

  private finish(entry: Entry): void {
    this.queue = this.queue.filter((e) => e !== entry);
    this.windowsSent++;
    const bytes = entry.bytes!.byteLength;
    entry.hash!.then(
      (sha256) => {
        if (!this.closed) this.onDone({ id: entry.id, index: entry.index, bytes, sha256 });
      },
      (e: unknown) => this.onError('sha256', errText(e)),
    );
  }

  private armCreditTimer(ms: number): void {
    if (this.creditTimer !== null) return;
    const delay = Number.isFinite(ms) ? Math.max(1, Math.ceil(ms)) : this.cfg.rampIntervalMs;
    this.creditDueAt = this.clock.now() + delay;
    this.creditTimer = this.clock.setTimeout(() => {
      this.creditTimer = null;
      this.timersLate = this.clock.now() - this.creditDueAt > LATE_TIMER_MS;
      this.pump();
    }, delay);
  }
}
