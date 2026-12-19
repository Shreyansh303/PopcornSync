// DOM-free repackaging pipeline: MKV windows in, fMP4 init/media segments out.
// Video: samples copied untouched into hvc1 fMP4. Audio: E-AC-3/AC-3 frames handed to an encoder
// (ffmpeg.wasm in the browser, the same wasm core in Node tests) that returns AAC in ADTS.
import { parseAdts } from '../lib/aac.ts';
import type { ByteSource } from '../lib/byteSource.ts';
import { readWindow } from '../lib/demux.ts';
import { type HdrSei, type HvcC, NAL, type SpsInfo, hevcCodecString, parseHdrSei, parseHvcC, parseSps, splitLengthPrefixed } from '../lib/hevc.ts';
import { type MkvInfo, type MkvTrack, MkvError, readMkvInfo } from '../lib/mkv.ts';
import { initSegment, mediaSegment } from '../lib/mp4.ts';
import { type PlannedWindow, audioAlignStep, audioChunkFrameCount, planWindows } from '../lib/planner.ts';
import { aacRun, videoRun } from '../lib/remux.ts';

export const VIDEO_TRACK_ID = 1;
export const AUDIO_TRACK_ID = 2;
export const AUDIO_BITRATE = 192_000;
export const WINDOW_TARGET_SEC = 4;
/** Audio is encoded in chunks of about this many seconds (shorter for the first chunk after a seek). */
export const AUDIO_CHUNK_SEC = 8;
export const AUDIO_FIRST_CHUNK_SEC = 3.5;
/** Source frames of the previous chunk fed again before each chunk, then trimmed by the append window. */
export const AUDIO_PREROLL_FRAMES = 16;
/**
 * The single-thread ffmpeg.wasm core corrupts its heap after ~148 exec() calls in one instance
 * (measured in Node: "memory access out of bounds" on call 148, every trial). Replace the worker
 * with a fresh one well before that.
 */
export const FFMPEG_RECYCLE_EVERY = 60;
/** An audio encode (about 8 s of audio, normally ~0.4 s) that takes longer than this counts as hung. */
export const FFMPEG_ENCODE_TIMEOUT_MS = 15_000;
/** Loading a worker includes fetching the 32 MB wasm the first time, so allow for a slow connection. */
export const FFMPEG_LOAD_TIMEOUT_MS = 120_000;
/** Refuse windows bigger than this, so one window can never blow the memory budget. */
export const MAX_WINDOW_BYTES = 150e6;

/** ffmpeg arguments for one audio chunk: decode, downmix to stereo, encode AAC-LC, write ADTS. */
export function audioEncodeArgs(inPath: string, inputFormat: 'eac3' | 'ac3', outPath: string): string[] {
  return ['-hide_banner', '-loglevel', 'error', '-f', inputFormat, '-i', inPath, '-ac', '2', '-c:a', 'aac', '-b:a', `${AUDIO_BITRATE / 1000}k`, '-f', 'adts', outPath];
}

export interface AudioEncoder {
  /** Encodes a raw elementary stream (E-AC-3 or AC-3 frames back to back) to stereo AAC-LC in ADTS. */
  encode(input: Uint8Array<ArrayBuffer>, inputFormat: 'eac3' | 'ac3'): Promise<Uint8Array>;
}

export interface MoviePlan {
  info: MkvInfo;
  video: MkvTrack;
  audio: MkvTrack;
  hvcC: HvcC;
  sps: SpsInfo;
  videoCodec: string;
  audioCodec: string;
  audioInputFormat: 'eac3' | 'ac3';
  windows: PlannedWindow[];
  /** MSE timeline = movie time + offsetSec (keeps the first decode timestamps above zero). */
  offsetSec: number;
  durationSec: number;
  frameDurationMs: number;
  /** Colour description used for the colr box (from the MKV Colour element, else the SPS VUI). */
  colour?: { primaries: number; transfer: number; matrix: number; fullRange: boolean };
  ticksPerSec: number;
  audioSamplesPerFrame: number;
}

