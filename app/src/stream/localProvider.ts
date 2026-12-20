// The host's WindowProvider: windows produced from the MKV on this machine, through one production
// queue and one cache that the host's own player and HostStreamer (the viewer) share.
//
// - Production is one window at a time (the remux and the audio encode are the cost). Requests are
//   taken in order; urgent ones go before every request that is not urgent and has not started.
//   Two requests for the same window share one production. A request whose every asker aborted
//   before its production started is dropped; production that has started finishes and is cached.
// - A window's bytes depend only on the file and its index (see windowSource.ts), so one WindowSource
//   serves every consumer in any order, and a cached window is valid for anyone: the host's player
//   and the viewer can be at different places and still get gapless audio. A production that does not
//   follow the previous one reads the previous window again for its audio priming.
// - The cache holds produced windows, least recently used evicted first, bounded by bytes (256 MiB).
import type { ByteSource } from '../media/byteSource.ts';
import { type AudioEncoder, type MoviePlan, type WindowResult, openMovie } from '../media/pipeline.ts';
import { encodeStreamHeader } from '../media/streamHeader.ts';
import { WindowRangeError, WindowSource } from '../media/windowSource.ts';
import { DEFAULT_CACHE_BYTES, WindowCache, windowBytes } from './cache.ts';
import { type GetOptions, type StreamInfo, type WindowProvider, StreamError, abortError } from './provider.ts';
import { makeStreamId } from './wire.ts';

export interface LocalProviderOptions {
  /** Cache bound in bytes (default 256 MiB). */
  cacheBytes?: number;
  /** Tests: the random half of the stream id. */
  nonce?: Uint8Array;
}

export interface ProviderStats {
  /** Windows produced (window 0 for the header included). */
  produced: number;
  /** get() answered straight from the cache. */
  cacheHits: number;
  /** get() that joined a production already queued or running. */
  joined: number;
  /** Requests dropped before their production started. */
  cancelled: number;
  failures: number;
  /** Productions waiting (the running one not counted). */
  queueLength: number;
  /** Window being produced now, or null. */
  producing: number | null;
  cacheEntries: number;
  cacheBytes: number;
  cacheLimitBytes: number;
  cacheEvictions: number;
  /** Productions that read the previous window again for audio priming (jumps). */
  prerollReads: number;
  /** Movie seconds produced per second of production time (null before the first). */
  realtime: number | null;
}

/** A read of the movie file failed (the file is gone, changed, or the HTTP source failed). */
class SourceReadError extends Error {
  override name = 'SourceReadError';
}

function readTagged(src: ByteSource): ByteSource {
  return {
    get size() {
      return src.size;
    },
    read: (offset, length) =>
      src.read(offset, length).catch((e: unknown) => {
        throw new SourceReadError(`Could not read the movie file: ${(e as Error)?.message ?? String(e)}`, { cause: e });
      }),
  };
}

function classify(e: unknown): StreamError {
  if (e instanceof StreamError) return e;
  const msg = (e as Error)?.message ?? String(e);
  if (e instanceof WindowRangeError) return new StreamError('bad-index', msg, { cause: e });
  if (e instanceof SourceReadError) return new StreamError('unreadable', msg, { cause: e });
  return new StreamError('production-failed', msg, { cause: e });
}

interface Waiter {
  resolve: (r: WindowResult) => void;
  reject: (e: unknown) => void;
  cleanup: () => void;
}

interface Job {
  index: number;
  urgent: boolean;
  waiters: Set<Waiter>;
}

export class LocalProvider implements WindowProvider {
  readonly plan: MoviePlan;
  private readonly ws: WindowSource;
  private readonly nonce: Uint8Array | undefined;
  private readonly cache: WindowCache<WindowResult>;
  private readonly queue: Job[] = [];
  private running: Job | null = null;
  private info: Promise<StreamInfo> | null = null;
  private closed = false;
  private n = { produced: 0, cacheHits: 0, joined: 0, cancelled: 0, failures: 0, mediaSec: 0, produceMs: 0 };

  constructor(src: ByteSource, plan: MoviePlan, encoder: AudioEncoder, opts: LocalProviderOptions = {}) {
    this.plan = plan;
    this.ws = new WindowSource(readTagged(src), plan, encoder);
    this.cache = new WindowCache(opts.cacheBytes ?? DEFAULT_CACHE_BYTES);
    this.nonce = opts.nonce;
  }

  /** Reads the MKV's header, tracks and cues. */
  static async open(src: ByteSource, encoder: AudioEncoder, opts?: LocalProviderOptions): Promise<LocalProvider> {
    return new LocalProvider(src, await openMovie(src), encoder, opts);
  }

  /** The WindowSource behind the provider, for diagnostics. */
  get primary(): WindowSource {
    return this.ws;
  }

  get windowCount(): number {
    return this.plan.windows.length;
  }

