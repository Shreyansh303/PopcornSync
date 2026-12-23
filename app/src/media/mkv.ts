// Matroska reader: header, Tracks and Cues by byte range, and Cluster/Block parsing for a window.
import type { ByteSource } from './byteSource.ts';
import { ID, TOP_LEVEL_IDS, children, readElementHeader, readFloat, readString, readUint, readVint } from './ebml.ts';

export interface MkvMastering {
  primaries?: { rx: number; ry: number; gx: number; gy: number; bx: number; by: number };
  whitePoint?: { x: number; y: number };
  luminanceMax?: number;
  luminanceMin?: number;
}

export interface MkvColour {
  matrixCoefficients?: number;
  range?: number;
  transferCharacteristics?: number;
  primaries?: number;
  maxCLL?: number;
  maxFALL?: number;
  mastering?: MkvMastering;
}

export interface MkvDolbyVision {
  profile: number;
  /** What the base layer plays as without Dolby Vision: 0 = nothing usable, 1 = HDR10. */
  compatibility: number;
}

export type Turn = 90 | 180 | 270;

export interface MkvTrack {
  dolbyVision?: MkvDolbyVision;
  number: number;
  /** 1 video, 2 audio, 17 subtitle. */
  type: number;
  codecId: string;
  codecPrivate?: Uint8Array;
  /** Nanoseconds per frame, when the muxer wrote it. */
  defaultDurationNs?: number;
  /** True if the track is compressed or encrypted in a way this reader does not support. */
  hasContentEncoding: boolean;
  /** Bytes every frame starts with and that were left out of the file ("header stripping"). */
  strippedPrefix?: Uint8Array;
  /** Copy protected (MP4). */
  encrypted?: boolean;
  isDefault?: boolean;
  /** What the file calls it ("Director's commentary"). */
  name?: string;
  /** Subtitles: only for the parts in another language. */
  forced?: boolean;
  /** Subtitles: with the sounds, for people who can't hear them. */
  hearing?: boolean;
  /** Every frame is compressed with zlib: read for subtitles only (`hasContentEncoding` is true, too). */
  zlib?: boolean;
  /** Nanoseconds every frame of the track is stored late (CodecDelay). */
  delayNs?: number;
  /** Three letters, or a tag like en-GB. */
  language?: string;
  /** `width` and `height` as stored; `turn`: degrees clockwise to show it upright (phones). */
  video?: { width: number; height: number; colour?: MkvColour; turn?: Turn };
  audio?: { samplingFrequency: number; channels: number; bitDepth?: number };
}

export interface CuePoint {
  /** In Segment ticks (TimestampScale units). */
  time: number;
  track: number;
  /** Absolute file offset of the Cluster element. */
  clusterPos: number;
  /** Offset of the block inside the Cluster payload, when present. */
  relativePos?: number;
}

export interface MkvInfo {
  segmentDataStart: number;
  segmentEnd: number;
  /** Nanoseconds per tick. */
  timestampScaleNs: number;
  /** Duration in ticks. */
  duration: number;
  tracks: MkvTrack[];
  cues: CuePoint[];
  firstClusterPos: number;
  /** Offset just past the last Cluster: start of the first top-level element after the clusters. */
  clustersEnd: number;
  /** Bytes read while parsing the header and index. */
  bytesRead: number;
}

export class MkvError extends Error {}

const HEAD_BYTES = 256 * 1024;
/**
 * Largest SeekHead/Info/Tracks/Cues element this reader loads. Real ones are kB to a few MB (Cues for
 * a long movie with a cue per keyframe); a bigger size field means a damaged file, and reading it
 * would pull a large part of the file into memory.
 */
export const MAX_HEADER_ELEMENT_BYTES = 64 * 1024 * 1024;

