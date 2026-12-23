/** Random access to a large file by byte range. Nothing here ever reads the whole file. */
export interface ByteSource {
  readonly size: number;
  /** Reads [offset, offset + length), clamped to the end of the file. */
  read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>>;
  /** The file itself, where there is one: what has to be converted is read by ffmpeg. */
  readonly blob?: Blob;
}

/** Browser implementation over a File/Blob, using Blob.slice so only the requested range is loaded. */
export class BlobByteSource implements ByteSource {
  readonly blob: Blob;
  constructor(blob: Blob) {
    this.blob = blob;
  }
  get size(): number {
    return this.blob.size;
  }
  async read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const end = Math.min(this.blob.size, offset + length);
    if (end <= offset) return new Uint8Array(0);
    return new Uint8Array(await this.blob.slice(offset, end).arrayBuffer());
  }
}

/**
 * Test hook: reads a file served over HTTP with Range requests (the dev/preview server's
 * /__movie route, see scripts/local-movie-plugin.mjs). Lets an automated browser that cannot
 * pick a 20 GB file through a file input still exercise the real pipeline.
 */
export class HttpByteSource implements ByteSource {
  readonly size: number;
  private readonly url: string;
  private constructor(url: string, size: number) {
    this.url = url;
    this.size = size;
  }
  static async open(url: string): Promise<HttpByteSource> {
    const r = await fetch(url, { method: 'HEAD' });
    if (!r.ok) throw new Error(`HEAD ${url} failed: ${r.status}`);
    return new HttpByteSource(url, Number(r.headers.get('content-length')));
  }
  async read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const end = Math.min(this.size, offset + length);
    if (end <= offset) return new Uint8Array(0);
    const r = await fetch(this.url, { headers: { Range: `bytes=${offset}-${end - 1}` } });
    if (r.status !== 206) throw new Error(`Range request failed: ${r.status}`);
    return new Uint8Array(await r.arrayBuffer());
  }
}