  /** Produces window 0 (the init segments need it), caches it and makes the stream id. Tried again after a failure. */
  header(): Promise<StreamInfo> {
    if (this.closed) return Promise.reject(new StreamError('closed', 'The movie was closed.'));
    this.info ??= this.makeHeader().catch((e: unknown) => {
      this.info = null;
      throw classify(e);
    });
    return this.info;
  }

  private async makeHeader(): Promise<StreamInfo> {
    const t0 = performance.now();
    const header = await this.ws.header();
    const w0 = await this.ws.produce(0); // the window header() produced, handed back
    this.recordProduced(w0, performance.now() - t0);
    const encoded = encodeStreamHeader(header);
    return { header, encoded, streamId: await makeStreamId(encoded, this.nonce) };
  }

  /** Window `index`. Rejects with a StreamError (bad-index, unreadable, production-failed, closed) or an AbortError. */
  async get(index: number, opts: GetOptions = {}): Promise<WindowResult> {
    if (this.closed) throw new StreamError('closed', 'The movie was closed.');
    if (!Number.isInteger(index) || index < 0 || index >= this.windowCount) throw new StreamError('bad-index', `Window ${index} is out of range (0 to ${this.windowCount - 1}).`);
    if (opts.signal?.aborted) throw abortError();
    await this.header();
    return this.enqueue(index, opts);
  }

  private enqueue(index: number, { urgent = false, signal }: GetOptions): Promise<WindowResult> {
    if (signal?.aborted) return Promise.reject(abortError());
    if (this.closed) return Promise.reject(new StreamError('closed', 'The movie was closed.'));
    const hit = this.cache.get(index);
    if (hit) {
      this.n.cacheHits++;
      return Promise.resolve(hit);
    }
    return new Promise<WindowResult>((resolve, reject) => {
      let job = this.running?.index === index ? this.running : this.queue.find((j) => j.index === index);
      if (job) {
        this.n.joined++;
        if (urgent && !job.urgent && job !== this.running) {
          this.queue.splice(this.queue.indexOf(job), 1);
          job.urgent = true;
          this.insert(job);
        }
      } else {
        job = { index, urgent, waiters: new Set() };
        this.insert(job);
      }
      const theJob = job;
      const onAbort = () => {
        if (!theJob.waiters.delete(waiter)) return;
        reject(abortError());
        if (theJob.waiters.size === 0 && theJob !== this.running) {
          const at = this.queue.indexOf(theJob);
          if (at >= 0) {
            this.queue.splice(at, 1);
            this.n.cancelled++;
          }
        }
      };
      const waiter: Waiter = { resolve, reject, cleanup: () => signal?.removeEventListener('abort', onAbort) };
      signal?.addEventListener('abort', onAbort, { once: true });
      theJob.waiters.add(waiter);
      this.pump();
    });
  }

  private insert(job: Job): void {
    if (!job.urgent) {
      this.queue.push(job);
      return;
    }
    const at = this.queue.findIndex((j) => !j.urgent);
    this.queue.splice(at < 0 ? this.queue.length : at, 0, job);
  }

  private pump(): void {
    if (this.running || this.closed) return;
    const job = this.queue.shift();
    if (!job) return;
    this.running = job;
    void this.produce(job).finally(() => {
      this.running = null;
      this.pump();
    });
  }

  private async produce(job: Job): Promise<void> {
    const t0 = performance.now();
    let result: WindowResult | null = null;
    let error: StreamError | null = null;
    try {
      result = await this.ws.produce(job.index);
      this.recordProduced(result, performance.now() - t0);
    } catch (e) {
      this.n.failures++;
      error = classify(e);
    }
    const waiters = [...job.waiters];
    job.waiters.clear();
    for (const w of waiters) {
      w.cleanup();
      if (result) w.resolve(result);
      else w.reject(error);
    }
  }

  private recordProduced(r: WindowResult, ms: number): void {
    this.n.produced++;
    this.n.mediaSec += r.end - r.start;
    this.n.produceMs += ms;
    this.cache.set(r.index, r, windowBytes(r));
  }

  /** Whether window `index` is in the cache (no recency change). */
  cached(index: number): boolean {
    return this.cache.has(index);
  }

  /** Stops: queued requests reject with 'closed'. A production already running finishes. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    const err = new StreamError('closed', 'The movie was closed.');
    for (const job of this.queue.splice(0)) {
      for (const w of job.waiters) {
        w.cleanup();
        w.reject(err);
      }
    }
  }

  stats(): ProviderStats {
    return {
      produced: this.n.produced,
      cacheHits: this.n.cacheHits,
      joined: this.n.joined,
      cancelled: this.n.cancelled,
      failures: this.n.failures,
      queueLength: this.queue.length,
      producing: this.running?.index ?? null,
      cacheEntries: this.cache.size,
      cacheBytes: this.cache.bytes,
      cacheLimitBytes: this.cache.limitBytes,
      cacheEvictions: this.cache.evictions,
      prerollReads: this.ws.prerollReads,
      realtime: this.n.produceMs > 0 ? this.n.mediaSec / (this.n.produceMs / 1000) : null,
    };
  }
}