export async function readMkvInfo(src: ByteSource): Promise<MkvInfo> {
  let bytesRead = 0;
  const read = async (offset: number, length: number) => {
    const b = await src.read(offset, length);
    bytesRead += b.length;
    return b;
  };

  const head = await read(0, HEAD_BYTES);
  const ebml = readElementHeader(head, 0);
  if (!ebml || ebml.id !== ID.EBML || ebml.size < 0) throw new MkvError('Not a Matroska file (no EBML header).');
  const seg = readElementHeader(head, ebml.dataStart + ebml.size);
  if (!seg || seg.id !== ID.Segment) throw new MkvError('Matroska Segment not found.');
  const segmentDataStart = seg.dataStart;
  const segmentEnd = seg.size < 0 ? src.size : Math.min(src.size, seg.dataStart + seg.size);

  // Top-level element positions (absolute), filled from the head scan and SeekHeads.
  const positions = new Map<number, number[]>();
  const addPos = (id: number, pos: number) => {
    const list = positions.get(id) ?? [];
    if (!list.includes(pos)) list.push(pos);
    positions.set(id, list);
  };
  const parsed = new Map<number, { buf: Uint8Array; h: { dataStart: number; size: number } }>();
  let firstClusterPos = -1;

  /** Refuses to load a header element whose size field is implausible, before reading it. */
  const checkSize = (name: string, pos: number, total: number) => {
    if (total > MAX_HEADER_ELEMENT_BYTES) {
      throw new MkvError(`The ${name} element claims ${(total / 1e6).toFixed(0)} MB (the limit is ${MAX_HEADER_ELEMENT_BYTES / 1024 / 1024} MB); the file looks damaged.`);
    }
    if (pos + total > src.size) throw new MkvError(`The ${name} element runs past the end of the file; the file is truncated or damaged.`);
  };

  // Scan top-level children inside the head buffer.
  let pos = segmentDataStart;
  while (pos < head.length) {
    const h = readElementHeader(head, pos);
    if (!h) break;
    addPos(h.id, pos);
    if (h.id === ID.Cluster) {
      firstClusterPos = pos;
      break;
    }
    if (h.size < 0) break;
    if (h.dataStart + h.size <= head.length && !parsed.has(h.id)) parsed.set(h.id, { buf: head, h });
    pos = h.dataStart + h.size;
  }

  const readSeekHead = (buf: Uint8Array, h: { dataStart: number; size: number }) => {
    for (const seek of children(buf, h.dataStart, h.dataStart + h.size)) {
      if (seek.id !== ID.Seek) continue;
      let sid = 0;
      let spos = -1;
      for (const c of children(buf, seek.dataStart, seek.dataStart + seek.size)) {
        if (c.id === ID.SeekID) sid = readUint(buf, c.dataStart, c.size);
        if (c.id === ID.SeekPosition) spos = readUint(buf, c.dataStart, c.size);
      }
      if (sid && spos >= 0) addPos(sid, segmentDataStart + spos);
    }
  };

  const loadElement = async (id: number, name: string) => {
    const have = parsed.get(id);
    if (have) return have;
    for (const p of positions.get(id) ?? []) {
      const hb = await read(p, 16);
      const h = readElementHeader(hb, 0);
      if (!h || h.id !== id || h.size < 0) continue;
      checkSize(name, p, h.dataStart + h.size);
      const buf = await read(p, h.dataStart + h.size);
      const entry = { buf, h: { dataStart: h.dataStart, size: h.size } };
      parsed.set(id, entry);
      return entry;
    }
    return undefined;
  };

  // SeekHeads: the first one, plus any it points to (mkvmerge sometimes writes a second at the end).
  const seenSeekHeads = new Set<number>();
  for (let i = 0; i < 4; i++) {
    const pending = (positions.get(ID.SeekHead) ?? []).filter((p) => !seenSeekHeads.has(p));
    if (!pending.length) break;
    for (const p of pending) {
      seenSeekHeads.add(p);
      const hb = await read(p, 16);
      const h = readElementHeader(hb, 0);
      if (!h || h.id !== ID.SeekHead || h.size < 0) continue;
      // A SeekHead with an implausible size is ignored: the top-level walk below can still find the Cues.
      if (h.dataStart + h.size > MAX_HEADER_ELEMENT_BYTES || p + h.dataStart + h.size > src.size) continue;
      const buf = p + h.dataStart + h.size <= head.length ? head.subarray(p) : await read(p, h.dataStart + h.size);
      readSeekHead(buf, { dataStart: h.dataStart, size: h.size });
    }
  }

  if (firstClusterPos < 0) {
    const c = positions.get(ID.Cluster);
    if (c?.length) firstClusterPos = Math.min(...c);
  }

  // Cues not indexed by a SeekHead: walk top-level element headers from the first Cluster.
  if (!positions.get(ID.Cues)?.length && firstClusterPos >= 0) {
    let p = firstClusterPos;
    for (let steps = 0; steps < 500000 && p < segmentEnd; steps++) {
      const hb = await read(p, 16);
      const h = readElementHeader(hb, 0);
      if (!h || h.size < 0) break;
      addPos(h.id, p);
      if (h.id === ID.Cues) break;
      p = p + h.dataStart + h.size;
    }
  }

  const info = await loadElement(ID.Info, 'Info');
  const tracksEl = await loadElement(ID.Tracks, 'Tracks');
  if (!info) throw new MkvError('Matroska Info element not found.');
  if (!tracksEl) throw new MkvError('Matroska Tracks element not found.');
  const cuesEl = await loadElement(ID.Cues, 'Cues');
  let timestampScaleNs = 1_000_000;
  let duration = 0;
  for (const c of children(info.buf, info.h.dataStart, info.h.dataStart + info.h.size)) {
    if (c.id === ID.TimestampScale) timestampScaleNs = readUint(info.buf, c.dataStart, c.size);
    if (c.id === ID.Duration) duration = readFloat(info.buf, c.dataStart, c.size);
  }

  const tracks = parseTracks(tracksEl.buf, tracksEl.h.dataStart, tracksEl.h.dataStart + tracksEl.h.size);
  let cues = cuesEl ? parseCues(cuesEl.buf, cuesEl.h.dataStart, cuesEl.h.dataStart + cuesEl.h.size, segmentDataStart) : [];
  if (!cues.length) {
    // No seek index: a recording, or a file that was never finished. Walking through it finds the same places.
    const video = tracks.find((t) => t.type === 1);
    if (!video || firstClusterPos < 0) throw new MkvError('No video data found.');
    const found = await walkClusters(src, firstClusterPos, segmentEnd, video.number);
    bytesRead += found.bytesRead;
    cues = found.cues;
    if (!duration) duration = found.lastTime + (video.defaultDurationNs ?? 40e6) / timestampScaleNs;
    if (!cues.length) throw new MkvError('No video keyframes found.');
  }

  const lastCluster = Math.max(...cues.map((c) => c.clusterPos));
  let clustersEnd = segmentEnd;
  for (const [id, list] of positions) {
    if (id === ID.Cluster || id === ID.Void) continue;
    for (const p of list) if (p > lastCluster && p < clustersEnd) clustersEnd = p;
  }

  return {
    segmentDataStart,
    segmentEnd,
    timestampScaleNs,
    duration,
    tracks,
    cues,
    firstClusterPos,
    clustersEnd,
    bytesRead,
  };
}

