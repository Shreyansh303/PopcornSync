// Feeds a <video> through Media Source Extensions from a local MKV, a few seconds at a time.
import type { ByteSource } from '../lib/byteSource.ts';
import { describeMastering } from '../lib/hevc.ts';
import { type AppendedWindow, type TimeRange, bufferedEndAt, bytesAhead, intersectRanges, rangesToRemove, shouldProduce, windowIndexAt } from '../lib/planner.ts';
import { type SupportReport, checkSupport } from './capabilities.ts';
import { createFfmpegAudioEncoder } from './ffmpegAudio.ts';
import { type MoviePlan, Remuxer, type WindowResult, openMovie } from './pipeline.ts';
import { EncoderFailedError, EncoderStoppedError } from './recyclingEncoder.ts';

/** Seconds of media to keep produced ahead of the playhead. */
export const AHEAD_SEC = 30;
/** Cap on video bytes sitting ahead in the SourceBuffer (Chrome allows roughly 150 MB per video buffer). */
export const MAX_AHEAD_BYTES = 90e6;
/** Seconds kept behind the playhead (must exceed one GOP so removal never touches the GOP being decoded). */
export const BEHIND_SEC = 10;
/** Data further ahead than this (left over after a backwards seek) is removed. */
export const AHEAD_KEEP_SEC = AHEAD_SEC + 15;

export const PATH_NAME = 'TS demux + fMP4 mux (video copied untouched), ffmpeg.wasm for audio only';

export type PlayerErrorKind = 'hevc' | 'hdr' | 'audio' | 'file' | 'playback';

export class PlayerError extends Error {
  readonly kind: PlayerErrorKind;
  readonly detail?: string;
  constructor(kind: PlayerErrorKind, message: string, detail?: string) {
    super(message);
    this.kind = kind;
    this.detail = detail;
  }
}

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

interface SeekStat {
  fromSec: number;
  toSec: number;
  buffered: boolean;
  seekedMs?: number;
  firstFrameMs?: number;
  playingMs?: number;
}

interface StallStat {
  atSec: number;
  ms: number;
  duringSeek: boolean;
}

/** The movie to play: a picked File (BlobByteSource) or, for automated tests, an HTTP range source. */
export interface MovieSource {
  name: string;
  src: ByteSource;
  via: 'file input' | 'http range (test hook)';
}

export interface PlayerCallbacks {
  onStatus?: (s: string) => void;
  onError?: (e: PlayerError) => void;
}

/** Buffered ranges of a SourceBuffer; empty once it has been detached. */
const ranges = (sb: SourceBuffer | null | undefined): TimeRange[] => {
  const out: TimeRange[] = [];
  try {
    const tr = sb?.buffered;
    if (!tr) return out;
    for (let i = 0; i < tr.length; i++) out.push({ start: tr.start(i), end: tr.end(i) });
  } catch {
    // SourceBuffer removed from its MediaSource (player disposed)
  }
  return out;
};

const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

export class MsePlayer {
  plan: MoviePlan | null = null;
  support: SupportReport | null = null;
  private readonly video: HTMLVideoElement;
  private readonly source: MovieSource;
  private readonly cb: PlayerCallbacks;
  private readonly t0: number;
  private readonly encoder = createFfmpegAudioEncoder();
  private remuxer: Remuxer | null = null;
  private ms: MediaSource | null = null;
  private objectUrl = '';
  private vsb: SourceBuffer | null = null;
  private asb: SourceBuffer | null = null;
  private disposed = false;
  private released = false;
  private gen = 0;
  private next = 0;
  private continuous = false;
  private producedEnd = 0;
  private appended: AppendedWindow[] = [];
  private wake: (() => void) | null = null;
  private nudging = false;
  /** Set on start and after each seek that restarts production: place the playhead once data is in. */
  private positionCheck = true;
  private initsAppended = false;
  private lastTime = 0;

  // diagnostics
  private readonly windows: WindowStat[] = [];
  private winCount = 0;
  private winMediaSec = 0;
  private winProduceMs = 0;
  private audioChunks = 0;
  private audioMediaSec = 0;
  private audioMs = 0;
  private readonly seeks: SeekStat[] = [];
  private pendingSeek: { stat: SeekStat; t: number } | null = null;
  private readonly stalls: StallStat[] = [];
  private stallStart: { t: number; at: number; duringSeek: boolean } | null = null;
  private peakJsBytes = 0;
  private quotaErrors = 0;
  private headerMs = 0;
  private startupMs: number | null = null;
  private firstFrameMs: number | null = null;
  private qualityBase = { dropped: 0, total: 0 };
  private readonly errors: string[] = [];
  private readonly listeners: [string, EventListener][] = [];

