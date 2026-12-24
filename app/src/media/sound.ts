// Which sound belongs to a window. Every kind of sound comes out as AAC, whose frames are 1024 samples, so
// all windows share one grid: frame k covers samples [k * 1024, (k + 1) * 1024) of the MSE timeline. A window
// is cut on it, each window's sound is encoded on it, and neighbours join without a gap or an overlap.
import type { MkvTrack } from './mkv.ts';

export const AAC_FRAME = 1024;
/** Sound fed to the decoder before the first sample that counts. TrueHD can only start every 0.1 s or so. */
const LEAD_SEC = 0.4;
/** AAC frames encoded before the first one that counts, which the append window cuts off again. */
const PRIMING_FRAMES = 4;
/** Where the wrapped sound starts, before the first sample that comes out. */
const HEADROOM_SEC = 0.5;

export interface SoundFrame {
  /** Ticks of the container. */
  time: number;
  data: Uint8Array;
}

/** 44.1 kHz and its relatives stay what they are, everything else becomes 48 kHz. */
export const outputRate = (rate: number): number => ([11025, 22050, 44100, 88200, 176400].includes(rate) ? 44100 : 48000);

/** How long a stored frame lasts, in seconds, given the frame (and for Vorbis the one before it). */
export type FrameLength = (data: Uint8Array, before?: Uint8Array) => number;

export function frameLength(t: MkvTrack): FrameLength | undefined {
  const rate = t.audio?.samplingFrequency || 48000;
  if (t.codecId.startsWith('A_PCM')) {
    const each = ((t.audio?.channels ?? 2) * (t.audio?.bitDepth ?? 16)) / 8;
    return (data) => data.length / each / rate;
  }
  if (t.codecId === 'A_VORBIS') return t.codecPrivate && vorbisLength(t.codecPrivate, rate);
  if (t.codecId === 'A_OPUS') return opusLength;
  if (t.codecId === 'A_FLAC') return (data) => flacSamples(data) / rate;
  const sec = frameSeconds(t);
  return sec ? () => sec : undefined;
}

/** From a FLAC frame's header (RFC 9639, 9.1). */
function flacSamples(p: Uint8Array): number {
  const n = p[2] >> 4;
  if (n === 1) return 192;
  if (n >= 2 && n <= 5) return 576 << (n - 2);
  if (n >= 8) return 256 << (n - 8);
  // At the end of the header, after the frame's number, which is written like a UTF-8 character.
  let at = 5;
  while ((p[at] & 0xc0) === 0x80) at++;
  return (n === 6 ? p[at] : (p[at] << 8) | p[at + 1]) + 1;
}

/** From an Opus packet's first two bytes (RFC 6716, 3.1). */
function opusLength(p: Uint8Array): number {
  const config = p[0] >> 3;
  const ms = config < 12 ? [10, 20, 40, 60][config & 3] : config < 16 ? [10, 20][config & 1] : [2.5, 5, 10, 20][config & 3];
  const code = p[0] & 3;
  return ((code === 0 ? 1 : code === 3 ? p[1] & 63 : 2) * ms) / 1000;
}

/** Vorbis has two block sizes. Which one a packet has is in its first bits, and what those mean at the very end of the setup. */
function vorbisLength(priv: Uint8Array, rate: number): FrameLength | undefined {
  // CodecPrivate: 2, the lengths of the first two of the three headers, then the headers.
  if (priv[0] !== 2) return undefined;
  let p = 1;
  const lengths = [0, 0].map(() => {
    let n = 0;
    while (priv[p] === 255) {
      n += 255;
      p++;
    }
    return n + priv[p++];
  });
  const sizes = priv[p + 28];
  const short = 1 << (sizes & 15);
  const long = 1 << (sizes >> 4);
  const setup = priv.subarray(p + lengths[0] + lengths[1]);
  // Bits run from the lowest up; read from the end: the closing 1, then the modes, 41 bits each, last one first.
  const bit = (i: number) => (setup[i >> 3] >> (i & 7)) & 1;
  const bits = (at: number, n: number) => {
    let v = 0;
    for (let i = 0; i < n; i++) v += bit(at + i) * 2 ** i;
    return v;
  };
  let end = setup.length * 8 - 1;
  while (end > 0 && !bit(end)) end--;
  const flags: number[] = [];
  let found: number[] | undefined;
  for (let at = end - 41; at >= 6 && flags.length < 64; at -= 41) {
    if (bits(at + 1, 16) || bits(at + 17, 16) || bits(at + 33, 8) > 63) break;
    flags.unshift(bit(at));
    if (bits(at - 6, 6) === flags.length - 1) found = [...flags];
  }
  if (!found) return undefined;
  const modes = found;
  const modeBits = modes.length > 1 ? Math.ceil(Math.log2(modes.length)) : 0;
  const size = (d: Uint8Array) => (modes[(d[0] >> 1) & ((1 << modeBits) - 1)] ? long : short);
  // A packet brings out the middle of the one before it up to its own.
  return (data, before) => (size(data) + size(before ?? data)) / 4 / rate;
}