/** Keyframes of a track, from the clusters themselves. Reads the file's structure, and the frames only where they lie in between. */
async function walkClusters(src: ByteSource, from: number, end: number, track: number): Promise<{ cues: CuePoint[]; lastTime: number; bytesRead: number }> {
  const CHUNK = 1024 * 1024;
  let buf = new Uint8Array(0);
  let at = 0;
  let bytesRead = 0;
  /** The `n` bytes at a place of the file, or fewer at its end. */
  const peek = async (pos: number, n: number) => {
    if (pos < at || pos + n > at + buf.length) {
      buf = await src.read(pos, Math.min(Math.max(CHUNK, n), end - pos));
      at = pos;
      bytesRead += buf.length;
    }
    return buf.subarray(pos - at, pos - at + n);
  };
  const cues: CuePoint[] = [];
  let lastTime = 0;
  let cluster = { pos: -1, dataStart: 0, time: 0 };
  for (let pos = from; pos < end; ) {
    const h = readElementHeader(await peek(pos, 16), 0);
    if (!h) break;
    const data = pos + h.dataStart;
    if (h.id === ID.Cluster) {
      cluster = { pos, dataStart: data, time: 0 };
      pos = data; // into it, whether or not it says how long it is
      continue;
    }
    if (h.size < 0 || data + h.size > end) break;
    if (h.id === ID.Timestamp) cluster.time = readUint(await peek(data, h.size), 0, h.size);
    else if (h.id === ID.SimpleBlock || h.id === ID.BlockGroup) {
      let head: Uint8Array;
      let key: boolean | null = null;
      if (h.id === ID.SimpleBlock) head = await peek(data, Math.min(16, h.size));
      else {
        const group = await peek(data, h.size);
        const parts = [...children(group, 0, group.length)];
        const block = parts.find((c) => c.id === ID.Block);
        head = block ? group.subarray(block.dataStart, block.dataStart + 16) : new Uint8Array(0);
        key = !parts.some((c) => c.id === ID.ReferenceBlock);
      }
      const n = readVint(head, 0);
      if (n && n.value === track && head.length >= n.length + 3) {
        const time = cluster.time + (((head[n.length] << 24) >> 16) | head[n.length + 1]);
        lastTime = Math.max(lastTime, time);
        if (key ?? (head[n.length + 2] & 0x80) !== 0) cues.push({ time, track, clusterPos: cluster.pos, relativePos: pos - cluster.dataStart });
      }
    }
    pos = data + h.size;
  }
  return { cues, lastTime, bytesRead };
}

