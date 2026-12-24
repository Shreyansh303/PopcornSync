// The page's converter for convert.ts: a few ffmpeg.wasm workers with the movie's file mounted, so that
// each reads from the disk only what it needs.
import filmURL from '../../converter/film.js?url';
import filmWasmURL from '../../converter/film.wasm?url';
import type { ConvertJob, Converter } from './convert.ts';
import { type Core, FfmpegWorker } from './ffmpegAudio.ts';
import { type EncoderEngine, RecyclingEncoder } from './recyclingEncoder.ts';

/** The big one: fetched only once a film has to be converted. */
const FILM: Core = { js: filmURL, wasm: filmWasmURL };
const DIR = '/movie';
const NAME = 'film';
const RECYCLE_EVERY = 60;
const TIMEOUT_MS = 60_000;

class ConvertEngine extends FfmpegWorker implements EncoderEngine<ConvertJob> {
  private readonly blob: Blob;
  constructor(blob: Blob) {
    super(FILM, []);
    this.blob = blob;
  }

  override async load(): Promise<void> {
    await super.load();
    await this.ff.createDir(DIR);
    await this.ff.mount('WORKERFS' as never, { blobs: [{ name: NAME, data: this.blob }] }, DIR);
  }

  async encode({ args, out }: ConvertJob): Promise<Uint8Array> {
    this.log.length = 0;
    const code = await this.ff.exec(args);
    if (!out) return new TextEncoder().encode(this.log.join('\n')); // asked only what the file is: ffmpeg calls that a failure
    if (code !== 0) throw new Error(`ffmpeg exited with ${code}: ${this.log.slice(-3).join(' | ')}`);
    const made = await this.ff.readFile(out);
    await this.ff.deleteFile(out).catch(() => undefined);
    return made as Uint8Array;
  }
}

/** Half of the processor at most: the film also has to play, and be sent. */
const workersHere = () => Math.max(1, Math.min(4, Math.floor((navigator.hardwareConcurrency || 4) / 3)));

export function createConverter(blob: Blob): Converter {
  const workers = workersHere();
  const pool = Array.from({ length: workers }, () => new RecyclingEncoder<ConvertJob>(() => new ConvertEngine(blob), { recycleEvery: RECYCLE_EVERY, encodeTimeoutMs: TIMEOUT_MS, loadTimeoutMs: TIMEOUT_MS }));
  const free = [...pool];
  const waiting: ((w: RecyclingEncoder<ConvertJob>) => void)[] = [];
  return {
    path: `${DIR}/${NAME}`,
    workers,
    async run(job) {
      const w = free.shift() ?? (await new Promise<RecyclingEncoder<ConvertJob>>((r) => waiting.push(r)));
      try {
        return await w.encode(job);
      } finally {
        const next = waiting.shift();
        if (next) next(w);
        else free.unshift(w); // the one that is warm first
      }
    },
    dispose: () => pool.forEach((w) => w.terminate()),
  };
}
