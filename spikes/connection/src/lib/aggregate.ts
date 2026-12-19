// Per-second byte counting by event time, so late or throttled timers do not move bytes between
// seconds. Bytes are counted into the second they were sent or received in; a second is emitted as
// soon as any later call notices its end has passed (seconds with no traffic are emitted with zero).

export interface Bucket {
  /** performance.now() at the start of the bucket. */
  start: number;
  /** Normally 1000; shorter for the partial bucket closed by rebase(). */
  durMs: number;
  sentBytes: number;
  recvBytes: number;
}

export class SecondAggregator {
  private epoch: number;
  private index = 0;
  private sent = 0;
  private recv = 0;
  private readonly emit: (bucket: Bucket) => void;
  private readonly bucketMs: number;

  constructor(now: number, emit: (bucket: Bucket) => void, bucketMs = 1000) {
    this.epoch = now;
    this.emit = emit;
    this.bucketMs = bucketMs;
  }

  private get bucketStart(): number {
    return this.epoch + this.index * this.bucketMs;
  }

  /** Emits every bucket whose end is at or before `now`. */
  roll(now: number): void {
    while (now >= this.bucketStart + this.bucketMs) {
      this.emit({ start: this.bucketStart, durMs: this.bucketMs, sentBytes: this.sent, recvBytes: this.recv });
      this.sent = 0;
      this.recv = 0;
      this.index++;
    }
  }

  addSent(now: number, bytes: number): void {
    this.roll(now);
    this.sent += bytes;
  }

  addRecv(now: number, bytes: number): void {
    this.roll(now);
    this.recv += bytes;
  }

  /** Closes the current bucket early (if it has any length) and starts a fresh series at `now`. */
  rebase(now: number): void {
    this.roll(now);
    const start = this.bucketStart;
    if (now > start || this.sent > 0 || this.recv > 0) {
      this.emit({ start, durMs: now - start, sentBytes: this.sent, recvBytes: this.recv });
    }
    this.epoch = now;
    this.index = 0;
    this.sent = 0;
    this.recv = 0;
  }
}

export const toMbps = (bytes: number, ms: number): number => (ms > 0 ? (bytes * 8) / ms / 1000 : 0);
