// Reads MP4, M4V and MOV files: the list of samples (from `moov`, or from the fragments of a fragmented
// file) and what each track is. The codecs get their Matroska names, so the rest of the player knows one set.
import type { ByteSource } from './byteSource.ts';
import type { Turn } from './mkv.ts';
import type { Colour } from './videoCodecs.ts';

export class Mp4Error extends Error {}

export interface Mp4Track {
  id: number;
  kind: 'video' | 'audio' | 'text';
  name?: string;
  /** The Matroska name of the codec, or the MP4's own four letters where there is none. */
  codecId: string;
  codecPrivate?: Uint8Array;
  enabled: boolean;
  language?: string;
  encrypted: boolean;
  video?: { width: number; height: number; colour?: Colour; turn?: Turn };
  dolbyVision?: { profile: number; compatibility: number };
  audio?: { samplingFrequency: number; channels: number; bitDepth?: number };
  samples: Mp4Samples;
}

/** In the order they are stored to be decoded. Times are movie time in microseconds. */
export interface Mp4Samples {
  count: number;
  offset: Float64Array;
  size: Uint32Array;
  time: Float64Array;
  sync: Uint8Array;
}

export interface Mp4Info {
  /** Seconds. */
  duration: number;
  tracks: Mp4Track[];
}

const MAX_MOOV = 256 * 1024 * 1024;
/** More than any film has; a damaged count must not fill the memory. */
const MAX_SAMPLES = 20e6;
const US = 1e6;

interface Box {
  type: string;
  /** The content, without the box's own header. */
  start: number;
  end: number;
}

const view = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
const name4 = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);

function boxes(b: Uint8Array, start = 0, end = b.length): Box[] {
  const dv = view(b);
  const out: Box[] = [];
  for (let p = start; p + 8 <= end; ) {
    let size = dv.getUint32(p);
    let head = 8;
    if (size === 1 && p + 16 <= end) {
      size = dv.getUint32(p + 8) * 2 ** 32 + dv.getUint32(p + 12);
      head = 16;
    } else if (size === 0) size = end - p;
    if (size < head || p + size > end) break;
    out.push({ type: name4(b, p + 4), start: p + head, end: p + size });
    p += size;
  }
  return out;
}

const find = (b: Uint8Array, within: Box, ...path: string[]): Box | undefined => {
  let at: Box | undefined = within;
  for (const type of path) at = at && boxes(b, at.start, at.end).find((x) => x.type === type);
  return at;
};

/** A phone stores the picture as its sensor lies, and says how to turn it. */
function turnOf(dv: DataView, tkhd: Box): Turn | undefined {
  const at = tkhd.start + (dv.getUint8(tkhd.start) === 1 ? 52 : 40);
  if (at + 8 > tkhd.end) return undefined;
  const [a, b] = [dv.getInt32(at), dv.getInt32(at + 4)];
  if (Math.abs(b) > Math.abs(a)) return b > 0 ? 90 : 270;
  return a < 0 && dv.getInt32(at + 16) < 0 ? 180 : undefined; // only one of them: mirrored, not turned
}

/** The track's title, where one was given (`udta`, `name`). */
function nameOf(b: Uint8Array, trak: Box): string | undefined {
  const box = find(b, trak, 'udta', 'name');
  return box && box.end > box.start ? new TextDecoder().decode(b.subarray(box.start, box.end)) : undefined;
}

// Sample descriptions ------------------------------------------------------------------------------

function colourOf(b: Uint8Array, box: Box | undefined): Colour | undefined {
  if (!box || box.end - box.start < 10) return undefined;
  const kind = name4(b, box.start);
  if (kind !== 'nclx' && kind !== 'nclc') return undefined;
  const dv = view(b);
  const c = { primaries: dv.getUint16(box.start + 4), transfer: dv.getUint16(box.start + 6), matrix: dv.getUint16(box.start + 8), fullRange: kind === 'nclx' && (b[box.start + 10] & 0x80) !== 0 };
  return c.primaries === 2 && c.transfer === 2 && c.matrix === 2 ? undefined : c;
}

