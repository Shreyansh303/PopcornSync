// Node-only helpers for tests that read a real movie by byte range. The path comes only from the
// MOVIE_PATH environment variable (any MKV with HEVC video and E-AC-3 or AC-3 audio); without it
// those tests are skipped.
import * as fs from 'node:fs';
import type { ByteSource } from '../media/byteSource.ts';

export const MOVIE_PATH = process.env.MOVIE_PATH ?? '';

export const movieAvailable = MOVIE_PATH !== '' && fs.existsSync(MOVIE_PATH);

if (!movieAvailable) {
  console.warn(
    MOVIE_PATH
      ? '[tests] MOVIE_PATH does not point to an existing file; tests that read a real movie are skipped.'
      : '[tests] MOVIE_PATH is not set; tests that read a real movie are skipped. Set it to a local HEVC MKV to run them.',
  );
}

export class NodeByteSource implements ByteSource {
  readonly size: number;
  bytesRead = 0;
  private readonly fd: number;
  constructor(path: string) {
    this.fd = fs.openSync(path, 'r');
    this.size = fs.fstatSync(this.fd).size;
  }
  async read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const len = Math.max(0, Math.min(length, this.size - offset));
    const buf = new Uint8Array(len);
    const n = fs.readSync(this.fd, buf, 0, len, offset);
    this.bytesRead += n;
    return buf.subarray(0, n);
  }
  close(): void {
    fs.closeSync(this.fd);
  }
}
