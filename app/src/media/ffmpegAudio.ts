// Browser audio encoder: single-thread ffmpeg.wasm, each instance in its own worker, served from this
// site (no CDN) the first time and from memory after that. RecyclingEncoder replaces the worker every FFMPEG_RECYCLE_EVERY encodes and after
// any failure or hang.
import { FFmpeg } from '@ffmpeg/ffmpeg';
import soundURL from '../../converter/sound.js?url';
import soundWasmURL from '../../converter/sound.wasm?url';
import workerURL from '@ffmpeg/ffmpeg/worker?worker&url';
import { KeptFiles } from './keptFiles.ts';
import { type AudioJob, FFMPEG_ENCODE_TIMEOUT_MS, FFMPEG_LOAD_TIMEOUT_MS, FFMPEG_RECYCLE_EVERY, audioEncodeArgs } from './pipeline.ts';
import { type EncoderEngine, RecyclingEncoder } from './recyclingEncoder.ts';

const absolute = (u: string) => new URL(u, document.baseURI).href;
const kept = new KeptFiles();
const JS = 'text/javascript';

/** One build of ffmpeg (converter/README.md): where its two files are. */
export interface Core {
  js: string;
  wasm: string;
}
/** The small one: sound only. */
const SOUND: Core = { js: soundURL, wasm: soundWasmURL };

/** One ffmpeg.wasm worker. Thrown away after terminate(); never loaded twice. */
export class FfmpegWorker {
  protected readonly ff = new FFmpeg();
  protected readonly log: string[];
  private readonly core: Core;
  private over = false;

  constructor(core: Core, log: string[]) {
    this.core = core;
    this.log = log;
    this.ff.on('log', ({ message }) => {
      log.push(message);
      if (log.length > 40) log.shift();
    });
  }

  async load(): Promise<void> {
    const [core, wasm, worker] = await Promise.all([
      kept.get(absolute(this.core.js), JS),
      kept.get(absolute(this.core.wasm), 'application/wasm'),
      // The dev server's worker imports its parts from beside it, so there it stays where it is.
      import.meta.env.DEV ? absolute(workerURL) : kept.get(absolute(workerURL), JS),
    ]);
    if (this.over) throw new Error('stopped while loading');
    await this.ff.load({ coreURL: core, wasmURL: wasm, classWorkerURL: worker });
  }

  terminate(): void {
    this.over = true; // a load still fetching must not start a worker afterwards
    this.ff.terminate();
  }
}

class FfmpegEngine extends FfmpegWorker implements EncoderEngine {
  async encode(job: AudioJob): Promise<Uint8Array> {
    const ff = this.ff;
    const inPath = 'in.mka';
    await ff.writeFile(inPath, job.input.slice()); // writeFile transfers the buffer; keep the caller's for a retry
    const code = await ff.exec(audioEncodeArgs(inPath, job, 'out.aac'));
    await ff.deleteFile(inPath).catch(() => undefined);
    if (code !== 0) throw new Error(`ffmpeg exited with ${code}: ${this.log.slice(-3).join(' | ')}`);
    const out = await ff.readFile('out.aac');
    await ff.deleteFile('out.aac').catch(() => undefined);
    if (typeof out === 'string') throw new Error('ffmpeg returned text instead of bytes');
    return out;
  }
}

export function createFfmpegAudioEncoder(): RecyclingEncoder {
  const log: string[] = [];
  return new RecyclingEncoder(() => new FfmpegEngine(SOUND, log), {
    recycleEvery: FFMPEG_RECYCLE_EVERY,
    encodeTimeoutMs: FFMPEG_ENCODE_TIMEOUT_MS,
    loadTimeoutMs: FFMPEG_LOAD_TIMEOUT_MS,
  });
}