function frameSeconds(t: MkvTrack): number | undefined {
  const rate = t.audio?.samplingFrequency || 48000;
  const id = t.codecId;
  // AAC with SBR is listed with either of its two rates, so the file's own figure comes first.
  if (t.defaultDurationNs) return t.defaultDurationNs / 1e9;
  if (id.startsWith('A_AAC')) return 1024 / rate;
  if (id === 'A_AC3' || id === 'A_EAC3') return 1536 / rate;
  if (id === 'A_MPEG/L3') return (rate < 32000 ? 576 : 1152) / rate;
  if (id === 'A_MPEG/L2') return 1152 / rate;
  if (id === 'A_MPEG/L1') return 384 / rate;
  if (id === 'A_ALAC' && t.codecPrivate && t.codecPrivate.length >= 24) {
    // Its codec data starts with the samples in a frame, in an MP4 after the 12 bytes of a box.
    const p = t.codecPrivate.length >= 36 ? 12 : 0;
    const n = (t.codecPrivate[p + 2] << 8) | t.codecPrivate[p + 3];
    if (n) return n / rate;
  }
  if (id === 'A_DTS') return 512 / rate;
  if (id === 'A_TRUEHD') return 1 / 1200;
  return undefined;
}

/**
 * The exact start of each frame, in seconds of container time. MKV rounds times to a millisecond, which is
 * up to 24 samples off; frames of one length that follow each other say together where they really are.
 */
export function exactTimes(frames: readonly SoundFrame[], ticksPerSec: number, length: FrameLength | undefined): number[] {
  if (!length) return frames.map((f) => f.time / ticksPerSec);
  /** Since the run's first frame, by the frames' own lengths. */
  const since: number[] = [];
  let sum = 0;
  const out: number[] = [];
  let from = 0;
  let lo = -Infinity;
  let hi = Infinity;
  const lengthAt = (i: number) => length(frames[i].data, frames[i - 1]?.data) * ticksPerSec;
  const close = (to: number) => {
    const start = (lo + hi) / 2;
    for (let i = from; i < to; i++) out.push((start + since[i]) / ticksPerSec);
  };
  for (let i = 0; i < frames.length; i++) {
    if (i > from) sum += lengthAt(i - 1);
    since.push(sum);
    const at = frames[i].time - sum;
    const nextLo = Math.max(lo, at - 0.5);
    const nextHi = Math.min(hi, at + 0.5);
    if (nextLo <= nextHi + 1e-6) {
      lo = nextLo;
      hi = nextHi;
      continue;
    }
    close(i);
    from = i;
    sum = since[i] = 0;
    lo = frames[i].time - 0.5;
    hi = frames[i].time + 0.5;
  }
  close(frames.length);
  return out;
}

export interface SoundClock {
  ticksPerSec: number;
  offsetSec: number;
  rate: number;
  length?: FrameLength;
  /** Which frames a decoder can start with, where not every one will do. */
  startsWhere?: (data: Uint8Array) => boolean;
}

/** A TrueHD frame with a "major sync". */
export const trueHdStart = (p: Uint8Array): boolean => p[4] === 0xf8 && p[5] === 0x72 && p[6] === 0x6f && (p[7] & 0xfe) === 0xba;

/** The grid line where a window's sound ends and the next one's begins. Its own frames decide it, or, without any, its end. */
export function cutAfter(own: readonly SoundFrame[], endTicks: number, last: boolean, c: SoundClock): number {
  const grid = (sec: number) => ((sec + c.offsetSec) * c.rate) / AAC_FRAME;
  if (last) return Math.ceil(grid(endTicks / c.ticksPerSec) - 1e-6);
  if (!own.length) return Math.floor(grid(endTicks / c.ticksPerSec) + 1e-6);
  const times = exactTimes(own, c.ticksPerSec, c.length);
  const n = own.length - 1;
  return Math.floor(grid(times[n] + (c.length?.(own[n].data, own[n - 1]?.data) ?? 0)) + 1e-3);
}

export interface SoundJob {
  frames: { at: number; data: Uint8Array }[];
  /** Samples (of the output rate) to leave out at the start, and how many to encode after them. */
  skip: number;
  samples: number;
  /** Grid number of the first sample encoded. */
  firstFrame: number;
}

/** What to encode so that the grid's frames [from, to) come out right. `frames` may hold more than that takes. */
export function soundJob(frames: readonly SoundFrame[], from: number, to: number, c: SoundClock): SoundJob {
  const firstFrame = Math.max(0, from - PRIMING_FRAMES);
  const first = (firstFrame * AAC_FRAME) / c.rate - c.offsetSec;
  const end = (to * AAC_FRAME) / c.rate - c.offsetSec;
  const skip = Math.round(HEADROOM_SEC * c.rate);
  const base = first - skip / c.rate;
  const times = exactTimes(frames, c.ticksPerSec, c.length);
  let heard = frames.flatMap((f, i) => (times[i] >= first - LEAD_SEC && times[i] < end + 0.05 ? [{ at: times[i] - base, data: f.data }] : []));
  // ffmpeg gives the first TrueHD frame it can use the time of the first one it was handed.
  if (c.startsWhere) heard = heard.slice(Math.max(0, heard.findIndex((f) => c.startsWhere!(f.data))));
  return {
    frames: heard,
    skip,
    samples: (to - firstFrame) * AAC_FRAME,
    firstFrame,
  };
}