export async function openMovie(src: ByteSource): Promise<MoviePlan> {
  const info = await readMkvInfo(src);
  const video = info.tracks.find((t) => t.type === 1);
  const audio = info.tracks.find((t) => t.type === 2);
  if (!video) throw new MkvError('No video track.');
  if (video.codecId !== 'V_MPEGH/ISO/HEVC') throw new MkvError(`Video codec ${video.codecId} is not HEVC; this spike only handles HEVC.`);
  if (!video.codecPrivate) throw new MkvError('HEVC track has no CodecPrivate (hvcC).');
  if (video.hasContentEncoding) throw new MkvError('Video track uses MKV content encoding (header stripping); not supported.');
  if (!audio) throw new MkvError('No audio track.');
  const audioInputFormat = audio.codecId === 'A_EAC3' ? 'eac3' : audio.codecId === 'A_AC3' ? 'ac3' : null;
  if (!audioInputFormat) throw new MkvError(`Audio codec ${audio.codecId} is not handled (only E-AC-3 / AC-3 in this spike).`);
  if (audio.hasContentEncoding) throw new MkvError('Audio track uses MKV content encoding; not supported.');

  const hvcC = parseHvcC(video.codecPrivate);
  const spsNal = hvcC.arrays.find((a) => a.nalType === NAL.SPS)?.nalus[0];
  if (!spsNal) throw new MkvError('hvcC has no SPS.');
  const sps = parseSps(spsNal);
  const ticksPerSec = 1e9 / info.timestampScaleNs;
  const frameDurationMs = (video.defaultDurationNs ?? 41_708_333) / 1e6;
  const reorderMs = Math.ceil(Math.max(sps.maxNumReorderPics, 1) * frameDurationMs) + 2;
  const offsetSec = Math.ceil((reorderMs + 1) / 100) / 10;

  const mkvColour = video.video?.colour;
  let colour: MoviePlan['colour'];
  const prim = mkvColour?.primaries ?? sps.colourPrimaries;
  const trc = mkvColour?.transferCharacteristics ?? sps.transferCharacteristics;
  const mat = mkvColour?.matrixCoefficients ?? sps.matrixCoeffs;
  if (prim !== undefined && trc !== undefined && mat !== undefined) {
    colour = { primaries: prim, transfer: trc, matrix: mat, fullRange: mkvColour?.range === 2 || (mkvColour?.range === undefined && !!sps.fullRange) };
  }

  const rate = audio.audio?.samplingFrequency ?? 48000;
  const audioSamplesPerFrame = Math.round(((audio.defaultDurationNs ?? 32_000_000) / 1e9) * rate);
  const windows = planWindows(info.cues, {
    videoTrack: video.number,
    duration: info.duration,
    clustersEnd: info.clustersEnd,
    targetTicks: WINDOW_TARGET_SEC * ticksPerSec,
  });
  for (const w of windows) {
    if (w.byteEnd - w.byteStart > MAX_WINDOW_BYTES) {
      throw new MkvError(`Window ${w.index} spans ${((w.byteEnd - w.byteStart) / 1e6).toFixed(0)} MB (GOP too large for the memory budget).`);
    }
  }
  return {
    info, video, audio, hvcC, sps,
    videoCodec: hevcCodecString(hvcC, 'hvc1'),
    audioCodec: 'mp4a.40.2',
    audioInputFormat,
    windows,
    offsetSec,
    durationSec: info.duration / ticksPerSec,
    frameDurationMs,
    colour,
    ticksPerSec,
    audioSamplesPerFrame,
  };
}

export interface WindowResult {
  index: number;
  /** MSE-timeline seconds covered by the video segment. */
  start: number;
  end: number;
  videoSegment: Uint8Array<ArrayBuffer>;
  audioChunks: AudioChunkResult[];
  bytesRead: number;
  readMs: number;
  parseMs: number;
  muxMs: number;
  frames: number;
  /** Movie bytes held in JS while this window was processed (read buffer + segments + pending audio). */
  inFlightBytes: number;
}

export interface AudioChunkResult {
  segment: Uint8Array<ArrayBuffer>;
  /** Append window on the MSE timeline, in seconds. */
  appendStart: number;
  appendEnd: number;
  mediaSec: number;
  encodeMs: number;
  inputBytes: number;
}

