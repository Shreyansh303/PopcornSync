// Local-file mode: a movie picked from disk (or served by the dev hook) plays in a <video> through
// a LocalProvider (the host's production queue and cache over a WindowSource) into an MseSink. The
// same provider can serve the viewer at the same time (stream/hostStreamer.ts, via onProvider).
import type { ByteSource } from './byteSource.ts';
import { describeMastering } from './hevc.ts';
import { type SupportReport, checkSupport } from './capabilities.ts';
import { PlayerError } from './errors.ts';
import { DeferredSeek } from './deferredSeek.ts';
import { createFfmpegAudioEncoder } from './ffmpegAudio.ts';
import { AHEAD_SEC, BEHIND_SEC, MAX_AHEAD_BYTES, MseSink, round } from './mseSink.ts';
import { type MoviePlan, type WindowResult, openMovie } from './pipeline.ts';
import { type StreamHeader, windowIndexAtSec } from './streamHeader.ts';
import { EncoderFailedError, EncoderStoppedError } from './recyclingEncoder.ts';
import type { WindowSource } from './windowSource.ts';
import { LocalProvider } from '../stream/localProvider.ts';
import { StreamError, isAbort } from '../stream/provider.ts';

export { PlayerError } from './errors.ts';
export type { PlayerErrorKind } from './errors.ts';

export const PATH_NAME = 'TS demux + fMP4 mux (video copied untouched), ffmpeg.wasm for audio only';

interface WindowStat {
  index: number;
  startSec: number;
  mediaSec: number;
  bytes: number;
  readMs: number;
  muxMs: number;
  audioMs: number;
  appendMs: number;
  produceMs: number;
  realtime: number;
}

/** The movie to play: a picked File (BlobByteSource) or, for automated tests, an HTTP range source. */
export interface MovieSource {
  name: string;
  src: ByteSource;
  via: 'file input' | 'http range (test hook)';
  /** The sound track to play, by its number in the file; left out: the file's own choice. */
  sound?: number;
}

export interface PlayerCallbacks {
  onStatus?: (s: string) => void;
  onError?: (e: PlayerError) => void;
  /** The provider exists and has the stream header: hand it to a HostStreamer to serve the viewer too. */
  onProvider?: (p: LocalProvider) => void;
}

/** The provider wraps production errors in StreamError; the player maps the original. */
const unwrap = (e: unknown): unknown => (e instanceof StreamError && e.cause !== undefined ? e.cause : e);

export class LocalPlayer {
  plan: MoviePlan | null = null;
  support: SupportReport | null = null;
  private readonly video: HTMLVideoElement;
  private readonly source: MovieSource;
  private readonly cb: PlayerCallbacks;
  private readonly t0: number;
  private readonly encoder = createFfmpegAudioEncoder();
  provider: LocalProvider | null = null;
  /** Start playing by itself once the first window is in. Set false when sync decides when to play. */
  autoplay = true;
  private windowSource: WindowSource | null = null;
  private fetching: AbortController | null = null;
  private sink: MseSink | null = null;
  private header: StreamHeader | null = null;
  private released = false;
  private disposed = false;
  private next = 0;
  private continuous = false;
  private producedEnd = 0;
  private wake: (() => void) | null = null;
  /** Seeks asked for before the sink can take them (sync can seek as soon as the header is known). */
  private readonly deferred = new DeferredSeek();

  // diagnostics
  private readonly windows: WindowStat[] = [];
  private winCount = 0;
  private winMediaSec = 0;
  private winProduceMs = 0;
  private audioChunks = 0;
  private audioMediaSec = 0;
  private audioMs = 0;
  private peakJsBytes = 0;
  private headerMs = 0;
  private readonly errors: string[] = [];

  constructor(video: HTMLVideoElement, source: MovieSource, cb: PlayerCallbacks = {}, startedAt = performance.now()) {
    this.video = video;
    this.source = source;
    this.cb = cb;
    this.t0 = startedAt;
  }

  get videoElement(): HTMLVideoElement {
    return this.video;
  }

  /** MSE timeline = movie time + this. */
  get offsetSec(): number {
    return this.header?.offsetSec ?? this.plan?.offsetSec ?? 0;
  }

  /** Length of the movie in seconds, null before the header. */
  get durationSec(): number | null {
    return this.header?.durationSec ?? null;
  }