function parseTracks(buf: Uint8Array, start: number, end: number): MkvTrack[] {
  const out: MkvTrack[] = [];
  for (const te of children(buf, start, end)) {
    if (te.id !== ID.TrackEntry) continue;
    const t: MkvTrack = { number: 0, type: 0, codecId: '', hasContentEncoding: false };
    for (const c of children(buf, te.dataStart, te.dataStart + te.size)) {
      switch (c.id) {
        case ID.TrackNumber: t.number = readUint(buf, c.dataStart, c.size); break;
        case ID.TrackType: t.type = readUint(buf, c.dataStart, c.size); break;
        case ID.CodecID: t.codecId = readString(buf, c.dataStart, c.size); break;
        case ID.CodecPrivate: t.codecPrivate = buf.slice(c.dataStart, c.dataStart + c.size); break;
        case ID.DefaultDuration: t.defaultDurationNs = readUint(buf, c.dataStart, c.size); break;
        case ID.ContentEncodings: {
          const prefix = strippedPrefix(buf, c.dataStart, c.dataStart + c.size);
          if (prefix) t.strippedPrefix = prefix;
          else {
            t.hasContentEncoding = true;
            t.zlib = isZlib(buf, c.dataStart, c.dataStart + c.size);
          }
          break;
        }
        case CODEC_DELAY: t.delayNs = readUint(buf, c.dataStart, c.size); break;
        case FLAG_DEFAULT: t.isDefault = readUint(buf, c.dataStart, c.size) !== 0; break;
        case TRACK_NAME: t.name = new TextDecoder().decode(buf.subarray(c.dataStart, c.dataStart + c.size)).replace(/\0+$/, ''); break;
        case FLAG_FORCED: t.forced = readUint(buf, c.dataStart, c.size) !== 0; break;
        case FLAG_HEARING: t.hearing = readUint(buf, c.dataStart, c.size) !== 0; break;
        case LANGUAGE: t.language ??= readString(buf, c.dataStart, c.size); break;
        case LANGUAGE_BCP47: t.language = readString(buf, c.dataStart, c.size); break;
        case BLOCK_ADDITION_MAPPING: t.dolbyVision ??= parseDolbyVision(buf, c.dataStart, c.dataStart + c.size); break;
        case ID.Video: {
          const v = { width: 0, height: 0, colour: undefined as MkvColour | undefined };
          for (const vc of children(buf, c.dataStart, c.dataStart + c.size)) {
            if (vc.id === ID.PixelWidth) v.width = readUint(buf, vc.dataStart, vc.size);
            if (vc.id === ID.PixelHeight) v.height = readUint(buf, vc.dataStart, vc.size);
            if (vc.id === ID.Colour) v.colour = parseColour(buf, vc.dataStart, vc.dataStart + vc.size);
          }
          t.video = v;
          break;
        }
        case ID.Audio: {
          const a: NonNullable<MkvTrack['audio']> = { samplingFrequency: 8000, channels: 1 };
          for (const ac of children(buf, c.dataStart, c.dataStart + c.size)) {
            if (ac.id === ID.SamplingFrequency) a.samplingFrequency = readFloat(buf, ac.dataStart, ac.size);
            if (ac.id === ID.Channels) a.channels = readUint(buf, ac.dataStart, ac.size);
            if (ac.id === BIT_DEPTH) a.bitDepth = readUint(buf, ac.dataStart, ac.size);
          }
          t.audio = a;
          break;
        }
      }
    }
    t.language ??= 'eng'; // what the format says a missing one means
    out.push(t);
  }
  return out;
}

