// Pacing and flow control for the bulk channel, as pure decisions so they can be unit tested.
//
// Credit is a token bucket at target x headroom; bufferedAmount is capped at highWaterBytes.
// The caller runs pump() on events: bufferedamountlow on the bulk channel, and every control message
// from the receiver, which acks each bulk message and sends a tick every 25 ms during a paced test.
// Those are network events, which Chrome does not throttle in hidden tabs. The only timer is one
// setTimeout of waitMs when the pacer is waiting on credit. In a hidden tab that timer fires about
// once a second; credit keeps accruing (capped by maxCreditMs), so the average still holds, but if the
// receiver tab is hidden as well (ticks throttled too) and the round trip is short, data arrives in
// once-a-second batches. Max mode needs no clock: it refills on bufferedamountlow only.

export interface PacerConfig {
  /** Target payload rate in Mbps (10^6 bit/s). null means Max: flow control only. */
  targetMbps: number | null;
  /** Multiplier on the target so that a healthy link measures at or above it (message granularity, ramp-up). */
  headroom: number;
  messageBytes: number;
  /** bufferedAmount never goes above this after a pump. */
  highWaterBytes: number;
  /** bufferedAmountLowThreshold. Must be below highWaterBytes - messageBytes so a full buffer always fires the event. */
  lowWaterBytes: number;
  /** Unused send credit is capped at this much time at the paced rate, which limits the catch-up burst after a stall. */
  maxCreditMs: number;
  /** Shortest credit wait, so the timer batches a few messages instead of waking once per message. */
  minWaitMs: number;
}

export const DEFAULT_PACER: Omit<PacerConfig, 'targetMbps'> = {
  headroom: 1.08,
  messageBytes: 64 * 1024,
  highWaterBytes: 4 * 1024 * 1024,
  lowWaterBytes: 1024 * 1024,
  maxCreditMs: 2000,
  minWaitMs: 20,
};

export interface Decision {
  /** Messages to send now. */
  count: number;
  /** What stops a bigger batch: the buffer cap (wait for bufferedamountlow) or send credit (wait waitMs). */
  blockedBy: 'buffer' | 'credit';
  /** Only for blockedBy 'credit': milliseconds until enough credit for the next batch. */
  waitMs: number | null;
}

export function pacedBytesPerMs(cfg: PacerConfig): number | null {
  return cfg.targetMbps === null ? null : (cfg.targetMbps * 1e6 * cfg.headroom) / 8 / 1000;
}

export function validatePacerConfig(cfg: PacerConfig): void {
  if (cfg.messageBytes <= 0) throw new Error('messageBytes must be positive');
  if (cfg.lowWaterBytes >= cfg.highWaterBytes - cfg.messageBytes) {
    throw new Error('lowWaterBytes must be below highWaterBytes - messageBytes');
  }
  if (cfg.targetMbps !== null && !(cfg.targetMbps > 0)) throw new Error('targetMbps must be positive or null');
}

export class Pacer {
  private readonly rate: number | null;
  private credit: number;
  private last: number;
  readonly cfg: PacerConfig;

  constructor(cfg: PacerConfig, now: number) {
    validatePacerConfig(cfg);
    this.cfg = cfg;
    this.rate = pacedBytesPerMs(cfg);
    // Start with one message of credit so the first pump sends immediately.
    this.credit = cfg.messageBytes;
    this.last = now;
  }

  private get maxCredit(): number {
    return this.rate === null ? Infinity : Math.max(this.cfg.messageBytes, this.rate * this.cfg.maxCreditMs);
  }

  /** Decides how many messages to send now, given the channel's current bufferedAmount. */
  decide(now: number, bufferedAmount: number): Decision {
    const { messageBytes, highWaterBytes, minWaitMs } = this.cfg;
    if (this.rate !== null && now > this.last) {
      this.credit = Math.min(this.maxCredit, this.credit + (now - this.last) * this.rate);
    }
    this.last = Math.max(this.last, now);
    const room = Math.max(0, Math.floor((highWaterBytes - bufferedAmount) / messageBytes));
    if (this.rate === null) return { count: room, blockedBy: 'buffer', waitMs: null };
    const byCredit = Math.floor(this.credit / messageBytes);
    if (room < byCredit) return { count: room, blockedBy: 'buffer', waitMs: null };
    const left = this.credit - byCredit * messageBytes;
    const waitMs = Math.max(minWaitMs, Math.ceil((messageBytes - left) / this.rate));
    return { count: byCredit, blockedBy: 'credit', waitMs };
  }

  /** Records that `count` messages were actually sent (may be fewer than decided if send() threw). */
  commit(count: number): void {
    if (this.rate !== null) this.credit = Math.max(0, this.credit - count * this.cfg.messageBytes);
  }
}
