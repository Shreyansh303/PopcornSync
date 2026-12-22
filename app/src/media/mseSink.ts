// MSE sink: appends init segments and window bytes into a <video> through Media Source
// Extensions. It keeps up to AHEAD_SEC (and MAX_AHEAD_BYTES) of media ahead of the playhead,
// evicts BEHIND_SEC behind it, retries when the browser's buffer quota is hit, and notices seeks.
//
// The sink never produces data. It tells its owner when it wants more (`needsData`) and when a
// seek landed outside what is buffered (`onSeekOutsideBuffer`); the owner then produces the right
// window, from a local file or from the network, and appends it.
//
// Generations: every seek outside the buffer bumps `generation`. Capture it before producing a
// window and pass it to `appendWindow`; data from an older generation is dropped.
//
// All times are on the MSE timeline (movie time + offsetSec) unless a name says "movie".
import { PlayerError } from './errors.ts';
import { pictureOf } from './hdrPicture.ts';
import { type StreamHeader, audioMimeType, videoMimeType } from './streamHeader.ts';
import { type AppendedWindow, type TimeRange, bufferedEndAt, bytesAhead, intersectRanges, rangesToRemove, shouldProduce } from './planner.ts';

/** Seconds of media to keep produced ahead of the playhead. */
export const AHEAD_SEC = 30;
/** Cap on video bytes sitting ahead in the SourceBuffer (Chrome allows roughly 150 MB per video buffer). */
export const MAX_AHEAD_BYTES = 90e6;
/** Seconds kept behind the playhead (must exceed one GOP so removal never touches the GOP being decoded). */
export const BEHIND_SEC = 10;
/** Data further ahead than this (left over after a backwards seek) is removed. */
export const AHEAD_KEEP_SEC = AHEAD_SEC + 15;

/** One audio chunk to append: an AAC fMP4 segment placed with an append window. */
export interface SinkAudioChunk {
  segment: Uint8Array<ArrayBuffer>;
  appendStart: number;
  appendEnd: number;
}

/** What `appendWindow` needs of a produced window (a `WindowResult` fits). */
export interface SinkWindow {
  start: number;
  end: number;
  videoSegment: Uint8Array<ArrayBuffer>;
  audioChunks: SinkAudioChunk[];
}

export interface MseSinkOptions {
  /** Time origin (performance.now()) for the startup numbers in the report. */
  startedAt?: number;
  onStatus?: (s: string) => void;
  /** The video element failed, or a append was rejected. */
  onError?: (e: PlayerError) => void;
  /** A seek landed outside the buffered data: produce the window at this movie time. The generation has already changed. */
  onSeekOutsideBuffer?: (movieSec: number) => void;
  /** The playhead moved (about 4 times a second): a good moment to re-check `needsData`. */
  onTick?: () => void;
  /**
   * Whether to start playback by itself once the first data is in (default true). False when something
   * else decides when to play (sync: both sides start together).
   */
  autoplay?: () => boolean;
}

export interface SeekStat {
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

/** Buffered ranges of a SourceBuffer; empty once it has been detached. */
const ranges = (sb: SourceBuffer | null | undefined): TimeRange[] => {
  const out: TimeRange[] = [];
  try {
    const tr = sb?.buffered;
    if (!tr) return out;
    for (let i = 0; i < tr.length; i++) out.push({ start: tr.start(i), end: tr.end(i) });
  } catch {
    // SourceBuffer removed from its MediaSource (sink disposed)
  }
  return out;
};

export const round = (n: number, d = 1) => Math.round(n * 10 ** d) / 10 ** d;

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

export class MseSink {
  readonly video: HTMLVideoElement;
  private readonly o: MseSinkOptions;
  private readonly h: StreamHeader;
  private readonly t0: number;
  private ms: MediaSource | null = null;
  private objectUrl = '';
  private vsb: SourceBuffer | null = null;
  private asb: SourceBuffer | null = null;
  private disposed = false;
  private released = false;
  private gen = 0;
  private appended: AppendedWindow[] = [];
  /**
   * The small seek placePlayhead makes to the first playable time: its target and when it began. Any
   * other seek while it is set wins (see onSeeking), so a nudge can never swallow a real seek.
   */
  private nudge: { target: number; at: number; done: () => void } | null = null;
  /** Set on open and after each seek that restarts production: place the playhead once data is in. */
  private positionCheck = true;
  private inits = false;
  private lastTime = 0;

  // diagnostics
  private readonly seeks: SeekStat[] = [];
  private pendingSeek: { stat: SeekStat; t: number } | null = null;
  private readonly stalls: StallStat[] = [];
  private stallStart: { t: number; at: number; duringSeek: boolean } | null = null;
  private quotaErrors = 0;
  private startupMs: number | null = null;
  private firstFrameMs: number | null = null;
  private qualityBase = { dropped: 0, total: 0 };
  private readonly listeners: [string, EventListener][] = [];