  constructor(video: HTMLVideoElement, source: MovieSource, cb: PlayerCallbacks = {}, startedAt = performance.now()) {
    this.video = video;
    this.source = source;
    this.cb = cb;
    this.t0 = startedAt;
  }

  /** Movie time (seconds) of the playhead. */
  get movieTime(): number {
    return Math.max(0, this.video.currentTime - (this.plan?.offsetSec ?? 0));
  }

  async start(opts: { ignoreHdr?: boolean } = {}): Promise<void> {
    const encoderReady = this.encoder.load();
    encoderReady.catch(() => undefined);
    this.status('Reading MKV header, tracks and cues…');
    const src = this.source.src;
    try {
      this.plan = await openMovie(src);
    } catch (e) {
      throw new PlayerError('file', `Could not read this file: ${(e as Error).message}`);
    }
    this.checkAlive();
    this.headerMs = performance.now() - this.t0;
    const plan = this.plan;

    this.status('Checking HEVC / HDR support…');
    this.support = await checkSupport(plan);
    this.checkAlive();
    const s = this.support;
    if (!s.hevcOk) {
      throw new PlayerError(
        'hevc',
        'This browser cannot decode the HEVC video through Media Source Extensions.',
        `MediaSource.isTypeSupported('${s.videoType}') = ${s.isTypeSupported[s.videoType]}; decodingInfo supported = ${s.decodingSdr?.supported ?? 'n/a'}. ` +
          'Chrome and Edge decode HEVC only through the GPU (Windows: Intel 6th gen+/recent AMD/NVIDIA; macOS: hardware HEVC). Check chrome://gpu for "Hardware accelerated video decode".',
      );
    }
    if (!s.audioOk) throw new PlayerError('audio', `This browser cannot play AAC audio in MSE (${s.audioType}).`);
    if (!s.hdrOk && !opts.ignoreHdr) {
      throw new PlayerError(
        'hdr',
        'HEVC decodes, but the browser reports the HDR10 configuration (BT.2020, PQ, SMPTE ST 2086) as unsupported.',
        `decodingInfo with HDR fields: ${JSON.stringify(s.decodingHdr)}. Colours may be wrong if you continue.`,
      );
    }

    this.status('Loading ffmpeg.wasm (audio encoder)…');
    try {
      await encoderReady;
    } catch (e) {
      this.checkAlive();
      throw new PlayerError('audio', `Could not load ffmpeg.wasm: ${(e as Error).message}`);
    }
    this.checkAlive();
    this.remuxer = new Remuxer(src, plan, this.encoder);

    this.status('Opening MediaSource…');
    const ms = new MediaSource();
    this.ms = ms;
    this.objectUrl = URL.createObjectURL(ms);
    await new Promise<void>((resolve) => {
      ms.addEventListener('sourceopen', () => resolve(), { once: true });
      this.video.src = this.objectUrl;
    });
    ms.duration = plan.offsetSec + plan.durationSec;
    this.vsb = ms.addSourceBuffer(s.videoType);
    this.asb = ms.addSourceBuffer(s.audioType);
    this.vsb.mode = 'segments';
    this.asb.mode = 'segments';
    this.attachEvents();
    this.next = 0;
    this.continuous = false;
    this.status('Producing the first window…');
    void this.pump().catch((e) => this.fail(e));
  }

  seekTo(movieSec: number): void {
    if (!this.plan) return;
    const t = Math.min(Math.max(0, movieSec), this.plan.durationSec - 0.5) + this.plan.offsetSec;
    this.video.currentTime = t;
  }

  dispose(): void {
    if (this.released) return;
    this.released = true;
    this.disposed = true;
    this.gen++;
    this.wake?.();
    for (const [type, fn] of this.listeners) this.video.removeEventListener(type, fn);
    this.encoder.terminate();
    if (this.objectUrl) {
      // Leave the element alone if a newer player has already attached its own MediaSource.
      if (this.video.src === this.objectUrl) {
        this.video.removeAttribute('src');
        this.video.load();
      }
      URL.revokeObjectURL(this.objectUrl);
    }
  }

  resetCounters(): void {
    const q = this.video.getVideoPlaybackQuality?.();
    this.qualityBase = { dropped: q?.droppedVideoFrames ?? 0, total: q?.totalVideoFrames ?? 0 };
    this.stalls.length = 0;
  }

  // ------------------------------------------------------------------------------------------

  private status(s: string): void {
    this.cb.onStatus?.(s);
  }