/** The kind of stream and its own data, from an `esds` box. */
function readEsds(b: Uint8Array, box: Box): { type: number; data?: Uint8Array } | undefined {
  let p = box.start + 4;
  let type = -1;
  while (p < box.end) {
    const tag = b[p++];
    let len = 0;
    for (let i = 0; i < 4 && p < box.end; i++) {
      const c = b[p++];
      len = len * 128 + (c & 127);
      if (!(c & 128)) break;
    }
    if (tag === 3) {
      const flags = b[p + 2];
      p += 3 + (flags & 0x80 ? 2 : 0);
      if (flags & 0x40) p += 1 + b[p];
      if (flags & 0x20) p += 2;
    } else if (tag === 4) {
      type = b[p];
      p += 13;
    } else if (tag === 5) return { type, data: b.slice(p, Math.min(box.end, p + len)) };
    else p += len;
  }
  return type < 0 ? undefined : { type };
}

const ESDS_AUDIO: Record<number, string> = { 0x40: 'A_AAC', 0x66: 'A_AAC', 0x67: 'A_AAC', 0x68: 'A_AAC', 0x69: 'A_MPEG/L3', 0x6b: 'A_MPEG/L3', 0xa5: 'A_AC3', 0xa6: 'A_EAC3', 0xa9: 'A_DTS', 0xdd: 'A_VORBIS' };

function opusHead(b: Uint8Array): Uint8Array {
  const dv = view(b);
  const out = new Uint8Array(19 + (b[10] ? b.length - 11 : 0));
  const o = view(out);
  out.set([...'OpusHead'].map((c) => c.charCodeAt(0)));
  out[8] = 1;
  out[9] = b[1];
  o.setUint16(10, dv.getUint16(2), true);
  o.setUint32(12, dv.getUint32(4), true);
  o.setInt16(16, dv.getInt16(8), true);
  out[18] = b[10];
  if (b[10]) out.set(b.subarray(11), 19);
  return out;
}

type Described = Pick<Mp4Track, 'codecId' | 'codecPrivate' | 'encrypted' | 'video' | 'dolbyVision' | 'audio'> & {
  /** PCM: bytes for one moment of sound. Its samples are far too many to list one by one. */
  pcmFrame?: number;
};

function describeVideo(b: Uint8Array, entry: Box): Described {
  const dv = view(b);
  const kids = boxes(b, entry.start + 78, entry.end);
  const kid = (t: string) => kids.find((k) => k.type === t);
  const data = (t: string) => {
    const k = kid(t);
    return k && b.slice(k.start, k.end);
  };
  const codecs: [string, string][] = [['avcC', 'V_MPEG4/ISO/AVC'], ['hvcC', 'V_MPEGH/ISO/HEVC'], ['av1C', 'V_AV1'], ['vpcC', 'V_VP9'], ['esds', 'V_MPEG4/ISO/ASP']];
  const known = codecs.find(([t]) => kid(t));
  const dvc = data('dvcC') ?? data('dvvC');
  return {
    codecId: known && (known[0] !== 'vpcC' || entry.type === 'vp09') ? known[1] : entry.type,
    codecPrivate: known && data(known[0]),
    encrypted: entry.type === 'encv',
    video: { width: dv.getUint16(entry.start + 24), height: dv.getUint16(entry.start + 26), colour: colourOf(b, kid('colr')) },
    dolbyVision: dvc && dvc.length >= 5 ? { profile: dvc[2] >> 1, compatibility: dvc[4] >> 4 } : undefined,
  };
}

