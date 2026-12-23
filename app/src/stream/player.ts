// A player over any WindowProvider: stream header -> browser support check -> MseSink -> a pump that
// asks the provider for the next window whenever the sink wants more. The same MseSink and pump logic
// as LocalPlayer; the viewer uses it with a RemoteProvider and its cache in front.
import { type SupportReport, checkSupport } from '../media/capabilities.ts';
import { PlayerError } from '../media/errors.ts';
import { MseSink, round } from '../media/mseSink.ts';
import { type StreamHeader, windowIndexAtSec } from '../media/streamHeader.ts';
import { DeferredSeek } from '../media/deferredSeek.ts';
import { type WindowProvider, isAbort } from './provider.ts';

export type PlaybackState = 'loading' | 'playing' | 'paused' | 'waiting' | 'seeking' | 'ended' | 'error';

export interface PlayerStateInfo {
  state: PlaybackState;
  /** For 'waiting' and 'loading': what the player waits for. For 'error': the message. */
  reason: string | null;
}

/** One time the video waited for data: when, how long, and why. */
export interface WaitRecord {
  atMovieSec: number;
  ms: number;
  reason: string;
}

export interface ProviderPlayerOptions {
  startedAt?: number;
  /** Play even when the browser reports the HDR configuration as unsupported. */
  ignoreHdr?: boolean;
  onState?: (s: PlayerStateInfo) => void;
  onStatus?: (text: string) => void;
  /** Why window `index` is not here yet (shown with 'waiting'); index null when nothing is being fetched. */
  waitReason?: (index: number | null) => string;
  /** Window `index` is being appended ('start') or was appended or dropped ('end'). */
  onAppend?: (index: number, phase: 'start' | 'end') => void;
  /** The playhead (movie seconds) moved or a seek started. */
  onTime?: (movieSec: number, seeking: boolean) => void;
  onEnded?: () => void;
  /**
   * Whether a failed window is worth asking for again (default: every error). Retried RETRY_DELAYS_MS
   * apart, shown as waiting with the reason; a permanent error or the last failed retry ends playback.
   */
  retryable?: (error: unknown) => boolean;
  /** Start playing by itself once the first window is in (default true; false under sync). */
  autoplay?: () => boolean;
}

/** Waits before each new attempt at a window that failed (four retries, then playback ends). */
export const RETRY_DELAYS_MS = [1000, 2000, 4000, 8000];

export interface Failures {
  index: number;
  count: number;
}

/** After window `index` failed with `error`: the next attempt (and the wait before it), or null to give up. */
export function nextRetry(prev: Failures | null, index: number, error: unknown, retryable: (e: unknown) => boolean = () => true): (Failures & { delayMs: number }) | null {
  const count = prev?.index === index ? prev.count + 1 : 1;
  if (count > RETRY_DELAYS_MS.length || !retryable(error)) return null;
  return { index, count, delayMs: RETRY_DELAYS_MS[count - 1] };
}

export class ProviderPlayer {
  header: StreamHeader | null = null;
  support: SupportReport | null = null;
  private readonly video: HTMLVideoElement;
  private readonly provider: WindowProvider;
  private readonly opts: ProviderPlayerOptions;
  private sink: MseSink | null = null;
  private disposed = false;
  private next = 0;
  private afterSeek = true;
  private producedEnd = 0;
  private wake: (() => void) | null = null;
  private fetching: { index: number; ac: AbortController } | null = null;
  private current: PlayerStateInfo = { state: 'loading', reason: 'Fetching the stream header…' };
  private waitStarted: number | null = null;
  private waitReasonText = '';
  readonly waits: WaitRecord[] = [];
  private readonly offs: (() => void)[] = [];
  private windowsAppended = 0;
  /** The window that failed and how many times, and what the wait shows meanwhile. */
  private failures: Failures | null = null;
  private retryNote: string | null = null;
  private retryWake: (() => void) | null = null;
  /** Seeks asked for before the sink can take them. */
  private readonly deferred = new DeferredSeek();

  constructor(video: HTMLVideoElement, provider: WindowProvider, opts: ProviderPlayerOptions = {}) {
    this.video = video;
    this.provider = provider;
    this.opts = opts;
  }

  get state(): PlayerStateInfo {
    return this.current;
  }

  get movieTime(): number {
    return this.sink?.movieTime ?? 0;
  }