const FLAG_DEFAULT = 0x88;
const TRACK_NAME = 0x536e;
const FLAG_FORCED = 0x55aa;
const FLAG_HEARING = 0x55ab;
const CODEC_DELAY = 0x56aa;
const LANGUAGE = 0x22b59c;
const LANGUAGE_BCP47 = 0x22b59d;
const BIT_DEPTH = 0x6264;

/** The bytes left out of every frame, when that is all that was done to them. */
function strippedPrefix(buf: Uint8Array, start: number, end: number): Uint8Array | null {
  const list = [...children(buf, start, end)].filter((c) => c.id === 0x6240);
  if (list.length !== 1) return null;
  let algo = 0;
  let prefix = new Uint8Array(0);
  let compression = false;
  let scope = 1;
  for (const c of children(buf, list[0].dataStart, list[0].dataStart + list[0].size)) {
    if (c.id === 0x5032) scope = readUint(buf, c.dataStart, c.size);
    if (c.id !== 0x5034) continue;
    compression = true;
    for (const s of children(buf, c.dataStart, c.dataStart + c.size)) {
      if (s.id === 0x4254) algo = readUint(buf, s.dataStart, s.size);
      if (s.id === 0x4255) prefix = buf.slice(s.dataStart, s.dataStart + s.size);
    }
  }
  return compression && algo === 3 && scope === 1 ? prefix : null;
}

/** One compression over whole frames, and it is zlib (the kind that is written as a missing number). */
function isZlib(buf: Uint8Array, start: number, end: number): boolean {
  const list = [...children(buf, start, end)].filter((c) => c.id === 0x6240);
  if (list.length !== 1) return false;
  const parts = [...children(buf, list[0].dataStart, list[0].dataStart + list[0].size)];
  const number = (id: number, missing: number) => {
    const c = parts.find((x) => x.id === id);
    return c ? readUint(buf, c.dataStart, c.size) : missing;
  };
  const compression = parts.find((c) => c.id === 0x5034);
  const algo = compression && [...children(buf, compression.dataStart, compression.dataStart + compression.size)].find((c) => c.id === 0x4254);
  return Boolean(compression) && number(0x5033, 0) === 0 && number(0x5032, 1) === 1 && (algo ? readUint(buf, algo.dataStart, algo.size) : 0) === 0;
}

const BLOCK_ADDITION_MAPPING = 0x41e4;
const BLOCK_ADD_ID_TYPE = 0x41e7;
const BLOCK_ADD_ID_EXTRA_DATA = 0x41ed;

/** The Dolby Vision configuration record ('dvcC' or 'dvvC') of a block addition mapping, if it is one. */
function parseDolbyVision(buf: Uint8Array, start: number, end: number): MkvDolbyVision | undefined {
  let type = 0;
  let data: Uint8Array | null = null;
  for (const c of children(buf, start, end)) {
    if (c.id === BLOCK_ADD_ID_TYPE) type = readUint(buf, c.dataStart, c.size);
    else if (c.id === BLOCK_ADD_ID_EXTRA_DATA) data = buf.subarray(c.dataStart, c.dataStart + c.size);
  }
  if ((type !== 0x64766343 && type !== 0x64767643) || !data || data.length < 5) return undefined;
  return { profile: data[2] >> 1, compatibility: data[4] >> 4 };
}