interface PendingAudio {
  time: number;
  data: Uint8Array<ArrayBuffer>;
}

export class Remuxer {
  readonly plan: MoviePlan;
  private readonly src: ByteSource;
  private readonly encoder: AudioEncoder;
  private readonly videoTimescale = 1000;
  private readonly audioRate: number;
  private seq = 1;
  private delay: number; // video timescale units
  private pending: PendingAudio[] = [];
  private preroll: PendingAudio[] = [];
  private firstChunk = true;
  private hdr: HdrSei = {};
  delayIncreases = 0;
  ctoViolations = 0;

  constructor(src: ByteSource, plan: MoviePlan, encoder: AudioEncoder) {
    this.src = src;
    this.plan = plan;
    this.encoder = encoder;
    this.audioRate = plan.audio.audio?.samplingFrequency ?? 48000;
    this.delay = Math.ceil(Math.max(plan.sps.maxNumReorderPics, 1) * plan.frameDurationMs) + 2;
  }

  /** Ticks -> video timescale units on the MSE timeline. */
  private videoTs(ticks: number): number {
    return Math.round((ticks / this.plan.ticksPerSec + this.plan.offsetSec) * this.videoTimescale);
  }

  /** Ticks -> audio samples on the MSE timeline. */
  private audioTs(ticks: number): number {
    return Math.round((ticks / this.plan.ticksPerSec + this.plan.offsetSec) * this.audioRate);
  }

  toMse(ticks: number): number {
    return ticks / this.plan.ticksPerSec + this.plan.offsetSec;
  }

  get hdrSei(): HdrSei {
    return this.hdr;
  }

  /** Video init segment. Call after the first window so in-band HDR SEI (mdcv/clli) can be included. */
  videoInit(): Uint8Array<ArrayBuffer> {
    const v = this.plan.video.video!;
    return initSegment({
      kind: 'video',
      trackId: VIDEO_TRACK_ID,
      timescale: this.videoTimescale,
      width: v.width || this.plan.sps.width,
      height: v.height || this.plan.sps.height,
      hvcC: this.plan.video.codecPrivate!,
      colour: this.plan.colour,
      mdcv: this.hdr.masteringDisplay,
      clli: this.hdr.contentLightLevel,
    });
  }