  get durationSec(): number {
    return this.header?.durationSec ?? 0;
  }

  /** MSE timeline = movie time + this (0 before the header). */
  get offsetSec(): number {
    return this.header?.offsetSec ?? 0;
  }

  get videoElement(): HTMLVideoElement {
    return this.video;
  }

  /** Header, support check, MediaSource; then playback starts by itself once the first window is in. Throws PlayerError. */
  async start(): Promise<void> {
    this.setState('loading', 'Fetching the stream header…');
    let header: StreamHeader;
    try {
      header = (await this.provider.header()).header;
    } catch (e) {
      throw this.fail(e instanceof PlayerError ? e : new PlayerError('playback', `Could not get the stream header: ${(e as Error)?.message ?? String(e)}`));
    }
    this.checkAlive();
    this.header = header;
    this.setState('loading', 'Checking video and HDR support…');
    this.support = await checkSupport(header);
    this.checkAlive();
    const s = this.support;
    if (!s.hevcOk) throw this.fail(new PlayerError('hevc', 'This browser cannot decode the video through Media Source Extensions.'));
    if (!s.audioOk) throw this.fail(new PlayerError('audio', `This browser cannot play AAC audio in MSE (${s.audioType}).`));
    if (!s.hdrOk && !this.opts.ignoreHdr) throw this.fail(new PlayerError('hdr', 'The video decodes, but the browser reports the HDR10 configuration as unsupported.'));

    this.sink = new MseSink(this.video, header, {
      startedAt: this.opts.startedAt,
      onStatus: (x) => this.opts.onStatus?.(x),
      onError: (e) => this.fail(e),
      onSeekOutsideBuffer: (movieSec) => {
        this.next = windowIndexAtSec(header.windows, movieSec);
        this.afterSeek = true;
        this.producedEnd = header.windows[this.next].startSec + header.offsetSec;
        this.fetching?.ac.abort(); // the old position's window, if it is not being produced yet
        this.failures = null;
        this.retryNote = null;
        this.retryWake?.();
        this.wake?.();
      },
      onTick: () => {
        this.opts.onTime?.(this.movieTime, this.video.seeking);
        this.wake?.();
      },
      autoplay: this.opts.autoplay,
    });
    this.watchVideo();
    await this.sink.open();
    this.checkAlive();
    // The init segments first (they hold for every position): the element then has its metadata, so a
    // seek made before the first window (sync placing the viewer at the host's spot) is an ordinary
    // seek, and the pump goes straight to the right window.
    await this.sink.appendInit();
    this.checkAlive();
    const sink = this.sink;
    this.deferred.ready((sec) => sink.seekTo(sec));
    this.setState('loading', 'Fetching the first window…');
    void this.pump().catch((e) => this.fail(e));
  }

  play(): void {
    void this.video.play().catch(() => this.opts.onStatus?.('Press play (the browser blocked autoplay with sound).'));
  }

  pause(): void {
    this.video.pause();
  }

  seekTo(movieSec: number): void {
    this.opts.onTime?.(movieSec, true);
    this.deferred.request(movieSec);
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.wake?.();
    this.retryWake?.();
    this.fetching?.ac.abort();
    for (const off of this.offs) off();
    this.sink?.dispose();
  }

  report(): Record<string, unknown> {
    return {
      state: this.current,
      movieTimeSec: round(this.movieTime, 2),
      windowsAppended: this.windowsAppended,
      waits: this.waits.slice(-20),
      sink: this.sink?.report() ?? null,
      support: this.support,
    };
  }

  // ------------------------------------------------------------------------------------------

  private checkAlive(): void {
    if (this.disposed) throw new PlayerError('playback', 'Stopped.');
  }

  private fail(e: unknown): PlayerError {
    const err = e instanceof PlayerError ? e : new PlayerError('playback', (e as Error)?.message ?? String(e));
    if (!this.disposed) {
      this.disposed = true;
      this.sink?.halt();
      this.setState('error', err.message);
    }
    return err;
  }