  /** A sink needs only the stream header (not the MKV): codec strings, offset, duration and the init segments. */
  constructor(video: HTMLVideoElement, header: StreamHeader, options: MseSinkOptions = {}) {
    this.video = video;
    this.h = header;
    this.o = options;
    this.t0 = options.startedAt ?? performance.now();
  }

  /** Counter that changes on every seek outside the buffer, and when the sink stops. */
  get generation(): number {
    return this.gen;
  }

  get isDisposed(): boolean {
    return this.disposed;
  }

  /** True while `gen` is still current and the sink is running. */
  isCurrent(gen: number): boolean {
    return !this.disposed && gen === this.gen;
  }

  get initsAppended(): boolean {
    return this.inits;
  }

  /** Playhead on the MSE timeline. */
  get currentTime(): number {
    return this.video.currentTime;
  }

  /** Movie time (seconds) of the playhead. */
  get movieTime(): number {
    return Math.max(0, this.video.currentTime - this.h.offsetSec);
  }

  get startup(): { selectToPlayingMs: number | null; firstFrameMs: number | null } {
    return { selectToPlayingMs: this.startupMs, firstFrameMs: this.firstFrameMs };
  }

  /** Attaches a new MediaSource to the video element and adds the two SourceBuffers. */
  async open(): Promise<void> {
    const ms = new MediaSource();
    this.ms = ms;
    this.objectUrl = URL.createObjectURL(ms);
    await new Promise<void>((resolve) => {
      ms.addEventListener('sourceopen', () => resolve(), { once: true });
      this.video.src = this.objectUrl;
    });
    ms.duration = this.h.offsetSec + this.h.durationSec;
    this.vsb = ms.addSourceBuffer(videoMimeType(this.h));
    this.asb = ms.addSourceBuffer(audioMimeType(this.h));
    this.vsb.mode = 'segments';
    this.asb.mode = 'segments';
    this.attachEvents();
  }

  /** Appends the init segments from the header (once; they are valid for every position). */
  async appendInit(): Promise<void> {
    if (this.inits) return;
    if (!(await this.append(this.vsb!, pictureOf(this.video)?.init(this.h) ?? this.h.initVideo, null))) return;
    if (!(await this.append(this.asb!, this.h.initAudio, null))) return;
    this.inits = true;
  }