  /** start() awaits several steps; stop there if the player was disposed meanwhile (another file picked). */
  private checkAlive(): void {
    if (this.disposed) throw new PlayerError('playback', 'Stopped.');
  }

  private fail(e: unknown): void {
    if (this.disposed || e instanceof EncoderStoppedError) return;
    const err =
      e instanceof PlayerError ? e
      : e instanceof EncoderFailedError ? new PlayerError('audio', 'Audio encoding stopped working, so playback stopped.', e.message)
      : new PlayerError('playback', (e as Error)?.message ?? String(e));
    this.errors.push(err.detail ? `${err.message} ${err.detail}` : err.message);
    this.disposed = true;
    this.gen++;
    this.encoder.terminate();
    this.cb.onError?.(err);
  }

  private on(type: string, fn: EventListener): void {
    this.video.addEventListener(type, fn);
    this.listeners.push([type, fn]);
  }

  private attachEvents(): void {
    const v = this.video;
    this.on('seeking', () => this.onSeeking());
    this.on('seeked', () => {
      if (!this.nudging) this.onSeeked();
    });
    this.on('playing', () => {
      if (this.startupMs === null) this.startupMs = round(performance.now() - this.t0, 0);
      if (this.pendingSeek && !this.nudging) {
        this.pendingSeek.stat.playingMs = round(performance.now() - this.pendingSeek.t, 0);
        this.pendingSeek = null;
      }
      this.endStall();
      this.status('Playing.');
    });
    this.on('pause', () => this.status('Paused.'));
    this.on('ended', () => this.status('Ended.'));
    this.on('waiting', () => {
      if (this.startupMs !== null && !this.stallStart) this.stallStart = { t: performance.now(), at: this.movieTime, duringSeek: v.seeking || !!this.pendingSeek };
      if (this.startupMs !== null) this.status('Buffering…');
    });
    this.on('timeupdate', () => {
      if (!v.seeking) this.lastTime = this.movieTime;
      if (this.stallStart && !v.paused && !v.seeking && v.readyState >= 3) this.endStall();
      this.wake?.();
    });
    this.on('error', () => {
      const me = v.error;
      this.fail(new PlayerError('playback', `Video element error ${me?.code ?? '?'}: ${me?.message || 'decode failed'}`));
    });
  }

  private onSeeked(): void {
    const v = this.video;
    const p = this.pendingSeek;
    if (!p) return;
    p.stat.seekedMs = round(performance.now() - p.t, 0);
    const done = () => {
      p.stat.firstFrameMs = round(performance.now() - p.t, 0);
    };
    if (v.requestVideoFrameCallback) v.requestVideoFrameCallback(() => done());
    else done();
    if (v.paused) this.pendingSeek = null;
  }

  private endStall(): void {
    if (!this.stallStart) return;
    const ms = performance.now() - this.stallStart.t;
    if (ms > 50) this.stalls.push({ atSec: round(this.stallStart.at), ms: round(ms, 0), duringSeek: this.stallStart.duringSeek });
    this.stallStart = null;
  }

  private onSeeking(): void {
    if (!this.plan || !this.vsb || !this.asb) return;
    const t = this.video.currentTime;
    const both = intersectRanges(ranges(this.vsb), ranges(this.asb));
    const buffered = bufferedEndAt(both, t, 0.05) !== null;
    if (this.nudging) return;
    const stat: SeekStat = { fromSec: round(this.lastTime), toSec: round(t - this.plan.offsetSec), buffered };
    this.seeks.push(stat);
    if (this.seeks.length > 50) this.seeks.shift();
    this.pendingSeek = { stat, t: performance.now() };
    if (buffered) return;
    const ticks = (t - this.plan.offsetSec) * this.plan.ticksPerSec;
    this.gen++;
    this.next = windowIndexAt(this.plan.windows, ticks);
    this.continuous = false;
    this.producedEnd = this.toMse(this.plan.windows[this.next].start);
    this.positionCheck = true;
    this.wake?.();
  }

  private toMse(ticks: number): number {
    return ticks / this.plan!.ticksPerSec + this.plan!.offsetSec;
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
    while (!this.disposed) {
      await this.evict();
      const gen = this.gen;
      const cur = this.video.currentTime;
      const ahead = bytesAhead(this.appended, cur);
      const want =
        this.next < plan.windows.length &&
        (!this.initsAppended || shouldProduce({ current: cur, producedEnd: this.producedEnd, aheadSec: AHEAD_SEC, bytesAhead: ahead, maxBytesAhead: MAX_AHEAD_BYTES }));
      if (!want) {
        // remove() reopens an ended MediaSource, so check its state rather than remembering the call.
        if (this.next >= plan.windows.length && this.ms?.readyState === 'open') await this.endOfStream();
        await this.sleep(400);
        continue;
      }
      const idx = this.next;
      const t0 = performance.now();
      const r = await this.remuxer!.produceWindow(idx, this.continuous);
      const produced = performance.now();
      if (gen !== this.gen || this.disposed) continue; // a seek moved the playhead meanwhile
      await this.appendWindow(r, gen);
      if (gen !== this.gen || this.disposed) continue;
      this.record(r, t0, produced);
      this.next = idx + 1;
      this.continuous = true;
      this.producedEnd = r.end;
      if (this.positionCheck) this.placePlayhead();
    }
  }