  private setState(state: PlaybackState, reason: string | null = null): void {
    if (this.current.state === 'error') return;
    if (this.current.state === state && this.current.reason === reason) return;
    // A wait ends: record how long it took.
    if (this.current.state === 'waiting' && state !== 'waiting' && this.waitStarted !== null) {
      this.waits.push({ atMovieSec: round(this.movieTime, 1), ms: Math.round(performance.now() - this.waitStarted), reason: this.waitReasonText });
      if (this.waits.length > 50) this.waits.shift();
      this.waitStarted = null;
    }
    if (state === 'waiting' && this.current.state !== 'waiting') {
      this.waitStarted = performance.now();
      this.waitReasonText = reason ?? '';
    } else if (state === 'waiting' && reason && reason !== 'buffering') {
      this.waitReasonText = reason; // still waiting, and now we know better what for
    }
    this.current = { state, reason };
    this.opts.onState?.(this.current);
  }

  private reason(): string {
    if (this.retryNote) return this.retryNote;
    return this.opts.waitReason?.(this.fetching?.index ?? null) ?? (this.fetching ? `window ${this.fetching.index}` : 'buffering');
  }

  private watchVideo(): void {
    const v = this.video;
    const on = (type: string, fn: () => void) => {
      v.addEventListener(type, fn);
      this.offs.push(() => v.removeEventListener(type, fn));
    };
    on('seeking', () => this.setState('seeking', null));
    on('waiting', () => this.setState('waiting', this.reason()));
    on('playing', () => this.setState('playing'));
    on('pause', () => {
      if (!v.ended && !v.seeking) this.setState('paused');
    });
    on('seeked', () => {
      if (v.paused) this.setState('paused');
      else if (v.readyState < 3) this.setState('waiting', this.reason());
      else this.setState('playing');
    });
    on('ended', () => {
      this.setState('ended');
      this.opts.onEnded?.();
    });
  }

  private sleep(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        this.wake = null;
        resolve();
      }, ms);
      this.wake = () => {
        clearTimeout(timer);
        this.wake = null;
        resolve();
      };
    });
  }

  private backoff(ms: number): Promise<void> {
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        if (this.retryWake === done) this.retryWake = null;
        resolve();
      };
      const timer = setTimeout(done, ms);
      this.retryWake = done;
    });
  }

  private async pump(): Promise<void> {
    const header = this.header!;
    const sink = this.sink!;
    const count = header.windows.length;
    while (!this.disposed) {
      await sink.evict();
      const gen = sink.generation;
      const want = this.next < count && (!sink.initsAppended || sink.needsData(this.producedEnd));
      if (!want) {
        if (this.next >= count && sink.isOpen) await sink.endOfStream(() => this.next >= count);
        await this.sleep(400);
        continue;
      }
      const idx = this.next;
      const ac = new AbortController();
      this.fetching = { index: idx, ac };
      if (this.current.state === 'waiting') this.setState('waiting', this.reason()); // the reason may have changed
      let w;
      try {
        w = await this.provider.get(idx, { urgent: this.afterSeek, signal: ac.signal });
      } catch (e) {
        if (isAbort(e)) continue;
        if (this.disposed) return;
        const retry = nextRetry(this.failures, idx, e, this.opts.retryable);
        if (!retry) throw e;
        this.failures = { index: idx, count: retry.count };
        const delay = retry.delayMs;
        this.retryNote = `window ${idx} failed (${(e as Error)?.message ?? String(e)}); trying again in ${delay / 1000} s (${retry.count} of ${RETRY_DELAYS_MS.length})`;
        this.opts.onStatus?.(this.retryNote);
        if (this.current.state === 'waiting') this.setState('waiting', this.reason());
        await this.backoff(delay); // a seek ends it early
        continue;
      } finally {
        if (this.fetching?.ac === ac) this.fetching = null;
      }
      this.failures = null;
      this.retryNote = null;
      if (!sink.isCurrent(gen) || this.disposed) continue; // a seek moved the playhead meanwhile
      this.opts.onAppend?.(idx, 'start');
      try {
        if (!sink.initsAppended) {
          await sink.appendInit();
          if (!sink.initsAppended) continue;
        }
        await sink.appendWindow(w, gen);
      } finally {
        this.opts.onAppend?.(idx, 'end');
      }
      if (!sink.isCurrent(gen) || this.disposed) continue;
      this.windowsAppended++;
      this.next = idx + 1;
      this.afterSeek = false;
      this.producedEnd = w.end;
      sink.windowAppended();
      // Not starting by itself (sync starts it): ready and paused, no longer loading.
      if (this.current.state === 'loading' && this.opts.autoplay?.() === false && this.video.paused) this.setState('paused');
    }
  }
}