  /** Movie time (seconds) of the playhead. */
  get movieTime(): number {
    return this.sink?.movieTime ?? Math.max(0, this.video.currentTime - (this.plan?.offsetSec ?? 0));
  }

  async start(opts: { ignoreHdr?: boolean } = {}): Promise<void> {
    const encoderReady = this.encoder.load();
    encoderReady.catch(() => undefined);
    this.status('Reading the file’s header and index…');
    const src = this.source.src;
    try {
      this.plan = await openMovie(src, undefined, this.source.sound);
    } catch (e) {
      throw new PlayerError('file', `Could not read this file: ${(e as Error).message}`);
    }
    this.checkAlive();
    this.headerMs = performance.now() - this.t0;
    const plan = this.plan;

    this.status('Loading ffmpeg.wasm (audio encoder)…');
    try {
      await encoderReady;
    } catch (e) {
      this.checkAlive();
      throw new PlayerError('audio', `Could not load ffmpeg.wasm: ${(e as Error).message}`);
    }
    this.checkAlive();
    // The host side: window source -> stream header (this also produces window 0, for the HDR metadata in the init segments).
    this.provider = new LocalProvider(src, plan, this.encoder);
    this.windowSource = this.provider.primary;
    this.status('Producing the first window…');
    let header: StreamHeader;
    try {
      header = (await this.provider.header()).header;
    } catch (err) {
      this.checkAlive();
      const e = unwrap(err);
      if (e instanceof EncoderStoppedError) throw e;
      throw e instanceof EncoderFailedError ? new PlayerError('audio', 'Audio encoding stopped working, so playback stopped.', e.message) : new PlayerError('file', `Could not read this file: ${(e as Error).message}`);
    }
    this.checkAlive();
    this.header = header;
    this.cb.onProvider?.(this.provider);

    // The viewer side needs only the header from here on.
    this.status('Checking video and HDR support…');
    this.support = await checkSupport(header);
    this.checkAlive();
    const s = this.support;
    if (!s.hevcOk) {
      throw new PlayerError(
        'hevc',
        `This browser cannot decode the video (${header.videoCodec}) through Media Source Extensions.`,
        `MediaSource.isTypeSupported('${s.videoType}') = ${s.isTypeSupported[s.videoType]}; decodingInfo supported = ${s.decodingSdr?.supported ?? 'n/a'}. ` +
          'Chrome and Edge decode HEVC only through the GPU (Windows: Intel 6th gen+/recent AMD/NVIDIA; macOS: hardware HEVC). Check chrome://gpu for "Hardware accelerated video decode".',
      );
    }
    if (!s.audioOk) throw new PlayerError('audio', `This browser cannot play AAC audio in MSE (${s.audioType}).`);
    if (!s.hdrOk && !opts.ignoreHdr) {
      throw new PlayerError(
        'hdr',
        'The video decodes, but the browser reports the HDR10 configuration (BT.2020, PQ, SMPTE ST 2086) as unsupported.',
        `decodingInfo with HDR fields: ${JSON.stringify(s.decodingHdr)}. Colours may be wrong if you continue.`,
      );
    }

    this.status('Opening MediaSource…');
    this.sink = new MseSink(this.video, header, {
      startedAt: this.t0,
      onStatus: (x) => this.status(x),
      onError: (e) => this.fail(e),
      onSeekOutsideBuffer: (movieSec) => {
        this.next = windowIndexAtSec(header.windows, movieSec);
        this.continuous = false;
        this.producedEnd = this.toMse(header.windows[this.next].startSec);
        this.fetching?.abort(); // drop the old position's window if its production has not started
        this.wake?.();
      },
      onTick: () => this.wake?.(),
      autoplay: () => this.autoplay,
    });
    await this.sink.open();
    this.checkAlive();
    // Init segments first: with metadata, a seek is an ordinary seek (before, the element ignores it).
    await this.sink.appendInit();
    this.checkAlive();
    this.next = 0;
    this.continuous = false;
    const sink = this.sink;
    const early = this.deferred.ready((sec) => sink.seekTo(sec));
    if (early !== null) {
      // Start the pump at the asked-for window, not at 0 (the seeking event then confirms it).
      this.next = windowIndexAtSec(header.windows, Math.max(0, Math.min(early, header.durationSec - 0.5)));
      this.producedEnd = this.toMse(header.windows[this.next].startSec);
    }
    this.status('Producing the first window…');
    void this.pump().catch((e) => this.fail(e));
  }

