// A synthetic-MKV ByteSource for streaming tests: reads can be held (to line requests up behind a
// running production) or made to fail for reads starting in a byte range.
import type { ByteSource } from '../media/byteSource.ts';
import { MemorySource, buildSyntheticMkv } from './synthMkv.ts';

export class HeldSource implements ByteSource {
  readonly inner: MemorySource;
  private gate: Promise<void> | null = null;
  private open: (() => void) | null = null;
  /** Reads starting in [from, to) throw. */
  failRange: [number, number] | null = null;
  constructor(windows: number) {
    this.inner = new MemorySource(buildSyntheticMkv(windows));
  }
  get size() {
    return this.inner.size;
  }
  hold() {
    this.gate ??= new Promise((r) => (this.open = r));
  }
  release() {
    this.gate = null;
    this.open?.();
  }
  async read(offset: number, length: number) {
    if (this.gate) await this.gate;
    if (this.failRange && offset >= this.failRange[0] && offset < this.failRange[1]) throw new Error('disk gone');
    return this.inner.read(offset, length);
  }
}
