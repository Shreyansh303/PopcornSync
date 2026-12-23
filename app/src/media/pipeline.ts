// DOM-free repackaging pipeline: windows of a movie file in, fMP4 init/media segments out.
// Video: samples copied untouched. Audio: whatever the file has goes to an encoder (ffmpeg.wasm in the
// browser, the same wasm core in Node tests) that returns stereo AAC in ADTS.
import { AAC_SAMPLE_RATES, parseAdts } from './aac.ts';
import { wrapAudio } from './audioWrap.ts';
import type { ByteSource } from './byteSource.ts';
import { type Container, type MakeConverter, openContainer } from './container.ts';
import { type HdrSei, type HvcC, NAL, type SpsInfo, hevcCodecString, parseHdrSei, parseHvcC, parseSps, splitLengthPrefixed, withoutRepeatedSets } from './hevc.ts';
import { type MkvTrack, MkvError } from './mkv.ts';
import { initSegment, mediaSegment } from './mp4.ts';
import type { PlannedWindow } from './planner.ts';
import { aacRun, videoRun } from './remux.ts';
import { AAC_FRAME, type SoundClock, type SoundFrame, cutAfter, frameLength, outputRate, soundJob, trueHdStart } from './sound.ts';
import { VIDEO_CODECS, type VideoSetup, av1Setup, avcSetup, vp9Setup } from './videoCodecs.ts';

export const VIDEO_TRACK_ID = 1;
export const AUDIO_TRACK_ID = 2;
export const AUDIO_BITRATE = 192_000;
export const WINDOW_TARGET_SEC = 4;
/** mfhd sequence numbers: window N's video segment is N * SEQ_PER_WINDOW + 1, its audio chunks follow. */
const SEQ_PER_WINDOW = 512;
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

export interface AudioJob {
  /** A little Matroska file with the sound (audioWrap.ts). */
  input: Uint8Array<ArrayBuffer>;
  rate: number;
  /** Samples to leave out at the start, and how many to encode after them. Where there is no sound, silence. */
  skip: number;
  samples: number;
  /** The decoder needs telling to leave DTS's lossless extension alone: it takes long and stereo AAC doesn't show it. */
  dts?: boolean;
}

/** ffmpeg arguments for one window's sound: decode, place by time, downmix to stereo, encode AAC-LC, write ADTS. */
export function audioEncodeArgs(inPath: string, job: Omit<AudioJob, 'input'>, outPath: string): string[] {
  const place = `aresample=${job.rate}:async=1:min_hard_comp=0.02:first_pts=0,atrim=start_sample=${job.skip},asetpts=N/SR/TB,apad=whole_len=${job.samples},atrim=end_sample=${job.samples}`;
  return ['-hide_banner', '-loglevel', 'error', '-copyts', ...(job.dts ? ['-core_only', '1'] : []), '-f', 'matroska', '-i', inPath, '-af', place, '-ac', '2', '-c:a', 'aac', '-b:a', `${AUDIO_BITRATE / 1000}k`, '-f', 'adts', outPath];
}

export interface AudioEncoder<Job = AudioJob> {
  /** Encodes a window's sound to stereo AAC-LC in ADTS. */
  encode(job: Job): Promise<Uint8Array>;
}

export interface MoviePlan {
  container: Container;
  info: Container['info'];
  video: MkvTrack;
  /** The one chosen, else the first marked as the default one, else the first. Null: a silent movie. */
  audio: MkvTrack | null;
  setup: VideoSetup;
  /** HEVC only. */
  hvcC?: HvcC;
  sps?: SpsInfo;
  videoCodec: string;
  audioCodec: string;
  windows: PlannedWindow[];
  /** MSE timeline = movie time + offsetSec (keeps the first decode timestamps above zero). */
  offsetSec: number;
  durationSec: number;
  frameDurationMs: number;
  /** How long before it is shown a frame may have to be decoded. */
  reorderMs: number;
  /** Colour description used for the colr box (from the file, else from the video itself). */
  colour?: { primaries: number; transfer: number; matrix: number; fullRange: boolean };
  ticksPerSec: number;
  /** Sample rate of the sound that comes out. */
  audioRate: number;
}

/** The size as it is shown: a phone's upright video is stored lying down. */
export function shownSize(video: MkvTrack | undefined, setup?: VideoSetup): { width: number; height: number } {
  const v = video?.video;
  const [width, height] = [v?.width || setup?.width || 0, v?.height || setup?.height || 0];
  return v?.turn === 90 || v?.turn === 270 ? { width: height, height: width } : { width, height };
}

