// Browser audio encoder: single-thread ffmpeg.wasm, each instance in its own worker, served from this
// site (no CDN) the first time and from memory after that. RecyclingEncoder replaces the worker every FFMPEG_RECYCLE_EVERY encodes and after
// any failure or hang.
import { FFmpeg } from '@ffmpeg/ffmpeg';
import coreURL from '@ffmpeg/core?url';
import wasmURL from '@ffmpeg/core/wasm?url';
import workerURL from '@ffmpeg/ffmpeg/worker?worker&url';
import { KeptFiles } from './keptFiles.ts';
import { FFMPEG_ENCODE_TIMEOUT_MS, FFMPEG_LOAD_TIMEOUT_MS, FFMPEG_RECYCLE_EVERY, audioEncodeArgs } from './pipeline.ts';
import { type EncoderEngine, RecyclingEncoder } from './recyclingEncoder.ts';

const absolute = (u: string) => new URL(u, document.baseURI).href;
const kept = new KeptFiles();
const JS = 'text/javascript';

/** One ffmpeg.wasm worker. Thrown away after terminate(); never loaded twice. */
class FfmpegEngine implements EncoderEngine {
  private readonly ff = new FFmpeg();
  private readonly log: string[];
  private over = false;

  constructor(log: string[]) {
    this.log = log;
    this.ff.on('log', ({ message }) => {
      log.push(message);
      if (log.length > 40) log.shift();
    });
  }

  async load(): Promise<void> {
    const [core, wasm, worker] = await Promise.all([
      kept.get(absolute(coreURL), JS),
      kept.get(absolute(wasmURL), 'application/wasm'),
      // The dev server's worker imports its parts from beside it, so there it stays where it is.
      import.meta.env.DEV ? absolute(workerURL) : kept.get(absolute(workerURL), JS),
    ]);
    if (this.over) throw new Error('stopped while loading');
    await this.ff.load({ coreURL: core, wasmURL: wasm, classWorkerURL: worker });
  }

  async encode(input: Uint8Array<ArrayBuffer>, fmt: 'eac3' | 'ac3'): Promise<Uint8Array> {
    const ff = this.ff;
    const inPath = `in.${fmt}`;
    await ff.writeFile(inPath, input.slice()); // writeFile transfers the buffer; keep the caller's for a retry
    const code = await ff.exec(audioEncodeArgs(inPath, fmt, 'out.aac'));
    await ff.deleteFile(inPath).catch(() => undefined);
    if (code !== 0) throw new Error(`ffmpeg exited with ${code}: ${this.log.slice(-3).join(' | ')}`);
    const out = await ff.readFile('out.aac');
    await ff.deleteFile('out.aac').catch(() => undefined);
    if (typeof out === 'string') throw new Error('ffmpeg returned text instead of bytes');
    return out;
  }

  terminate(): void {
    this.over = true; // a load still fetching must not start a worker afterwards
    this.ff.terminate();
  }
}

export function createFfmpegAudioEncoder(): RecyclingEncoder {
  const log: string[] = [];
  return new RecyclingEncoder(() => new FfmpegEngine(log), {
    recycleEvery: FFMPEG_RECYCLE_EVERY,
    encodeTimeoutMs: FFMPEG_ENCODE_TIMEOUT_MS,
    loadTimeoutMs: FFMPEG_LOAD_TIMEOUT_MS,
  });
}