function describeAudio(b: Uint8Array, entry: Box): Described {
  const dv = view(b);
  const version = dv.getUint16(entry.start + 8);
  let channels = dv.getUint16(entry.start + 16);
  let bitDepth = dv.getUint16(entry.start + 18);
  let samplingFrequency = dv.getUint32(entry.start + 24) / 65536;
  let kidsAt = entry.start + 28;
  let flags = 0;
  if (version === 1) kidsAt += 16;
  if (version === 2) {
    samplingFrequency = dv.getFloat64(entry.start + 32);
    channels = dv.getUint32(entry.start + 40);
    bitDepth = dv.getUint32(entry.start + 48);
    flags = dv.getUint32(entry.start + 52);
    kidsAt += 36;
  }
  let kids = boxes(b, kidsAt, entry.end);
  const wave = kids.find((k) => k.type === 'wave');
  if (wave) kids = [...kids, ...boxes(b, wave.start, wave.end)];
  const kid = (t: string) => kids.find((k) => k.type === t);
  const audio = { samplingFrequency, channels, bitDepth: undefined as number | undefined };
  const base = { encrypted: entry.type === 'enca', audio };
  const pcm = (codecId: string, depth: number): Described => ({ ...base, codecId, audio: { ...audio, bitDepth: depth }, pcmFrame: (channels * depth) / 8 });
  switch (entry.type) {
    case 'mp4a': {
      const esds = kid('esds');
      const es = esds && readEsds(b, esds);
      if (!es) return { ...base, codecId: 'mp4a' };
      return { ...base, codecId: ESDS_AUDIO[es.type] ?? 'mp4a', codecPrivate: es.data };
    }
    case 'ac-3': return { ...base, codecId: 'A_AC3' };
    case 'ec-3': return { ...base, codecId: 'A_EAC3' };
    case 'dtsc': case 'dtse': case 'dtsh': case 'dtsl': return { ...base, codecId: 'A_DTS' };
    case 'mlpa': return { ...base, codecId: 'A_TRUEHD' };
    case '.mp3': return { ...base, codecId: 'A_MPEG/L3' };
    case 'Opus': {
      const k = kid('dOps');
      return { ...base, codecId: 'A_OPUS', codecPrivate: k && opusHead(b.subarray(k.start, k.end)), audio: { ...audio, samplingFrequency: 48000 } };
    }
    case 'fLaC': {
      const k = kid('dfLa');
      return { ...base, codecId: 'A_FLAC', codecPrivate: k && Uint8Array.of(0x66, 0x4c, 0x61, 0x43, ...b.subarray(k.start + 4, k.end)) };
    }
    case 'alac': {
      const k = kid('alac');
      return { ...base, codecId: 'A_ALAC', codecPrivate: k && b.slice(k.start + 4, k.end) };
    }
    case 'sowt': return pcm('A_PCM/INT/LIT', 16);
    case 'twos': return pcm('A_PCM/INT/BIG', bitDepth || 16);
    case 'in24': return pcm(kid('enda') && b[kid('enda')!.start + 1] ? 'A_PCM/INT/LIT' : 'A_PCM/INT/BIG', 24);
    case 'ipcm': return pcm(kid('pcmC') && b[kid('pcmC')!.start + 4] & 1 ? 'A_PCM/INT/LIT' : 'A_PCM/INT/BIG', kid('pcmC') ? b[kid('pcmC')!.start + 5] : bitDepth);
    case 'lpcm': return pcm(flags & 1 ? 'A_PCM/FLOAT/IEEE' : flags & 2 ? 'A_PCM/INT/BIG' : 'A_PCM/INT/LIT', bitDepth);
    default: return { ...base, codecId: entry.type };
  }
}

// The list of samples ------------------------------------------------------------------------------

const newSamples = (count: number): Mp4Samples => ({ count, offset: new Float64Array(count), size: new Uint32Array(count), time: new Float64Array(count), sync: new Uint8Array(count) });