  seekTo(movieSec: number): void {
    this.deferred.request(movieSec);
  }

  dispose(): void {
    if (this.released) return;
    this.released = true;
    this.disposed = true;
    this.wake?.();
    this.fetching?.abort();
    this.provider?.close();
    this.sink?.dispose();
    this.encoder.terminate();
    this.plan?.container.dispose?.();
  }

  resetCounters(): void {
    this.sink?.resetCounters();
  }

  // ------------------------------------------------------------------------------------------

  private status(s: string): void {
    this.cb.onStatus?.(s);
  }

  /** start() awaits several steps; stop there if the player was disposed meanwhile (another file picked). */
  private checkAlive(): void {
    if (this.disposed) throw new PlayerError('playback', 'Stopped.');
  }

  private fail(err: unknown): void {
    const e = unwrap(err);
    if (this.disposed || e instanceof EncoderStoppedError) return;
    const perr =
      e instanceof PlayerError ? e
      : e instanceof EncoderFailedError ? new PlayerError('audio', 'Audio encoding stopped working, so playback stopped.', e.message)
      : new PlayerError('playback', (e as Error)?.message ?? String(e));
    this.errors.push(perr.detail ? `${perr.message} ${perr.detail}` : perr.message);
    this.disposed = true;
    this.sink?.halt();
    this.provider?.close();
    this.encoder.terminate();
    this.cb.onError?.(perr);
  }