  /**
   * After a (re)start the playhead may sit just before the first playable time: video starts at
   * the keyframe, audio at the window's first audio block (up to ~0.25 s later). Move it there.
   */
  private placePlayhead(): void {
    const v = this.video;
    const both = intersectRanges(ranges(this.vsb), ranges(this.asb));
    const t = v.currentTime;
    if (bufferedEndAt(both, t, 0) !== null) {
      this.positionCheck = false;
    } else {
      const r = both.find((x) => x.start > t && x.start - t < 0.6);
      if (!r) return; // wait for more data
      this.positionCheck = false;
      this.nudging = true;
      v.addEventListener(
        'seeked',
        () => {
          this.nudging = false;
          this.onSeeked();
        },
        { once: true },
      );
      v.currentTime = r.start + 0.001;
    }
    if (this.startupMs === null && v.paused) {
      this.status('Starting playback…');
      v.requestVideoFrameCallback?.(() => {
        if (this.firstFrameMs === null) this.firstFrameMs = round(performance.now() - this.t0, 0);
      });
      v.play().catch(() => this.status('Press play (the browser blocked autoplay with sound).'));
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

  private async appendWindow(r: WindowResult, gen: number): Promise<void> {
    const vsb = this.vsb!;
    const asb = this.asb!;
    if (!this.initsAppended) {
      // Init segments are valid for every position, so they are appended whatever the seek generation.
      if (!(await this.append(vsb, this.remuxer!.videoInit(), null))) return;
      if (!(await this.append(asb, this.remuxer!.audioInit(), null))) return;
      this.initsAppended = true;
    }
    if (!(await this.append(vsb, r.videoSegment, gen))) return;
    if (gen !== this.gen) return; // a seek landed during the append; do not count this window as ahead
    this.appended = this.appended.filter((w) => w.end <= r.start || w.start >= r.end);
    this.appended.push({ start: r.start, end: r.end, bytes: r.videoSegment.length });
    for (const c of r.audioChunks) {
      await this.idle(asb);
      if (gen !== this.gen || this.disposed) return;
      asb.appendWindowEnd = Infinity;
      asb.appendWindowStart = c.appendStart;
      asb.appendWindowEnd = c.appendEnd;
      if (!(await this.append(asb, c.segment, gen))) return;
    }
  }

  private idle(sb: SourceBuffer): Promise<void> {
    if (!sb.updating) return Promise.resolve();
    return new Promise((resolve) => sb.addEventListener('updateend', () => resolve(), { once: true }));
  }

  /**
   * Appends one segment. Returns false, having appended nothing, when the player was disposed or a
   * seek since `gen` made the data stale (checked right before every appendBuffer call). Init
   * segments pass gen = null.
   */
  private async append(sb: SourceBuffer, data: Uint8Array<ArrayBuffer>, gen: number | null): Promise<boolean> {
    const stale = () => this.disposed || (gen !== null && gen !== this.gen);
    for (let attempt = 0; ; attempt++) {
      await this.idle(sb);
      if (stale()) return false;
      try {
        await new Promise<void>((resolve, reject) => {
          const ok = () => {
            sb.removeEventListener('error', bad);
            resolve();
          };
          const bad = () => {
            sb.removeEventListener('updateend', ok);
            reject(new PlayerError('playback', 'SourceBuffer append failed (the browser rejected the media data).'));
          };
          sb.addEventListener('updateend', ok, { once: true });
          sb.addEventListener('error', bad, { once: true });
          try {
            sb.appendBuffer(data);
          } catch (e) {
            // Thrown synchronously (QuotaExceededError, detached buffer): no event will come.
            sb.removeEventListener('updateend', ok);
            sb.removeEventListener('error', bad);
            reject(e);
          }
        });
        return true;
      } catch (e) {
        if (stale()) return false; // a seek made this data stale, or the player is gone; drop it
        if ((e as DOMException).name !== 'QuotaExceededError' || attempt > 30) throw e;
        this.quotaErrors++;
        await this.evict(attempt < 3 ? BEHIND_SEC / 2 : 2);
        await this.sleep(attempt < 3 ? 50 : 1000);
      }
    }
  }

  private async evict(behind = BEHIND_SEC): Promise<void> {
    const cur = this.video.currentTime;
    for (const sb of [this.vsb, this.asb]) {
      if (!sb) continue;
      for (const r of rangesToRemove(ranges(sb), cur, behind, AHEAD_KEEP_SEC)) {
        await this.idle(sb);
        await new Promise<void>((resolve) => {
          sb.addEventListener('updateend', () => resolve(), { once: true });
          sb.remove(r.start, r.end);
        });
      }
    }
    this.appended = this.appended.filter((w) => w.end > cur - behind && w.start < cur + AHEAD_KEEP_SEC);
  }

  private async endOfStream(): Promise<void> {
    const ms = this.ms;
    if (!ms || ms.readyState !== 'open') return;
    await this.idle(this.vsb!);
    await this.idle(this.asb!);
    if (ms.readyState === 'open' && this.next >= this.plan!.windows.length) {
      ms.endOfStream();
    }
  }

  // ------------------------------------------------------------------------------------------

  /** Everything the diagnostics panel shows, and the JSON for "Copy report". */
  report(): Record<string, unknown> {
    const v = this.video;
    const plan = this.plan;
    const q = v.getVideoPlaybackQuality?.();
    const dropped = (q?.droppedVideoFrames ?? 0) - this.qualityBase.dropped;
    const total = (q?.totalVideoFrames ?? 0) - this.qualityBase.total;
    const off = plan?.offsetSec ?? 0;
    const shift = (rs: TimeRange[]) => rs.map((r) => [round(r.start - off, 2), round(r.end - off, 2)]);
    const vb = ranges(this.vsb);
    const ab = ranges(this.asb);
    const cur = v.currentTime;
    const aheadOf = (rs: TimeRange[]) => {
      const end = bufferedEndAt(rs, cur, 0.05);
      return end === null ? 0 : round(end - cur, 1);
    };
    const hdr = this.remuxer?.hdrSei;
    return {
      generatedAt: new Date().toISOString(),
      userAgent: navigator.userAgent,
      path: PATH_NAME,
      file: { name: this.source.name, sizeBytes: this.source.src.size, via: this.source.via },
      movie: plan && {
        durationSec: round(plan.durationSec, 1),
        video: `${plan.video.codecId} ${plan.video.video?.width}x${plan.video.video?.height}, ${round(1000 / plan.frameDurationMs, 3)} fps`,
        audioIn: `${plan.audio.codecId} ${plan.audio.audio?.channels} ch ${plan.audio.audio?.samplingFrequency} Hz`,
        audioOut: 'AAC-LC stereo 192 kbps (ffmpeg.wasm, single thread)',
        windows: plan.windows.length,
        cuePoints: plan.info.cues.length,
        headerBytesRead: plan.info.bytesRead,
        mseTimelineOffsetSec: plan.offsetSec,
        colour: plan.colour,
        sps: { maxNumReorderPics: plan.sps.maxNumReorderPics, bitDepth: plan.sps.bitDepthLuma },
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
        selectToPlayingMs: this.startupMs,
        firstFrameMs: this.firstFrameMs,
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
        dtsDelayIncreases: this.remuxer?.delayIncreases ?? 0,
        ctoViolations: this.remuxer?.ctoViolations ?? 0,
        recent: this.windows.slice(-15),
      },
      seeks: this.seeks,
      playback: {
        movieTimeSec: round(this.movieTime, 2),
        paused: v.paused,
        readyState: v.readyState,
        droppedFrames: dropped,
        totalFrames: total,
        droppedPct: total ? round((dropped / total) * 100, 3) : 0,
        stalls: this.stalls.filter((s) => !s.duringSeek),
        stallsDuringSeeks: this.stalls.filter((s) => s.duringSeek).length,
        bufferedAheadSec: { video: aheadOf(vb), audio: aheadOf(ab) },
        buffered: { video: shift(vb), audio: shift(ab) },
      },
      memory: {
        peakMovieBytesInJs: this.peakJsBytes,
        videoBytesAheadInSourceBuffer: bytesAhead(this.appended, cur),
        limits: { aheadSec: AHEAD_SEC, maxAheadBytes: MAX_AHEAD_BYTES, behindSec: BEHIND_SEC },
        quotaExceededErrors: this.quotaErrors,
        jsHeapUsedBytes: (performance as unknown as { memory?: { usedJSHeapSize: number } }).memory?.usedJSHeapSize ?? null,
      },
      errors: this.errors,
    };
  }
}