function readTable(b: Uint8Array, stbl: Box, timescale: number, pcmFrame?: number): Mp4Samples {
  const dv = view(b);
  const box = (t: string) => find(b, stbl, t);
  const stsz = box('stsz');
  const stz2 = box('stz2');
  const stsc = box('stsc');
  const stts = box('stts');
  const co64 = box('co64');
  const stco = box('stco') ?? co64;
  if ((!stsz && !stz2) || !stsc || !stts || !stco) return newSamples(0);
  const sizes = (stsz ?? stz2)!;
  const total = dv.getUint32(sizes.start + 8);
  const same = stsz ? dv.getUint32(stsz.start + 4) : 0;
  const field = stz2 ? b[stz2.start + 7] : 32;
  const sizeOf = (i: number): number => {
    if (same) return same;
    const at = sizes.start + 12;
    if (field === 32) return dv.getUint32(at + i * 4);
    if (field === 16) return dv.getUint16(at + i * 2);
    if (field === 8) return b[at + i];
    return i & 1 ? b[at + (i >> 1)] & 15 : b[at + (i >> 1)] >> 4;
  };
  const chunks = dv.getUint32(stco.start + 4);
  const chunkAt = (c: number) => (co64 ? dv.getUint32(co64.start + 8 + c * 8) * 2 ** 32 + dv.getUint32(co64.start + 12 + c * 8) : dv.getUint32(stco.start + 8 + c * 4));
  const runs = dv.getUint32(stsc.start + 4);
  const perChunk = (run: number) => dv.getUint32(stsc.start + 12 + run * 12);
  const firstChunk = (run: number) => dv.getUint32(stsc.start + 8 + run * 12) - 1;

  if (pcmFrame) {
    // One entry per chunk: a chunk's sound is contiguous, and every moment lasts equally long.
    const each = dv.getUint32(stts.start + 12) || 1;
    const out = newSamples(chunks);
    let done = 0;
    for (let c = 0, run = 0; c < chunks; c++) {
      while (run + 1 < runs && c >= firstChunk(run + 1)) run++;
      const n = Math.min(perChunk(run), total - done);
      out.offset[c] = chunkAt(c);
      out.size[c] = n * pcmFrame;
      out.time[c] = (done * each * US) / timescale;
      out.sync[c] = 1;
      done += n;
    }
    return out;
  }

  if (total > MAX_SAMPLES) throw new Mp4Error('The list of samples is implausibly long; the file looks damaged.');
  const out = newSamples(total);
  let i = 0;
  for (let c = 0, run = 0; c < chunks && i < total; c++) {
    while (run + 1 < runs && c >= firstChunk(run + 1)) run++;
    let at = chunkAt(c);
    for (let k = perChunk(run); k > 0 && i < total; k--, i++) {
      out.offset[i] = at;
      out.size[i] = sizeOf(i);
      at += out.size[i];
    }
  }
  out.count = i;
  let t = 0;
  i = 0;
  for (let e = 0, n = dv.getUint32(stts.start + 4); e < n; e++) {
    const delta = dv.getUint32(stts.start + 12 + e * 8);
    for (let k = dv.getUint32(stts.start + 8 + e * 8); k > 0 && i < total; k--, i++, t += delta) out.time[i] = t;
  }
  const ctts = box('ctts');
  if (ctts) {
    i = 0;
    for (let e = 0, n = dv.getUint32(ctts.start + 4); e < n; e++) {
      const shift = dv.getInt32(ctts.start + 12 + e * 8);
      for (let k = dv.getUint32(ctts.start + 8 + e * 8); k > 0 && i < total; k--, i++) out.time[i] += shift;
    }
  }
  for (i = 0; i < total; i++) out.time[i] *= US / timescale;
  const stss = box('stss');
  if (!stss) out.sync.fill(1);
  else for (let e = 0, n = dv.getUint32(stss.start + 4); e < n; e++) out.sync[dv.getUint32(stss.start + 8 + e * 4) - 1] = 1;
  return out;
}

/** How far movie time is from the track's own, in microseconds: an edit list that starts later, or skips the first moments. */
function editShift(b: Uint8Array, trak: Box, movieScale: number, timescale: number): number {
  const elst = find(b, trak, 'edts', 'elst');
  if (!elst) return 0;
  const dv = view(b);
  const long = b[elst.start] === 1;
  let wait = 0;
  for (let e = 0, p = elst.start + 8, n = dv.getUint32(elst.start + 4); e < n; e++, p += long ? 20 : 12) {
    const length = long ? dv.getUint32(p) * 2 ** 32 + dv.getUint32(p + 4) : dv.getUint32(p);
    const from = long ? dv.getInt32(p + 8) * 2 ** 32 + dv.getUint32(p + 12) : dv.getInt32(p + 4);
    if (from < 0) wait += (length * US) / movieScale;
    else return wait - (from * US) / timescale;
  }
  return wait;
}

interface Fragments {
  offset: number[];
  size: number[];
  time: number[];
  sync: number[];
  next: number;
}