  private toMse(sec: number): number {
    return sec + this.header!.offsetSec;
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

  private async pump(): Promise<void> {
    const plan = this.plan!;
    const sink = this.sink!;
    const provider = this.provider!;
    while (!this.disposed) {
      await sink.evict();
      const gen = sink.generation;
      const want = this.next < plan.windows.length && (!sink.initsAppended || sink.needsData(this.producedEnd));
      if (!want) {
        if (this.next >= plan.windows.length && sink.isOpen) await sink.endOfStream(() => this.next >= plan.windows.length);
        await this.sleep(400);
        continue;
      }
      const idx = this.next;
      const t0 = performance.now();
      // Urgent after a seek (the first window at the new place); any cached window is valid as is.
      const ac = new AbortController();
      this.fetching = ac;
      let r: WindowResult;
      try {
        r = await provider.get(idx, { urgent: !this.continuous, signal: ac.signal });
      } catch (e) {
        if (isAbort(e)) continue;
        throw e;
      } finally {
        if (this.fetching === ac) this.fetching = null;
      }
      const produced = performance.now();
      if (!sink.isCurrent(gen) || this.disposed) continue; // a seek moved the playhead meanwhile
      // Init segments are valid for every position, so they are appended whatever the seek generation.
      if (!sink.initsAppended) {
        await sink.appendInit();
        if (!sink.initsAppended) continue;
      }
      await sink.appendWindow(r, gen);
      if (!sink.isCurrent(gen) || this.disposed) continue;
      this.record(r, t0, produced);
      this.next = idx + 1;
      this.continuous = true;
      this.producedEnd = r.end;
      sink.windowAppended();
    }
  }

  private record(r: WindowResult, t0: number, produced: number): void {
    const audioMs = r.audioChunks.reduce((s, c) => s + c.encodeMs, 0);
    const produceMs = produced - t0;
    const mediaSec = r.end - r.start;
    const stat: WindowStat = {
      index: r.index,
      startSec: round(r.start - this.plan!.offsetSec, 2),
      mediaSec: round(mediaSec, 3),
      bytes: r.bytesRead,
      readMs: round(r.readMs + r.parseMs, 1),
      muxMs: round(r.muxMs, 1),
      audioMs: round(audioMs, 0),
      appendMs: round(performance.now() - produced, 0),
      produceMs: round(produceMs, 0),
      realtime: round((mediaSec * 1000) / produceMs, 1),
    };
    this.windows.push(stat);
    if (this.windows.length > 60) this.windows.shift();
    this.winCount++;
    this.winMediaSec += mediaSec;
    this.winProduceMs += produceMs;
    this.audioChunks += r.audioChunks.length;
    this.audioMediaSec += r.audioChunks.reduce((s, c) => s + c.mediaSec, 0);
    this.audioMs += audioMs;
    this.peakJsBytes = Math.max(this.peakJsBytes, r.inFlightBytes);
  }

  // ------------------------------------------------------------------------------------------

  /** Everything the diagnostics panel shows, and the JSON for "Copy report". */
  report(): Record<string, unknown> {
    const plan = this.plan;
    const ws = this.windowSource;
    const sr = this.sink?.report();
    const hdr = ws?.hdrSei;
    const startup = this.sink?.startup;
    return {
      generatedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      path: PATH_NAME,
      file: { name: this.source.name, sizeBytes: this.source.src.size, via: this.source.via },
      movie: plan && {
        durationSec: round(plan.durationSec, 1),
        video: `${plan.video.codecId} ${plan.video.video?.width}x${plan.video.video?.height}, ${round(1000 / plan.frameDurationMs, 3)} fps`,
        audioIn: plan.audio ? `${plan.audio.codecId} ${plan.audio.audio?.channels} ch ${plan.audio.audio?.samplingFrequency} Hz` : 'none',
        audioOut: 'AAC-LC stereo 192 kbps (ffmpeg.wasm, single thread)',
        windows: plan.windows.length,
        cuePoints: plan.info.cues,
        headerBytesRead: plan.info.bytesRead,
        mseTimelineOffsetSec: plan.offsetSec,
        colour: plan.colour,
        reorderMs: round(plan.reorderMs, 1),
        masteringDisplay: hdr?.masteringDisplay ? describeMastering(hdr.masteringDisplay) : null,
        contentLightLevel: hdr?.contentLightLevel
          ? { maxCLL: (hdr.contentLightLevel[0] << 8) | hdr.contentLightLevel[1], maxFALL: (hdr.contentLightLevel[2] << 8) | hdr.contentLightLevel[3] }
          : null,
      },
      codecs: plan && { video: plan.videoCodec, audio: plan.audioCodec },
      support: this.support,
      startup: {
        headerAndIndexMs: round(this.headerMs, 0),
        ffmpegLoadMs: this.encoder.loadTimes.map((x) => round(x, 0)),
        selectToPlayingMs: startup?.selectToPlayingMs ?? null,
        firstFrameMs: startup?.firstFrameMs ?? null,
      },
      windows: {
        produced: this.winCount,
        avgProduceMs: this.winCount ? round(this.winProduceMs / this.winCount, 0) : null,
        avgRealtimeFactor: this.winProduceMs ? round((this.winMediaSec * 1000) / this.winProduceMs, 1) : null,
        audioChunks: this.audioChunks,
        audioRealtimeFactor: this.audioMs ? round((this.audioMediaSec * 1000) / this.audioMs, 1) : null,
        ffmpegEncodes: this.encoder.encodes,
        ffmpegFailures: this.encoder.failures,
        ffmpegTimeouts: this.encoder.timeouts,
        ffmpegRecycles: this.encoder.recycles,
        ffmpegWorkersStarted: this.encoder.enginesStarted,
        dtsDelayIncreases: ws?.delayIncreases ?? 0,
        ctoViolations: ws?.ctoViolations ?? 0,
        prerollReads: ws?.prerollReads ?? 0,
        recent: this.windows.slice(-15),
      },
      provider: this.provider?.stats() ?? null,
      seeks: sr?.seeks ?? [],
      playback: sr?.playback ?? emptyPlayback(this.video),
      memory: {
        peakMovieBytesInJs: this.peakJsBytes,
        videoBytesAheadInSourceBuffer: sr?.videoBytesAheadInSourceBuffer ?? 0,
        limits: { aheadSec: AHEAD_SEC, maxAheadBytes: MAX_AHEAD_BYTES, behindSec: BEHIND_SEC },
        quotaExceededErrors: sr?.quotaExceededErrors ?? 0,
        jsHeapUsedBytes: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
      },
      errors: this.errors,
    };
  }
}

/** Playback block for a report made before the sink exists (header read, support check, or a start that failed). */
const emptyPlayback = (v: HTMLVideoElement) => ({
  movieTimeSec: 0,
  paused: v.paused,
  readyState: v.readyState,
  droppedFrames: 0,
  totalFrames: 0,
  droppedPct: 0,
  stalls: [],
  stallsDuringSeeks: 0,
  bufferedAheadSec: { video: 0, audio: 0 },
  buffered: { video: [], audio: [] },
});