  audioInit(): Uint8Array<ArrayBuffer> {
    const freqIndex = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000].indexOf(this.audioRate);
    const asc = new Uint8Array([(2 << 3) | (freqIndex >> 1), ((freqIndex & 1) << 7) | (2 << 3)]);
    return initSegment({ kind: 'audio', trackId: AUDIO_TRACK_ID, timescale: this.audioRate, channels: 2, sampleRate: this.audioRate, asc, avgBitrate: AUDIO_BITRATE });
  }

  /** Forget audio carried over from earlier windows (after a seek). */
  resetAudio(): void {
    this.pending = [];
    this.preroll = [];
    this.firstChunk = true;
  }

  get pendingAudioBytes(): number {
    let n = 0;
    for (const p of this.pending) n += p.data.length;
    for (const p of this.preroll) n += p.data.length;
    return n;
  }

  /**
   * Reads and remuxes one window. Set continuous=false when it does not directly follow the
   * previously produced window (start, seek): audio pre-roll is dropped then.
   */
  async produceWindow(index: number, continuous: boolean): Promise<WindowResult> {
    const w = this.plan.windows[index];
    if (!continuous) this.resetAudio();
    const r = await readWindow(this.src, w, {
      videoTrack: this.plan.video.number,
      audioTrack: this.plan.audio.number,
      laceDurations: new Map([[this.plan.audio.number, (this.plan.audio.defaultDurationNs ?? 32e6) / this.plan.info.timestampScaleNs]]),
    });
    const t0 = performance.now();
    if (!this.hdr.masteringDisplay && r.video[0]) parseHdrSei(splitLengthPrefixed(r.video[0].data, this.plan.hvcC.lengthSize), this.hdr);

    const frames = r.video.map((f) => ({ pts: this.videoTs(f.time), keyframe: f.keyframe, data: f.data }));
    const endPts = this.videoTs(w.end);
    const fallback = Math.round(this.plan.frameDurationMs);
    let run = videoRun(frames, endPts, this.delay, fallback);
    if (run.neededDelay > this.delay) {
      // Deeper reordering than the SPS promised: raise the delay. The DTS step back lands on a keyframe.
      this.delay = run.neededDelay + 1;
      this.delayIncreases++;
      run = videoRun(frames, endPts, this.delay, fallback);
    }
    this.ctoViolations += run.ctoViolations;
    const videoSegment = mediaSegment(VIDEO_TRACK_ID, this.seq++, run.baseDts, run.samples, true);
    const muxMs = performance.now() - t0;

    for (const a of r.audio) this.pending.push({ time: a.time, data: a.data.slice() });
    const inFlightBytes = r.bytes + videoSegment.length + this.pendingAudioBytes;
    const last = index === this.plan.windows.length - 1;
    const audioChunks = await this.drainAudio(last);

    return {
      index,
      start: this.toMse(w.start),
      end: this.toMse(w.end),
      videoSegment,
      audioChunks,
      bytesRead: r.bytes,
      readMs: r.readMs,
      parseMs: r.parseMs,
      muxMs,
      frames: r.video.length,
      inFlightBytes,
    };
  }

  private async drainAudio(final: boolean): Promise<AudioChunkResult[]> {
    const out: AudioChunkResult[] = [];
    const spf = this.plan.audioSamplesPerFrame;
    const frameSec = spf / this.audioRate;
    for (;;) {
      const target = Math.round((this.firstChunk ? AUDIO_FIRST_CHUNK_SEC : AUDIO_CHUNK_SEC) / frameSec);
      // Split at the first time gap so each chunk is contiguous.
      let contiguous = this.pending.length;
      const frameTicks = frameSec * this.plan.ticksPerSec;
      for (let i = 1; i < this.pending.length; i++) {
        if (Math.abs(this.pending[i].time - this.pending[i - 1].time - frameTicks) > 1) {
          contiguous = i;
          break;
        }
      }
      const gap = contiguous < this.pending.length;
      const count = audioChunkFrameCount(contiguous, target, spf, final || gap);
      if (count <= 0) return out;
      const chunk = this.pending.slice(0, count);
      this.pending = this.pending.slice(count);
      out.push(await this.encodeChunk(chunk));
      if (gap) this.preroll = [];
    }
  }

  private async encodeChunk(chunk: PendingAudio[]): Promise<AudioChunkResult> {
    const spf = this.plan.audioSamplesPerFrame;
    const frameTicks = (spf / this.audioRate) * this.plan.ticksPerSec;
    // Pre-roll only if it ends right where this chunk starts.
    const pre = this.preroll.length && Math.abs(chunk[0].time - this.preroll[this.preroll.length - 1].time - frameTicks) <= 1 ? this.preroll : [];
    const input = [...pre, ...chunk];
    let size = 0;
    for (const f of input) size += f.data.length;
    const es = new Uint8Array(size);
    let o = 0;
    for (const f of input) {
      es.set(f.data, o);
      o += f.data.length;
    }
    const t0 = performance.now();
    const adts = await this.encoder.encode(es, this.plan.audioInputFormat);
    const encodeMs = performance.now() - t0;
    const aac = parseAdts(adts);
    const run = aacRun(aac.frames, this.audioTs(input[0].time));
    const segment = mediaSegment(AUDIO_TRACK_ID, this.seq++, run.baseDts, run.samples, false);
    const step = audioAlignStep(spf);
    const keep = Math.min(chunk.length - (chunk.length % step), AUDIO_PREROLL_FRAMES);
    this.preroll = chunk.slice(chunk.length - keep);
    this.firstChunk = false;
    const startTicks = chunk[0].time;
    const endTicks = chunk[chunk.length - 1].time + frameTicks;
    return {
      segment,
      appendStart: this.toMse(startTicks),
      appendEnd: this.toMse(endTicks),
      mediaSec: (endTicks - startTicks) / this.plan.ticksPerSec,
      encodeMs,
      inputBytes: size,
    };
  }
}
