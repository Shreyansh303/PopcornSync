// Fragmented MP4 writer: one track per init segment, moof+mdat media segments.
import type { Turn } from './mkv.ts';
import type { VideoSetup } from './videoCodecs.ts';

type Part = Uint8Array | number[];

function concat(parts: Part[]): Uint8Array<ArrayBuffer> {
  let len = 0;
  for (const p of parts) len += p.length;
  const out = new Uint8Array(len);
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

function fourcc(s: string): number[] {
  return [s.charCodeAt(0), s.charCodeAt(1), s.charCodeAt(2), s.charCodeAt(3)];
}

const u8 = (v: number): number[] => [v & 0xff];
const u16 = (v: number): number[] => [(v >> 8) & 0xff, v & 0xff];
const u24 = (v: number): number[] => [(v >> 16) & 0xff, (v >> 8) & 0xff, v & 0xff];
const u32 = (v: number): number[] => [(v >>> 24) & 0xff, (v >>> 16) & 0xff, (v >>> 8) & 0xff, v & 0xff];
const u64 = (v: number): number[] => [...u32(Math.floor(v / 2 ** 32)), ...u32(v >>> 0)];
const zeros = (n: number): number[] => new Array<number>(n).fill(0);

export function box(type: string, ...payload: Part[]): Uint8Array<ArrayBuffer> {
  const body = concat(payload);
  const out = new Uint8Array(8 + body.length);
  out.set(u32(out.length), 0);
  out.set(fourcc(type), 4);
  out.set(body, 8);
  return out;
}

function fullBox(type: string, version: number, flags: number, ...payload: Part[]): Uint8Array<ArrayBuffer> {
  return box(type, [version, ...u24(flags)], ...payload);
}

function matrix(turn?: Turn): number[] {
  const [a, b] = turn === 90 ? [0, 1] : turn === 180 ? [-1, 0] : turn === 270 ? [0, -1] : [1, 0];
  return [...[a, b, 0, -b, a, 0, 0, 0].flatMap((v) => u32(v * 0x10000)), ...u32(0x40000000)];
}

export interface VideoTrackConfig {
  kind: 'video';
  trackId: number;
  timescale: number;
  width: number;
  height: number;
  /** Degrees clockwise to show it upright. */
  turn?: Turn;
  entry: VideoSetup['entry'];
  /** The codec's own box: for HEVC and H.264 the MKV's CodecPrivate as it is. */
  config: VideoSetup['config'];
  colour?: { primaries: number; transfer: number; matrix: number; fullRange: boolean };
  /** 24-byte mastering display payload (same layout as the HEVC SEI). */
  mdcv?: Uint8Array;
  /** 4-byte content light level payload. */
  clli?: Uint8Array;
}

export interface AudioTrackConfig {
  kind: 'audio';
  trackId: number;
  timescale: number;
  channels: number;
  sampleRate: number;
  /** AudioSpecificConfig bytes. */
  asc: Uint8Array;
  avgBitrate?: number;
}

export type TrackConfig = VideoTrackConfig | AudioTrackConfig;

function videoEntry(t: VideoTrackConfig): Uint8Array {
  const extra: Uint8Array[] = [box(t.config.type, t.config.data)];
  if (t.colour) {
    extra.push(box('colr', fourcc('nclx'), u16(t.colour.primaries), u16(t.colour.transfer), u16(t.colour.matrix), u8(t.colour.fullRange ? 0x80 : 0)));
  }
  if (t.mdcv) extra.push(box('mdcv', t.mdcv));
  if (t.clli) extra.push(box('clli', t.clli));
  return box(
    t.entry,
    zeros(6), u16(1), // reserved, data_reference_index
    zeros(16), // pre_defined, reserved, pre_defined[3]
    u16(t.width), u16(t.height),
    u32(0x00480000), u32(0x00480000), // 72 dpi
    u32(0), u16(1), // reserved, frame_count
    zeros(32), // compressorname
    u16(0x0018), u16(0xffff), // depth, pre_defined = -1
    ...extra,
  );
}

function descriptor(tag: number, ...payload: Part[]): Uint8Array {
  const body = concat(payload);
  if (body.length > 127) throw new Error('descriptor too long for 1-byte length');
  return concat([[tag, body.length], body]);
}

function mp4aEntry(t: AudioTrackConfig): Uint8Array {
  const decoderSpecific = descriptor(0x05, t.asc);
  const decoderConfig = descriptor(0x04, [0x40, 0x15], u24(0), u32(t.avgBitrate ?? 0), u32(t.avgBitrate ?? 0), decoderSpecific);
  const es = descriptor(0x03, u16(0), u8(0), decoderConfig, descriptor(0x06, [0x02]));
  return box(
    'mp4a',
    zeros(6), u16(1),
    zeros(8), // reserved
    u16(t.channels), u16(16), // channelcount, samplesize
    u16(0), u16(0),
    u32(t.sampleRate * 65536 >>> 0),
    fullBox('esds', 0, 0, es),
  );
}

export function initSegment(t: TrackConfig): Uint8Array<ArrayBuffer> {
  const isVideo = t.kind === 'video';
  const ftyp = box('ftyp', fourcc('iso6'), u32(0), fourcc('iso6'), fourcc('isom'), fourcc('mp41'));
  const mvhd = fullBox('mvhd', 0, 0, u32(0), u32(0), u32(1000), u32(0), u32(0x00010000), u16(0x0100), zeros(10), matrix(), zeros(24), u32(t.trackId + 1));
  const tkhd = fullBox(
    'tkhd', 0, 3,
    u32(0), u32(0), u32(t.trackId), u32(0), u32(0), zeros(8),
    u16(0), u16(0), u16(isVideo ? 0 : 0x0100), u16(0), matrix(isVideo ? t.turn : undefined),
    u32(isVideo ? t.width * 65536 : 0), u32(isVideo ? t.height * 65536 : 0),
  );
  const mdhd = fullBox('mdhd', 0, 0, u32(0), u32(0), u32(t.timescale), u32(0), u16(0x55c4), u16(0)); // 'und'
  const hdlr = fullBox('hdlr', 0, 0, u32(0), fourcc(isVideo ? 'vide' : 'soun'), zeros(12), [...Array.from(isVideo ? 'VideoHandler' : 'SoundHandler', (c) => c.charCodeAt(0)), 0]);
  const mediaHeader = isVideo ? fullBox('vmhd', 0, 1, zeros(8)) : fullBox('smhd', 0, 0, zeros(4));
  const dinf = box('dinf', fullBox('dref', 0, 0, u32(1), fullBox('url ', 0, 1)));
  const stsd = fullBox('stsd', 0, 0, u32(1), isVideo ? videoEntry(t) : mp4aEntry(t));
  const stbl = box('stbl', stsd, fullBox('stts', 0, 0, u32(0)), fullBox('stsc', 0, 0, u32(0)), fullBox('stsz', 0, 0, u32(0), u32(0)), fullBox('stco', 0, 0, u32(0)));
  const trak = box('trak', tkhd, box('mdia', mdhd, hdlr, box('minf', mediaHeader, dinf, stbl)));
  const mvex = box('mvex', fullBox('trex', 0, 0, u32(t.trackId), u32(1), u32(0), u32(0), u32(0)));
  return concat([ftyp, box('moov', mvhd, trak, mvex)]);
}

export interface Sample {
  data: Uint8Array;
  /** In track timescale units. */
  duration: number;
  /** pts - dts, in track timescale units, >= 0. */
  cto: number;
  keyframe: boolean;
}

const SAMPLE_SYNC = 0x02000000; // sample_depends_on = 2 (no dependencies)
const SAMPLE_NON_SYNC = 0x01010000; // sample_depends_on = 1, sample_is_non_sync_sample = 1

/** Builds one moof+mdat for a run of samples starting at decode time baseDts (timescale units). */
export function mediaSegment(trackId: number, sequence: number, baseDts: number, samples: Sample[], withCto: boolean): Uint8Array<ArrayBuffer> {
  if (baseDts < 0) throw new Error(`negative decode time ${baseDts}`);
  const perSample = withCto ? 16 : 12;
  const trunFlags = 0x000001 | 0x000100 | 0x000200 | 0x000400 | (withCto ? 0x000800 : 0);
  const trunSize = 12 + 8 + perSample * samples.length;
  const tfhd = fullBox('tfhd', 0, 0x020000, u32(trackId)); // default-base-is-moof
  const tfdt = fullBox('tfdt', 1, 0, u64(baseDts));
  const mfhd = fullBox('mfhd', 0, 0, u32(sequence));
  const moofSize = 8 + mfhd.length + 8 + tfhd.length + tfdt.length + trunSize;
  let payload = 0;
  for (const s of samples) payload += s.data.length;

  const out = new Uint8Array(moofSize + 8 + payload);
  const dv = new DataView(out.buffer);
  let o = 0;
  const put = (b: Uint8Array | number[]) => {
    out.set(b, o);
    o += b.length;
  };
  put(u32(moofSize)); put(fourcc('moof'));
  put(mfhd);
  put(u32(8 + tfhd.length + tfdt.length + trunSize)); put(fourcc('traf'));
  put(tfhd);
  put(tfdt);
  put(u32(trunSize)); put(fourcc('trun')); put([withCto ? 1 : 0, ...u24(trunFlags)]);
  dv.setUint32(o, samples.length); o += 4;
  dv.setInt32(o, moofSize + 8); o += 4; // data_offset from moof start to first sample byte
  for (const s of samples) {
    dv.setUint32(o, s.duration); o += 4;
    dv.setUint32(o, s.data.length); o += 4;
    dv.setUint32(o, s.keyframe ? SAMPLE_SYNC : SAMPLE_NON_SYNC); o += 4;
    if (withCto) {
      dv.setInt32(o, s.cto); o += 4;
    }
  }
  dv.setUint32(o, 8 + payload); o += 4;
  put(fourcc('mdat'));
  for (const s of samples) put(s.data);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Reading boxes back (tests and diagnostics)

export interface BoxInfo {
  type: string;
  start: number;
  size: number;
  depth: number;
}

const CONTAINERS = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf', 'dinf']);

export function listBoxes(buf: Uint8Array, start = 0, end = buf.length, depth = 0, out: BoxInfo[] = []): BoxInfo[] {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  let p = start;
  while (p + 8 <= end) {
    const size = dv.getUint32(p);
    const type = String.fromCharCode(buf[p + 4], buf[p + 5], buf[p + 6], buf[p + 7]);
    if (size < 8 || p + size > end) break;
    out.push({ type, start: p, size, depth });
    if (CONTAINERS.has(type)) listBoxes(buf, p + 8, p + size, depth + 1, out);
    else if (type === 'stsd') listBoxes(buf, p + 16, p + size, depth + 1, out);
    else if (['hvc1', 'avc1', 'vp09', 'av01'].includes(type)) listBoxes(buf, p + 8 + 78, p + size, depth + 1, out);
    else if (type === 'mp4a') listBoxes(buf, p + 8 + 28, p + size, depth + 1, out);
    p += size;
  }
  return out;
}
