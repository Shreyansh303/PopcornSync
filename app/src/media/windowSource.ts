// Window source: given a ByteSource (a movie file) and an audio encoder, produces everything an MSE sink
// needs, with no DOM involved:
//   - a window table (keyframe-aligned windows of about 4 s, in movie seconds),
//   - the init segments (video fMP4 init, audio AAC fMP4 init),
//   - window N as fMP4 bytes: one video media segment (starts with a `moof` box) plus the AAC
//     media segments of the audio chunks finished while producing it.
//
// Call order on the host: open (or construct) -> header() -> produce(n) for any n, in any order.
// header() produces window 0 internally (the init segments carry HDR metadata read from it) and
// hands that result back on the next produce(0), so nothing is read twice.
//
// Window N's bytes depend only on the file and N, never on what was produced before: each window
// carries its own audio, primed from the previous window's last audio frames (kept from the previous
// production, or read again after a jump). So any produced window can be cached and given to anyone.
// The `continuous` argument is accepted for older callers and ignored.
import type { ByteSource } from './byteSource.ts';
import type { HdrSei } from './hevc.ts';
import { type StreamHeader, type StreamWindow, windowIndexAtSec } from './streamHeader.ts';
import { type AudioEncoder, type MoviePlan, Remuxer, type WindowResult, openMovie } from './pipeline.ts';

export type { AudioChunkResult, AudioEncoder, MoviePlan, WindowResult } from './pipeline.ts';

/** One row of the window table. Times are movie seconds (not the MSE timeline). */
export interface WindowInfo {
  index: number;
  startSec: number;
  endSec: number;
  /** Size of the byte range read from the MKV for this window. */
  sourceBytes: number;
}

export interface InitSegments {
  video: Uint8Array<ArrayBuffer>;
  audio: Uint8Array<ArrayBuffer>;
}

/** Thrown for a window index outside the table. */
export class WindowRangeError extends RangeError {
  constructor(index: number, count: number) {
    super(`Window ${index} is out of range (the movie has ${count} windows, 0 to ${count - 1}).`);
  }
}

export class WindowSource {
  readonly plan: MoviePlan;
  /** The window table, in order. It tiles the movie from 0 to `durationSec`. */
  readonly windows: readonly WindowInfo[];
  private readonly remuxer: Remuxer;
  private produced = 0;
  private primed: WindowResult | null = null;
  private readonly table: StreamWindow[];

  /** For callers that already ran `openMovie` (the player does, to check browser support first). */
  constructor(src: ByteSource, plan: MoviePlan, encoder: AudioEncoder) {
    this.plan = plan;
    this.remuxer = new Remuxer(src, plan, encoder);
    this.table = plan.windows.map((w) => ({ startSec: Math.max(0, w.start / plan.ticksPerSec), durationSec: (w.end - (w.index ? w.start : Math.max(0, w.start))) / plan.ticksPerSec, sourceBytes: w.byteEnd - w.byteStart }));
    this.windows = plan.windows.map((w) => ({
      index: w.index,
      startSec: w.start / plan.ticksPerSec,
      endSec: w.end / plan.ticksPerSec,
      sourceBytes: w.byteEnd - w.byteStart,
    }));
  }

  /** Reads the MKV header, tracks and cues and builds the window table. Throws MkvError on a file it cannot handle. */
  static async open(src: ByteSource, encoder: AudioEncoder): Promise<WindowSource> {
    return new WindowSource(src, await openMovie(src), encoder);
  }

  get durationSec(): number {
    return this.plan.durationSec;
  }

  /** MSE timeline = movie time + offsetSec. `WindowResult.start/end` and the audio append windows use the MSE timeline. */
  get offsetSec(): number {
    return this.plan.offsetSec;
  }

  get videoCodec(): string {
    return this.plan.videoCodec;
  }

  get audioCodec(): string {
    return this.plan.audioCodec;
  }

  get hdrSei(): HdrSei {
    return this.remuxer.hdrSei;
  }

  get delayIncreases(): number {
    return this.remuxer.delayIncreases;
  }

  get ctoViolations(): number {
    return this.remuxer.ctoViolations;
  }

  /** Productions that had to read the previous window again for its audio (after a jump). */
  get prerollReads(): number {
    return this.remuxer.prerollReads;
  }

  /** Index of the window containing a movie time in seconds (clamped to the table). */
  windowIndexAtSec(sec: number): number {
    return windowIndexAtSec(this.table, sec);
  }

  /**
   * The stream header: codec strings, timeline offset, duration, window table and both init
   * segments. Produces window 0 internally when nothing was produced yet.
   */
  async header(): Promise<StreamHeader> {
    if (this.produced === 0) this.primed = await this.produce(0);
    const p = this.plan;
    const v = p.video.video;
    const init = this.initSegments();
    return {
      version: 1,
      videoCodec: p.videoCodec,
      audioCodec: p.audioCodec,
      offsetSec: p.offsetSec,
      durationSec: p.durationSec,
      width: v?.width || p.setup.width,
      height: v?.height || p.setup.height,
      frameRate: 1000 / p.frameDurationMs,
      bitrate: Math.round((p.info.segmentEnd * 8) / Math.max(1, p.durationSec)),
      colour: p.colour ?? null,
      windows: this.table,
      initVideo: init.video,
      initAudio: init.audio,
    };
  }

  /**
   * The init segments. Valid for every window, but only complete once the first window has been
   * produced (in-band HDR mastering metadata is read from it), so this throws before that;
   * header() takes care of it.
   */
  initSegments(): InitSegments {
    if (this.produced === 0) throw new Error('Produce a window before asking for the init segments (they carry HDR metadata read from the first window).');
    return { video: this.remuxer.videoInit(), audio: this.remuxer.audioInit() };
  }

  /** Window N as fMP4 bytes. Throws WindowRangeError for an index outside the table. */
  async produce(index: number, _continuous?: boolean): Promise<WindowResult> {
    if (!Number.isInteger(index) || index < 0 || index >= this.windows.length) throw new WindowRangeError(index, this.windows.length);
    const primed = this.primed;
    this.primed = null;
    if (primed && index === 0) return primed;
    const r = await this.remuxer.produceWindow(index);
    this.produced++;
    return r;
  }
}