/** One `moof` at `at` in the file: its samples are added to the tracks'. */
function readFragment(b: Uint8Array, at: number, defaults: Map<number, number[]>, into: Map<number, Fragments>): void {
  const dv = view(b);
  const whole = { type: 'moof', start: 8, end: b.length };
  for (const traf of boxes(b, whole.start, whole.end).filter((x) => x.type === 'traf')) {
    const tfhd = find(b, traf, 'tfhd');
    if (!tfhd) continue;
    const flags = dv.getUint32(tfhd.start) & 0xffffff;
    const id = dv.getUint32(tfhd.start + 4);
    const track = into.get(id);
    if (!track) continue;
    let p = tfhd.start + 8;
    let base = at;
    if (flags & 1) {
      base = dv.getUint32(p) * 2 ** 32 + dv.getUint32(p + 4);
      p += 8;
    }
    if (flags & 2) p += 4;
    let [duration, size, sampleFlags] = defaults.get(id) ?? [0, 0, 0];
    if (flags & 8) { duration = dv.getUint32(p); p += 4; }
    if (flags & 16) { size = dv.getUint32(p); p += 4; }
    if (flags & 32) sampleFlags = dv.getUint32(p);
    const tfdt = find(b, traf, 'tfdt');
    if (tfdt) track.next = b[tfdt.start] === 1 ? dv.getUint32(tfdt.start + 4) * 2 ** 32 + dv.getUint32(tfdt.start + 8) : dv.getUint32(tfdt.start + 4);
    let from = base;
    for (const trun of boxes(b, traf.start, traf.end).filter((x) => x.type === 'trun')) {
      const f = dv.getUint32(trun.start) & 0xffffff;
      const n = dv.getUint32(trun.start + 4);
      let q = trun.start + 8;
      if (f & 1) { from = base + dv.getInt32(q); q += 4; }
      let first = -1;
      if (f & 4) { first = dv.getUint32(q); q += 4; }
      for (let i = 0; i < n && q <= trun.end; i++) {
        const d = f & 0x100 ? dv.getUint32((q += 4) - 4) : duration;
        const s = f & 0x200 ? dv.getUint32((q += 4) - 4) : size;
        const g = f & 0x400 ? dv.getUint32((q += 4) - 4) : i === 0 && first >= 0 ? first : sampleFlags;
        const c = f & 0x800 ? dv.getInt32((q += 4) - 4) : 0;
        track.offset.push(from);
        track.size.push(s);
        track.time.push(track.next + c);
        track.sync.push(g & 0x10000 ? 0 : 1);
        from += s;
        track.next += d;
      }
    }
  }
}