  /**
   * Appends one window: its video segment, then its audio chunks. Returns early (data dropped)
   * if `gen` went stale or the sink was disposed; check `isCurrent(gen)` afterwards.
   */
  async appendWindow(r: SinkWindow, gen: number): Promise<void> {
    const vsb = this.vsb!;
    const asb = this.asb!;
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

  /** After a window was appended and is still current: place the playhead and start playback when needed. */
  windowAppended(): void {
    if (this.positionCheck) this.placePlayhead();
  }

  /** Whether more data should be produced now. `producedEnd` is the MSE time the last produced window ends at. */
  needsData(producedEnd: number): boolean {
    return shouldProduce({
      current: this.video.currentTime,
      producedEnd,
      aheadSec: AHEAD_SEC,
      bytesAhead: bytesAhead(this.appended, this.video.currentTime, producedEnd),
      maxBytesAhead: MAX_AHEAD_BYTES,
    });
  }

  /** Moves the playhead to a movie time in seconds (clamped to the movie). */
  seekTo(movieSec: number): void {
    const t = Math.min(Math.max(0, movieSec), this.h.durationSec - 0.5) + this.h.offsetSec;
    this.endNudge(); // this seek replaces a nudge still in flight
    this.video.currentTime = t;
  }

  /** Removes data far behind and far ahead of the playhead. `behind` is shortened when the browser's quota is hit. */
  async evict(behind = BEHIND_SEC): Promise<void> {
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

  /** Ends the stream once everything is produced. `stillComplete` is re-checked after waiting for the buffers. */
  async endOfStream(stillComplete: () => boolean): Promise<void> {
    const ms = this.ms;
    if (!ms || ms.readyState !== 'open') return;
    await this.idle(this.vsb!);
    await this.idle(this.asb!);
    if (ms.readyState === 'open' && stillComplete()) ms.endOfStream();
  }

  /** remove() reopens an ended MediaSource, so ask for its state rather than remembering the call. */
  get isOpen(): boolean {
    return this.ms?.readyState === 'open';
  }

  /** Stops accepting data and invalidates the generation, without touching the element (after a failure). */
  halt(): void {
    this.disposed = true;
    this.gen++;
  }

  dispose(): void {
    if (this.released) return;
    this.released = true;
    this.halt();
    for (const [type, fn] of this.listeners) this.video.removeEventListener(type, fn);
    if (this.objectUrl) {
      // Leave the element alone if a newer sink has already attached its own MediaSource.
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
    this.o.onStatus?.(s);
  }

  private on(type: string, fn: EventListener): void {
    this.video.addEventListener(type, fn);
    this.listeners.push([type, fn]);
  }

  private attachEvents(): void {
    const v = this.video;
    this.on('seeking', () => this.onSeeking());
    this.on('seeked', () => {
      if (!this.nudge) this.onSeeked();
    });
    this.on('playing', () => {
      if (this.startupMs === null) this.startupMs = round(performance.now() - this.t0, 0);
      if (this.pendingSeek && !this.nudge) {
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
      this.o.onTick?.();
    });
    this.on('error', () => {
      const me = v.error;
      this.o.onError?.(new PlayerError('playback', `Video element error ${me?.code ?? '?'}: ${me?.message || 'decode failed'}`));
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
    if (!this.vsb || !this.asb) return;
    const t = this.video.currentTime;
    const both = intersectRanges(ranges(this.vsb), ranges(this.asb));
    const buffered = bufferedEndAt(both, t, 0.05) !== null;
    if (this.nudge) {
      // The nudge's own seek: nothing to do. Anything else (a seek set directly on the element, while
      // the nudge was in flight) is a real seek and wins; a nudge older than 2 s is over in any case.
      if (Math.abs(t - this.nudge.target) < 1e-3 && performance.now() - this.nudge.at < 2000) return;
      this.endNudge();
    }
    const stat: SeekStat = { fromSec: round(this.lastTime), toSec: round(t - this.h.offsetSec), buffered };
    this.seeks.push(stat);
    if (this.seeks.length > 50) this.seeks.shift();
    this.pendingSeek = { stat, t: performance.now() };
    if (buffered) return;
    this.gen++;
    this.positionCheck = true;
    this.o.onSeekOutsideBuffer?.(t - this.h.offsetSec);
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
      const target = r.start + 0.001;
      const done = () => {
        if (this.nudge?.done !== done) return;
        this.nudge = null;
        this.onSeeked();
      };
      this.nudge = { target, at: performance.now(), done };
      v.addEventListener('seeked', done, { once: true });
      v.currentTime = target;
    }
    if (this.startupMs === null && v.paused) {
      if (this.o.autoplay?.() === false) {
        this.status('Ready.');
        return;
      }
      this.status('Starting playback…');
      v.requestVideoFrameCallback?.(() => {
        if (this.firstFrameMs === null) this.firstFrameMs = round(performance.now() - this.t0, 0);
      });
      v.play().catch(() => this.status('Press play (the browser blocked autoplay with sound).'));
    }
  }

  /** Drops a nudge that another seek replaced (its seeked listener goes too). */
  private endNudge(): void {
    const n = this.nudge;
    if (!n) return;
    this.nudge = null;
    this.video.removeEventListener('seeked', n.done);
  }

  private idle(sb: SourceBuffer): Promise<void> {
    if (!sb.updating) return Promise.resolve();
    return new Promise((resolve) => sb.addEventListener('updateend', () => resolve(), { once: true }));
  }

  /**
   * Appends one segment. Returns false, having appended nothing, when the sink was disposed or a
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
        if (stale()) return false; // a seek made this data stale, or the sink is gone; drop it
        if ((e as DOMException).name !== 'QuotaExceededError' || attempt > 30) throw e;
        this.quotaErrors++;
        await this.evict(attempt < 3 ? BEHIND_SEC / 2 : 2);
        await sleep(attempt < 3 ? 50 : 1000);
      }
    }
  }

  // ------------------------------------------------------------------------------------------

  /** Playback-side numbers for the diagnostics panel. */
  report() {
    const v = this.video;
    const q = v.getVideoPlaybackQuality?.();
    const dropped = (q?.droppedVideoFrames ?? 0) - this.qualityBase.dropped;
    const total = (q?.totalVideoFrames ?? 0) - this.qualityBase.total;
    const off = this.h.offsetSec;
    const shift = (rs: TimeRange[]) => rs.map((r) => [round(r.start - off, 2), round(r.end - off, 2)]);
    const vb = ranges(this.vsb);
    const ab = ranges(this.asb);
    const cur = v.currentTime;
    const aheadOf = (rs: TimeRange[]) => {
      const end = bufferedEndAt(rs, cur, 0.05);
      return end === null ? 0 : round(end - cur, 1);
    };
    return {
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
      videoBytesAheadInSourceBuffer: bytesAhead(this.appended, cur),
      quotaExceededErrors: this.quotaErrors,
    };
  }
}