/** Sound the encoder can read. */
export const isKnownAudio = (id: string): boolean => /^A_(?:AAC|AC3|EAC3|DTS|TRUEHD|MLP|FLAC|OPUS|VORBIS|ALAC|MPEG\/L[123]|PCM\/(?:INT\/(?:LIT|BIG)|FLOAT\/IEEE)|MS\/ACM)(?:$|[/])/.test(id);

export const isUsableAudio = (t: MkvTrack): boolean => t.type === 2 && isKnownAudio(t.codecId) && !t.hasContentEncoding && !t.encrypted;

/** `sound`: the track chosen by hand, if any. */
export function chooseTracks(tracks: readonly MkvTrack[], sound?: number): { video?: MkvTrack; audio?: MkvTrack } {
  // A cover picture is stored as a video track, too.
  const videos = tracks.filter((t) => t.type === 1);
  const video = videos.find((t) => VIDEO_CODECS.includes(t.codecId)) ?? videos[0];
  const sounds = tracks.filter((t) => t.type === 2);
  const usable = sounds.filter(isUsableAudio);
  return { video, audio: usable.find((t) => t.number === sound) ?? usable.find((t) => t.isDefault) ?? usable[0] ?? sounds[0] };
}

export async function openMovie(src: ByteSource, convert?: MakeConverter, sound?: number): Promise<MoviePlan> {
  const container = await openContainer(src, convert);
  const { ticksPerSec } = container;
  const { video, audio = null } = chooseTracks(container.tracks, sound);
  if (!video) throw new MkvError('No video track.');
  if (!VIDEO_CODECS.includes(video.codecId)) throw new MkvError(`Chrome has no decoder for this video (${video.codecId}).`);
  if (video.encrypted || audio?.encrypted) throw new MkvError('This file is copy protected.');
  if (video.hasContentEncoding) throw new MkvError('Video track uses MKV content encoding; not supported.');
  if (audio && !isKnownAudio(audio.codecId)) throw new MkvError(`Audio codec ${audio.codecId} is not known.`);
  if (audio?.hasContentEncoding) throw new MkvError('Audio track uses MKV content encoding; not supported.');

  const windows = container.windows(video, audio, WINDOW_TARGET_SEC);
  if (!windows.length) throw new MkvError('No keyframes found.');
  for (const w of windows) {
    if (w.byteEnd - w.byteStart > MAX_WINDOW_BYTES) {
      throw new MkvError(`Window ${w.index} spans ${((w.byteEnd - w.byteStart) / 1e6).toFixed(0)} MB (GOP too large for the memory budget).`);
    }
  }

  const frameDurationMs = (video.defaultDurationNs || 41_708_333) / 1e6;
  const said = video.video?.colour;
  const ofFile = said?.primaries !== undefined && said.transferCharacteristics !== undefined && said.matrixCoefficients !== undefined
    ? { primaries: said.primaries, transfer: said.transferCharacteristics, matrix: said.matrixCoefficients, fullRange: said.range === 2 }
    : undefined;
  const size = { width: video.video?.width ?? 0, height: video.video?.height ?? 0 };
  let setup: VideoSetup;
  let hvcC: HvcC | undefined;
  let sps: SpsInfo | undefined;
  if (video.codecId === 'V_VP9') {
    const first = await container.read(src, windows[0], video, null);
    setup = vp9Setup(first.video[0].data, size, 1000 / frameDurationMs, ofFile);
  } else {
    if (!video.codecPrivate) throw new MkvError(`The video track (${video.codecId}) has no codec data.`);
    if (video.codecId === 'V_MPEG4/ISO/AVC') setup = avcSetup(video.codecPrivate);
    else if (video.codecId === 'V_AV1') setup = av1Setup(video.codecPrivate, size, ofFile);
    else {
      hvcC = parseHvcC(video.codecPrivate);
      const spsNal = hvcC.arrays.find((a) => a.nalType === NAL.SPS)?.nalus[0];
      if (!spsNal) throw new MkvError('hvcC has no SPS.');
      sps = parseSps(spsNal);
      const own = sps.colourPrimaries !== undefined && sps.transferCharacteristics !== undefined && sps.matrixCoeffs !== undefined
        ? { primaries: sps.colourPrimaries, transfer: sps.transferCharacteristics, matrix: sps.matrixCoeffs, fullRange: !!sps.fullRange }
        : undefined;
      setup = { entry: 'hvc1', config: { type: 'hvcC', data: video.codecPrivate }, codec: hevcCodecString(hvcC, 'hvc1'), width: sps.width, height: sps.height, colour: own, reorder: sps.maxNumReorderPics };
    }
  }
  // Each part from the file where it says it, else from the video itself.
  const primaries = said?.primaries ?? setup.colour?.primaries;
  const transfer = said?.transferCharacteristics ?? setup.colour?.transfer;
  const matrix = said?.matrixCoefficients ?? setup.colour?.matrix;
  const colour = primaries !== undefined && transfer !== undefined && matrix !== undefined
    ? { primaries, transfer, matrix, fullRange: said?.range === 2 || (said?.range === undefined && !!setup.colour?.fullRange) }
    : undefined;

  const reorderMs = Math.max(frameDurationMs, container.reorderMs?.(video) ?? setup.reorder * frameDurationMs);
  // A film cut without being encoded again starts before its own beginning, at the last keyframe.
  const earlyMs = Math.max(0, (-windows[0].start / ticksPerSec) * 1000);
  // Tenths of a second, so that the sound's grid starts on a whole sample.
  const offsetSec = Math.ceil((Math.ceil(reorderMs) + 3 + earlyMs) / 100) / 10;
  return {
    container,
    info: container.info,
    video, audio, setup, hvcC, sps,
    videoCodec: setup.codec,
    audioCodec: 'mp4a.40.2',
    windows,
    offsetSec,
    durationSec: container.duration / ticksPerSec,
    frameDurationMs,
    reorderMs,
    colour,
    ticksPerSec,
    audioRate: outputRate(audio?.audio?.samplingFrequency ?? 48000),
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

export class Remuxer {
  readonly plan: MoviePlan;
  private readonly src: ByteSource;
  private readonly encoder: AudioEncoder;
  private readonly videoTimescale = 1000;
  private readonly clock: SoundClock;
  private readonly delay: number; // video timescale units (raised for one window when it needs more)
  /** The audio frames of the window produced last: the next window primes from them without reading again. */
  private lastAudio: { index: number; frames: SoundFrame[] } | null = null;
  private hdr: HdrSei = {};
  delayIncreases = 0;
  ctoViolations = 0;
  /** Windows whose previous window was read again for its audio (productions after a jump). */
  prerollReads = 0;

  constructor(src: ByteSource, plan: MoviePlan, encoder: AudioEncoder) {
    this.src = src;
    this.plan = plan;
    this.encoder = encoder;
    this.clock = { ticksPerSec: plan.ticksPerSec, offsetSec: plan.offsetSec, rate: plan.audioRate, length: plan.audio ? frameLength(plan.audio) : undefined, startsWhere: plan.audio?.codecId === 'A_TRUEHD' ? trueHdStart : undefined };
    this.delay = Math.ceil(plan.reorderMs) + 2;
  }

  /** Ticks -> video timescale units on the MSE timeline. */
  private videoTs(ticks: number): number {
    return Math.round((ticks / this.plan.ticksPerSec + this.plan.offsetSec) * this.videoTimescale);
  }

  toMse(ticks: number): number {
    return ticks / this.plan.ticksPerSec + this.plan.offsetSec;
  }

  get hdrSei(): HdrSei {
    return this.hdr;
  }

  /** Video init segment. Call after the first window so in-band HDR SEI (mdcv/clli) can be included. */
  videoInit(): Uint8Array<ArrayBuffer> {
    const { setup } = this.plan;
    const v = this.plan.video.video;
    return initSegment({
      kind: 'video',
      trackId: VIDEO_TRACK_ID,
      timescale: this.videoTimescale,
      width: v?.width || setup.width,
      height: v?.height || setup.height,
      turn: v?.turn,
      entry: setup.entry,
      config: setup.config,
      colour: this.plan.colour,
      mdcv: this.hdr.masteringDisplay,
      clli: this.hdr.contentLightLevel,
    });
  }

  audioInit(): Uint8Array<ArrayBuffer> {
    const rate = this.plan.audioRate;
    const freqIndex = AAC_SAMPLE_RATES.indexOf(rate);
    const asc = new Uint8Array([(2 << 3) | (freqIndex >> 1), ((freqIndex & 1) << 7) | (2 << 3)]);
    return initSegment({ kind: 'audio', trackId: AUDIO_TRACK_ID, timescale: rate, channels: 2, sampleRate: rate, asc, avgBitrate: AUDIO_BITRATE });
  }

  /** Kept for callers of the old API: a window's output no longer depends on what was produced before. */
  resetAudio(): void {}

  private read(w: PlannedWindow) {
    return this.plan.container.read(this.src, w, this.plan.video, this.plan.audio);
  }

  /**
   * Reads and remuxes one window. The output depends only on the file and the index, never on what
   * was produced before (`continuous` is ignored): the window carries its own audio (see sound.ts),
   * primed from the previous window's last audio frames, which are kept from the previous production
   * or read again after a jump.
   */
  async produceWindow(index: number, _continuous?: boolean): Promise<WindowResult> {
    const w = this.plan.windows[index];
    const r = await this.read(w);
    const t0 = performance.now();
    const { hvcC } = this.plan;
    if (hvcC && !this.hdr.masteringDisplay && r.video[0]) parseHdrSei(splitLengthPrefixed(r.video[0].data, hvcC.lengthSize), this.hdr);
    const sets = hvcC?.arrays.flatMap((a) => a.nalus) ?? [];
    const frames = r.video.map((f) => ({ pts: this.videoTs(f.time), keyframe: f.keyframe, data: hvcC && f.keyframe ? withoutRepeatedSets(f.data, sets, hvcC.lengthSize) : f.data }));
    const endPts = this.videoTs(w.end);
    const fallback = Math.round(this.plan.frameDurationMs);
    let run = videoRun(frames, endPts, this.delay, fallback);
    if (run.neededDelay > this.delay) {
      // Deeper reordering than the SPS promised: a larger delay for this window (the DTS step back lands on its keyframe).
      this.delayIncreases++;
      run = videoRun(frames, endPts, run.neededDelay + 1, fallback);
    }
    this.ctoViolations += run.ctoViolations;
    const seq = (index * SEQ_PER_WINDOW + 1) >>> 0;
    const videoSegment = mediaSegment(VIDEO_TRACK_ID, seq, run.baseDts, run.samples, true);
    const muxMs = performance.now() - t0;

    const own: SoundFrame[] = r.audio.map((a) => ({ time: a.time, data: a.data.slice() }));
    let prev: SoundFrame[] = [];
    if (index > 0) {
      if (this.lastAudio?.index === index - 1) prev = this.lastAudio.frames;
      else {
        this.prerollReads++;
        const p = await this.read(this.plan.windows[index - 1]);
        prev = p.audio.map((a) => ({ time: a.time, data: a.data.slice() }));
      }
    }
    this.lastAudio = { index, frames: own };
    const last = index === this.plan.windows.length - 1;
    const from = index ? cutAfter(prev, this.plan.windows[index - 1].end, false, this.clock) : Math.floor(((w.start / this.plan.ticksPerSec + this.plan.offsetSec) * this.clock.rate) / AAC_FRAME);
    const to = cutAfter(own, w.end, last, this.clock);
    let inFlightBytes = r.bytes + videoSegment.length;
    for (const f of [...prev, ...own]) inFlightBytes += f.data.length;
    const audioChunks = to > from ? [await this.encodeSound([...prev, ...own], from, to, seq + 1)] : [];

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

  /** The sound of the grid's frames [from, to), with a few before them that the append window cuts off. */
  private async encodeSound(frames: SoundFrame[], from: number, to: number, seq: number): Promise<AudioChunkResult> {
    const { audio } = this.plan;
    const { rate } = this.clock;
    const job = soundJob(frames, from, to, this.clock);
    const format = audio && job.frames.length
      ? { codecId: audio.codecId, codecPrivate: audio.codecPrivate, sampleRate: audio.audio?.samplingFrequency ?? 48000, channels: audio.audio?.channels ?? 2, bitDepth: audio.audio?.bitDepth }
      : { codecId: 'A_PCM/INT/LIT', sampleRate: rate, channels: 1, bitDepth: 16 };
    // No sound here: a moment of silence, and the encoder makes it as long as it has to be.
    const input = wrapAudio(format, job.frames.length ? job.frames : [{ at: 0, data: new Uint8Array(256) }]);
    const t0 = performance.now();
    const adts = await this.encoder.encode({ input, rate, skip: job.skip, samples: job.samples, dts: format.codecId.startsWith('A_DTS') });
    const encodeMs = performance.now() - t0;
    const aac = parseAdts(adts);
    // The encoder's first frame is its own run-up, and what it adds at the end is past the window.
    const run = aacRun(aac.frames.slice(0, to - job.firstFrame + 1), job.firstFrame * AAC_FRAME);
    return {
      segment: mediaSegment(AUDIO_TRACK_ID, seq >>> 0, run.baseDts, run.samples, false),
      appendStart: (from * AAC_FRAME) / rate,
      appendEnd: (to * AAC_FRAME) / rate,
      mediaSec: ((to - from) * AAC_FRAME) / rate,
      encodeMs,
      inputBytes: input.length,
    };
  }
}