export async function readMp4Info(src: ByteSource): Promise<Mp4Info> {
  let moov: Uint8Array | null = null;
  const fragments: { at: number; size: number }[] = [];
  for (let p = 0, steps = 0; p + 8 <= src.size && steps < 1e6; steps++) {
    const h = await src.read(p, Math.min(16, src.size - p));
    const dv = view(h);
    let size = dv.getUint32(0);
    if (size === 1 && h.length >= 16) size = dv.getUint32(8) * 2 ** 32 + dv.getUint32(12);
    else if (size === 0) size = src.size - p;
    if (size < 8) break;
    const type = name4(h, 4);
    if (type === 'moov') {
      if (size > MAX_MOOV || p + size > src.size) throw new Mp4Error('The index is cut off or implausibly big; the file is damaged.');
      moov = await src.read(p, size);
      if (!boxes(moov, 8).some((x) => x.type === 'mvex')) break;
    } else if (type === 'moof' && size < MAX_MOOV && p + size <= src.size) fragments.push({ at: p, size });
    p += size;
  }
  if (!moov) throw new Mp4Error('This file has no index (moov). It was probably not finished.');
  const b = moov;
  const whole: Box = { type: 'moov', start: 8, end: b.length };
  const dv = view(b);
  const mvhd = find(b, whole, 'mvhd');
  if (!mvhd) throw new Mp4Error('The index has no header.');
  const long = b[mvhd.start] === 1;
  const movieScale = dv.getUint32(mvhd.start + (long ? 20 : 12)) || 1000;
  let duration = (long ? dv.getUint32(mvhd.start + 24) * 2 ** 32 + dv.getUint32(mvhd.start + 28) : dv.getUint32(mvhd.start + 16)) / movieScale;

  const tracks: Mp4Track[] = [];
  const scales = new Map<number, { scale: number; shift: number }>();
  const traks = boxes(b, whole.start, whole.end).filter((x) => x.type === 'trak');
  // Chapter titles are stored like subtitles; the other tracks say which these are.
  const chapters = new Set(traks.flatMap((trak) => {
    const chap = find(b, trak, 'tref', 'chap');
    return chap ? Array.from({ length: (chap.end - chap.start) >> 2 }, (_, i) => dv.getUint32(chap.start + i * 4)) : [];
  }));
  for (const trak of traks) {
    const tkhd = find(b, trak, 'tkhd');
    const mdhd = find(b, trak, 'mdia', 'mdhd');
    const hdlr = find(b, trak, 'mdia', 'hdlr');
    const stbl = find(b, trak, 'mdia', 'minf', 'stbl');
    const stsd = stbl && find(b, stbl, 'stsd');
    const entry = stsd && boxes(b, stsd.start + 8, stsd.end)[0];
    if (!tkhd || !mdhd || !hdlr || !stbl || !entry) continue;
    const handler = name4(b, hdlr.start + 8);
    const text = entry.type === 'tx3g' && ['sbtl', 'text', 'subt'].includes(handler);
    if (handler !== 'vide' && handler !== 'soun' && !text) continue;
    const longDates = b[mdhd.start] === 1;
    const timescale = dv.getUint32(mdhd.start + (longDates ? 20 : 12)) || 1000;
    const lang = dv.getUint16(mdhd.start + (longDates ? 32 : 20));
    const { pcmFrame, ...what }: Described = text ? { codecId: 'S_TX3G', encrypted: false } : handler === 'vide' ? describeVideo(b, entry) : describeAudio(b, entry);
    const turn = turnOf(dv, tkhd);
    if (what.video && turn) what.video.turn = turn;
    const samples = readTable(b, stbl, timescale, pcmFrame);
    const shift = editShift(b, trak, movieScale, timescale);
    for (let i = 0; i < samples.count; i++) samples.time[i] = Math.round(samples.time[i] + shift);
    const id = dv.getUint32(tkhd.start + (b[tkhd.start] === 1 ? 20 : 12));
    if (chapters.has(id)) continue;
    scales.set(id, { scale: timescale, shift });
    tracks.push({
      id,
      kind: text ? 'text' : handler === 'vide' ? 'video' : 'audio',
      name: nameOf(b, trak),
      enabled: (b[tkhd.start + 3] & 1) === 1,
      language: lang >= 0x400 && lang < 0x7fff ? String.fromCharCode(((lang >> 10) & 31) + 96, ((lang >> 5) & 31) + 96, (lang & 31) + 96) : undefined,
      ...what,
      samples,
    });
  }

  if (fragments.length) {
    const defaults = new Map<number, number[]>();
    const mvex = find(b, whole, 'mvex');
    if (mvex) for (const trex of boxes(b, mvex.start, mvex.end).filter((x) => x.type === 'trex')) defaults.set(dv.getUint32(trex.start + 4), [12, 16, 20].map((o) => dv.getUint32(trex.start + o)));
    const lists = new Map(tracks.map((t) => [t.id, { offset: [], size: [], time: [], sync: [], next: 0 } as Fragments]));
    for (const f of fragments) readFragment(await src.read(f.at, f.size), f.at, defaults, lists);
    for (const t of tracks) {
      const l = lists.get(t.id)!;
      if (t.samples.count || !l.size.length) continue;
      const { scale, shift } = scales.get(t.id)!;
      t.samples = { count: l.size.length, offset: Float64Array.from(l.offset), size: Uint32Array.from(l.size), time: Float64Array.from(l.time, (x) => Math.round((x * US) / scale + shift)), sync: Uint8Array.from(l.sync) };
    }
  }
  // The header's length can be missing (fragments) or wrong: the last picture counts.
  const v = tracks.find((t) => t.kind === 'video' && t.samples.count);
  if (v) {
    let last = 0;
    for (let i = Math.max(0, v.samples.count - 64); i < v.samples.count; i++) last = Math.max(last, v.samples.time[i]);
    if (duration < last / US) duration = last / US + 0.04;
  }
  return { duration, tracks };
}