function parseColour(buf: Uint8Array, start: number, end: number): MkvColour {
  const col: MkvColour = {};
  for (const c of children(buf, start, end)) {
    const u = () => readUint(buf, c.dataStart, c.size);
    switch (c.id) {
      case ID.MatrixCoefficients: col.matrixCoefficients = u(); break;
      case ID.Range: col.range = u(); break;
      case ID.TransferCharacteristics: col.transferCharacteristics = u(); break;
      case ID.Primaries: col.primaries = u(); break;
      case ID.MaxCLL: col.maxCLL = u(); break;
      case ID.MaxFALL: col.maxFALL = u(); break;
      case 0x55d0: {
        const f: Record<number, number> = {};
        for (const m of children(buf, c.dataStart, c.dataStart + c.size)) f[m.id] = readFloat(buf, m.dataStart, m.size);
        const m: MkvMastering = {};
        if (f[0x55d1] !== undefined) {
          m.primaries = { rx: f[0x55d1], ry: f[0x55d2], gx: f[0x55d3], gy: f[0x55d4], bx: f[0x55d5], by: f[0x55d6] };
        }
        if (f[0x55d7] !== undefined) m.whitePoint = { x: f[0x55d7], y: f[0x55d8] };
        if (f[0x55d9] !== undefined) m.luminanceMax = f[0x55d9];
        if (f[0x55da] !== undefined) m.luminanceMin = f[0x55da];
        col.mastering = m;
        break;
      }
    }
  }
  return col;
}

