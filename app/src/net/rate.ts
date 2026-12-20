// Byte rate over a sliding window, in 100 ms buckets, and windowed min/max filters.

const BUCKET_MS = 100;

export class RateMeter {
  private readonly buckets: number[];
  private headIndex = 0;
  private headStart = 0;
  private started = false;
  total = 0;

  private readonly windowMs: number;

  constructor(windowMs = 2000) {
    this.windowMs = windowMs;
    this.buckets = new Array(Math.max(1, Math.round(windowMs / BUCKET_MS))).fill(0);
  }

  private roll(now: number): void {
    if (!this.started) {
      this.started = true;
      this.headStart = now;
      return;
    }
    let steps = Math.floor((now - this.headStart) / BUCKET_MS);
    if (steps <= 0) return;
    if (steps > this.buckets.length) steps = this.buckets.length;
    for (let i = 0; i < steps; i++) {
      this.headIndex = (this.headIndex + 1) % this.buckets.length;
      this.buckets[this.headIndex] = 0;
    }
    this.headStart = now - ((now - this.headStart) % BUCKET_MS);
  }

  add(now: number, bytes: number): void {
    this.roll(now);
    this.buckets[this.headIndex] += bytes;
    this.total += bytes;
  }

  /** Bytes per second over the window. */
  rate(now: number): number {
    this.roll(now);
    let sum = 0;
    for (const b of this.buckets) sum += b;
    return (sum * 1000) / this.windowMs;
  }
}

/** Lowest (or highest) value seen in the last windowMs: a monotonic queue, O(1) per sample on average. */
export class WindowedExtreme {
  private readonly q: { at: number; v: number }[] = [];
  private readonly windowMs: number;
  private readonly keepLow: boolean;

  constructor(windowMs: number, kind: 'min' | 'max') {
    this.windowMs = windowMs;
    this.keepLow = kind === 'min';
  }

  add(at: number, v: number): void {
    const q = this.q;
    while (q.length && (this.keepLow ? q[q.length - 1].v >= v : q[q.length - 1].v <= v)) q.pop();
    q.push({ at, v });
  }

  /** The extreme over the window, or null when no sample is that recent. */
  get(now: number): number | null {
    const q = this.q;
    while (q.length && now - q[0].at > this.windowMs) q.shift();
    return q.length ? q[0].v : null;
  }

  clear(): void {
    this.q.length = 0;
  }
}

export const toMbps = (bytesPerSec: number): number => Math.round((bytesPerSec * 8) / 1e4) / 100;
