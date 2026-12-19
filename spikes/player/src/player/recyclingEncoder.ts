// Runs audio encodes on a disposable engine (in the page: one ffmpeg.wasm worker). A fresh engine
// every N encodes, a watchdog on every load and encode, one retry on a fresh engine after a failure,
// then a clear error. DOM-free so the lifecycle can be unit-tested with fake engines.
import type { AudioEncoder } from './pipeline.ts';

export interface EncoderEngine {
  load(): Promise<void>;
  encode(input: Uint8Array<ArrayBuffer>, inputFormat: 'eac3' | 'ac3'): Promise<Uint8Array>;
  /** Stops the engine for good (pending calls reject). Must be safe to call twice. */
  terminate(): void;
}

export interface RecyclingOptions {
  /** Replace the engine with a fresh one after this many encodes. */
  recycleEvery: number;
  /** An encode that takes longer counts as hung: the engine is terminated and the encode retried once. */
  encodeTimeoutMs: number;
  loadTimeoutMs: number;
}

/** The encoder was stopped on purpose (player disposed). Not a failure; nothing to show. */
export class EncoderStoppedError extends Error {
  constructor() {
    super('The audio encoder was stopped.');
    this.name = 'EncoderStoppedError';
  }
}

/** An encode failed on two engines in a row. */
export class EncoderFailedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'EncoderFailedError';
  }
}

const describe = (e: unknown) => (e instanceof Error ? e.message : String(e));

function withTimeout<T>(p: Promise<T>, ms: number, what: string, onTimeout: () => void): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => {
      onTimeout();
      reject(new Error(`${what} did not finish within ${ms} ms`));
    }, ms);
    p.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e) => {
        clearTimeout(timer);
        reject(e);
      },
    );
  });
}

export class RecyclingEncoder implements AudioEncoder {
  /** Milliseconds per engine load (the first one includes fetching and compiling the wasm). */
  readonly loadTimes: number[] = [];
  encodes = 0;
  failures = 0;
  timeouts = 0;
  /** Planned replacements (every recycleEvery encodes), not counting restarts after failures. */
  recycles = 0;
  enginesStarted = 0;
  private readonly create: () => EncoderEngine;
  private readonly opts: RecyclingOptions;
  private engine: EncoderEngine | null = null;
  private starting: { engine: EncoderEngine; done: Promise<EncoderEngine> } | null = null;
  private uses = 0;
  private stopped = false;

  constructor(create: () => EncoderEngine, opts: RecyclingOptions) {
    this.create = create;
    this.opts = opts;
  }

  /** Starts the first engine early (the page calls this while it reads the file header). */
  async load(): Promise<void> {
    await this.ready();
  }

  async encode(input: Uint8Array<ArrayBuffer>, inputFormat: 'eac3' | 'ac3'): Promise<Uint8Array> {
    let firstError: unknown;
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.attempt(input, inputFormat);
      } catch (e) {
        if (this.stopped) throw new EncoderStoppedError();
        this.failures++;
        this.discard(); // never reuse an engine after a failure or a timeout
        if (attempt >= 2) {
          throw new EncoderFailedError(`The audio encoder (ffmpeg.wasm) failed twice in a row: ${describe(firstError)}; then: ${describe(e)}`);
        }
        firstError = e;
        console.warn('Audio encode failed; retrying once on a fresh ffmpeg.wasm worker.', e);
      }
    }
  }

  /** Stops for good: terminates the current engine and any engine still loading. */
  terminate(): void {
    this.stopped = true;
    this.discard();
    this.starting?.engine.terminate();
  }

  private async attempt(input: Uint8Array<ArrayBuffer>, inputFormat: 'eac3' | 'ac3'): Promise<Uint8Array> {
    const engine = await this.ready();
    this.uses++;
    this.encodes++;
    return await withTimeout(engine.encode(input, inputFormat), this.opts.encodeTimeoutMs, 'An audio encode', () => {
      this.timeouts++;
    });
  }

  private ready(): Promise<EncoderEngine> {
    if (this.stopped) return Promise.reject(new EncoderStoppedError());
    if (this.engine && this.uses < this.opts.recycleEvery) return Promise.resolve(this.engine);
    if (this.starting) return this.starting.done;
    if (this.engine) {
      // Recycle with a new engine (a new worker and wasm instance), never a second load in the old one.
      this.recycles++;
      this.discard();
    }
    const engine = this.create();
    this.enginesStarted++;
    const t0 = performance.now();
    const done = withTimeout(engine.load(), this.opts.loadTimeoutMs, 'Loading the audio encoder', () => undefined).then(
      () => {
        this.starting = null;
        if (this.stopped) {
          engine.terminate();
          throw new EncoderStoppedError();
        }
        this.engine = engine;
        this.uses = 0;
        this.loadTimes.push(performance.now() - t0);
        return engine;
      },
      (e: unknown) => {
        this.starting = null;
        engine.terminate();
        throw this.stopped ? new EncoderStoppedError() : e;
      },
    );
    this.starting = { engine, done };
    return done;
  }

  private discard(): void {
    this.engine?.terminate();
    this.engine = null;
  }
}