function parseCues(buf: Uint8Array, start: number, end: number, segmentDataStart: number): CuePoint[] {
  const out: CuePoint[] = [];
  for (const cp of children(buf, start, end)) {
    if (cp.id !== ID.CuePoint) continue;
    let time = -1;
    const tps: { track: number; clusterPos: number; relativePos?: number }[] = [];
    for (const c of children(buf, cp.dataStart, cp.dataStart + cp.size)) {
      if (c.id === ID.CueTime) time = readUint(buf, c.dataStart, c.size);
      if (c.id === ID.CueTrackPositions) {
        const tp: { track: number; clusterPos: number; relativePos?: number } = { track: 0, clusterPos: -1 };
        for (const x of children(buf, c.dataStart, c.dataStart + c.size)) {
          if (x.id === ID.CueTrack) tp.track = readUint(buf, x.dataStart, x.size);
          if (x.id === ID.CueClusterPosition) tp.clusterPos = segmentDataStart + readUint(buf, x.dataStart, x.size);
          if (x.id === ID.CueRelativePosition) tp.relativePos = readUint(buf, x.dataStart, x.size);
        }
        if (tp.clusterPos >= 0) tps.push(tp);
      }
    }
    if (time < 0) continue;
    for (const tp of tps) out.push({ time, ...tp });
  }
  out.sort((a, b) => a.time - b.time || a.clusterPos - b.clusterPos);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Clusters and blocks

export interface MkvFrame {
  track: number;
  /** Presentation time in Segment ticks. */
  time: number;
  keyframe: boolean;
  /** Absolute file offset of the Block/SimpleBlock element this frame came from. */
  blockPos: number;
  data: Uint8Array<ArrayBuffer>;
}

export interface ClusterParseOptions {
  /** Ticks per laced frame, per track number (used to time frames 2..n of a laced block). */
  laceDurations: ReadonlyMap<number, number>;
  /**
   * Stop at this Cluster: blocks at or after clusterDataStart + relativePos are not returned and
   * parsing ends there. Without relativePos the whole Cluster is skipped.
   */
  stopAt?: { clusterPos: number; relativePos?: number };
}

export interface ClusterParseResult {
  frames: MkvFrame[];
  clusters: { pos: number; dataStart: number; timestamp: number }[];
}

/**
 * Parses Clusters in buf, which starts at absolute file offset fileOffset on a Cluster boundary.
 * Elements cut off by the end of the buffer are ignored.
 */
export function parseClusters(buf: Uint8Array<ArrayBuffer>, fileOffset: number, opts: ClusterParseOptions): ClusterParseResult {
  const frames: MkvFrame[] = [];
  const clusters: ClusterParseResult['clusters'] = [];
  let pos = 0;
  while (pos < buf.length) {
    const h = readElementHeader(buf, pos);
    if (!h) break;
    if (h.id !== ID.Cluster) {
      if (h.size < 0) break;
      pos = h.dataStart + h.size;
      continue;
    }
    const absPos = fileOffset + pos;
    let stopFilePos = Infinity;
    let last = false;
    if (opts.stopAt && absPos === opts.stopAt.clusterPos) {
      if (opts.stopAt.relativePos === undefined) break;
      stopFilePos = fileOffset + h.dataStart + opts.stopAt.relativePos;
      last = true;
    }
    const end = h.size < 0 ? buf.length : Math.min(buf.length, h.dataStart + h.size);
    let clusterTs = 0;
    let p = h.dataStart;
    while (p < end) {
      const c = readElementHeader(buf, p);
      if (!c) break;
      if (h.size < 0 && TOP_LEVEL_IDS.has(c.id)) break; // unknown-size cluster ended
      if (c.size < 0 || c.dataStart + c.size > end) break; // cut off
      if (fileOffset + p >= stopFilePos) break;
      if (c.id === ID.Timestamp) {
        clusterTs = readUint(buf, c.dataStart, c.size);
        clusters.push({ pos: absPos, dataStart: fileOffset + h.dataStart, timestamp: clusterTs });
      } else if (c.id === ID.SimpleBlock) {
        parseBlock(buf, c.dataStart, c.dataStart + c.size, clusterTs, fileOffset + p, null, opts, frames);
      } else if (c.id === ID.BlockGroup) {
        let blockStart = -1;
        let blockEnd = -1;
        let hasReference = false;
        for (const g of children(buf, c.dataStart, c.dataStart + c.size)) {
          if (g.id === ID.Block) {
            blockStart = g.dataStart;
            blockEnd = g.dataStart + g.size;
          }
          if (g.id === ID.ReferenceBlock) hasReference = true;
        }
        if (blockStart >= 0) parseBlock(buf, blockStart, blockEnd, clusterTs, fileOffset + p, !hasReference, opts, frames);
      }
      p = c.dataStart + c.size;
    }
    if (last) break;
    if (h.size < 0) pos = p;
    else pos = h.dataStart + h.size;
  }
  return { frames, clusters };
}

function parseBlock(
  buf: Uint8Array<ArrayBuffer>,
  start: number,
  end: number,
  clusterTs: number,
  blockPos: number,
  groupKeyframe: boolean | null,
  opts: ClusterParseOptions,
  out: MkvFrame[],
): void {
  const tn = readVint(buf, start);
  if (!tn) return;
  let p = start + tn.length;
  if (p + 3 > end) return;
  const rel = (buf[p] << 24) >> 16 | buf[p + 1]; // signed 16-bit
  const flags = buf[p + 2];
  p += 3;
  const time = clusterTs + rel;
  const keyframe = groupKeyframe ?? (flags & 0x80) !== 0;
  const lacing = (flags >> 1) & 3;
  const track = tn.value;
  if (lacing === 0) {
    out.push({ track, time, keyframe, blockPos, data: buf.subarray(p, end) });
    return;
  }
  const count = buf[p] + 1;
  p += 1;
  const sizes: number[] = [];
  if (lacing === 1) {
    // Xiph lacing
    for (let i = 0; i < count - 1; i++) {
      let s = 0;
      let b: number;
      do {
        if (p >= end) return;
        b = buf[p++];
        s += b;
      } while (b === 255);
      sizes.push(s);
    }
  } else if (lacing === 3) {
    // EBML lacing
    const first = readVint(buf, p);
    if (!first) return;
    p += first.length;
    sizes.push(first.value);
    for (let i = 1; i < count - 1; i++) {
      const d = readVint(buf, p);
      if (!d) return;
      p += d.length;
      const bias = 2 ** (7 * d.length - 1) - 1;
      sizes.push(sizes[i - 1] + (d.value - bias));
    }
  } else {
    // fixed-size lacing
    const each = Math.floor((end - p) / count);
    for (let i = 0; i < count - 1; i++) sizes.push(each);
  }
  const used = sizes.reduce((a, b) => a + b, 0);
  sizes.push(end - p - used);
  const step = opts.laceDurations.get(track) ?? 0;
  for (let i = 0; i < count; i++) {
    const s = sizes[i];
    if (s < 0 || p + s > end) return;
    out.push({ track, time: time + i * step, keyframe, blockPos, data: buf.subarray(p, p + s) });
    p += s;
  }
}
