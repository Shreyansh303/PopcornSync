// A small least-recently-used cache of produced windows, bounded by bytes.
import type { SinkWindow } from '../media/mseSink.ts';

export const DEFAULT_CACHE_BYTES = 256 * 1024 * 1024;

/** Bytes a window holds (its segments). */
export function windowBytes(w: SinkWindow): number {
  let n = w.videoSegment.length;
  for (const c of w.audioChunks) n += c.segment.length;
  return n;
}

export class WindowCache<T> {
  readonly limitBytes: number;
  /** Map order is the recency order: first = least recently used. */
  private readonly map = new Map<number, { value: T; bytes: number }>();
  private total = 0;
  evictions = 0;

  constructor(limitBytes = DEFAULT_CACHE_BYTES) {
    if (!(limitBytes >= 0)) throw new RangeError('The cache limit must be 0 or more bytes.');
    this.limitBytes = limitBytes;
  }

  get bytes(): number {
    return this.total;
  }

  get size(): number {
    return this.map.size;
  }

  has(key: number): boolean {
    return this.map.has(key);
  }

  keys(): number[] {
    return [...this.map.keys()];
  }

  /** The value, now the most recently used. */
  get(key: number): T | undefined {
    const e = this.map.get(key);
    if (!e) return undefined;
    this.map.delete(key);
    this.map.set(key, e);
    return e.value;
  }

  /** Stores a value (most recently used) and evicts the least recently used until under the limit. A value larger than the limit is not kept. */
  set(key: number, value: T, bytes: number): void {
    this.delete(key);
    if (bytes > this.limitBytes) return;
    this.map.set(key, { value, bytes });
    this.total += bytes;
    for (const [k, e] of this.map) {
      if (this.total <= this.limitBytes) break;
      this.map.delete(k);
      this.total -= e.bytes;
      this.evictions++;
    }
  }

  delete(key: number): void {
    const e = this.map.get(key);
    if (!e) return;
    this.map.delete(key);
    this.total -= e.bytes;
  }

  clear(): void {
    this.map.clear();
    this.total = 0;
  }
}
