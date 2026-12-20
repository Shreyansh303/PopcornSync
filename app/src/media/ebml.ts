// Minimal EBML (Matroska) primitives. Offsets are indexes into the given buffer.

export interface ElementHeader {
  id: number;
  /** Payload size in bytes, or -1 for "unknown size". */
  size: number;
  /** Offset of the element's first byte. */
  start: number;
  /** Offset of the payload's first byte. */
  dataStart: number;
}

export interface VInt {
  value: number;
  length: number;
  unknown: boolean;
}

/** Reads a variable-length integer. Returns null if it runs past the end of the buffer. */
export function readVint(buf: Uint8Array, pos: number, keepMarker = false): VInt | null {
  if (pos >= buf.length) return null;
  const first = buf[pos];
  if (first === 0) return null; // longer than 8 bytes: invalid
  let length = 1;
  let mask = 0x80;
  while (!(first & mask)) {
    length++;
    mask >>= 1;
  }
  if (pos + length > buf.length) return null;
  const firstBits = keepMarker ? first : first & (mask - 1);
  let value = firstBits;
  let allOnes = (first & (mask - 1)) === mask - 1;
  for (let i = 1; i < length; i++) {
    const b = buf[pos + i];
    value = value * 256 + b;
    if (b !== 0xff) allOnes = false;
  }
  return { value, length, unknown: !keepMarker && allOnes };
}

/** Reads an element ID and size. Returns null if the header is incomplete. */
export function readElementHeader(buf: Uint8Array, pos: number): ElementHeader | null {
  const id = readVint(buf, pos, true);
  if (!id || id.length > 4) return null;
  const size = readVint(buf, pos + id.length, false);
  if (!size) return null;
  return {
    id: id.value,
    size: size.unknown ? -1 : size.value,
    start: pos,
    dataStart: pos + id.length + size.length,
  };
}

export function readUint(buf: Uint8Array, pos: number, len: number): number {
  let v = 0;
  for (let i = 0; i < len; i++) v = v * 256 + buf[pos + i];
  return v;
}

export function readFloat(buf: Uint8Array, pos: number, len: number): number {
  const dv = new DataView(buf.buffer, buf.byteOffset + pos, len);
  if (len === 4) return dv.getFloat32(0);
  if (len === 8) return dv.getFloat64(0);
  return 0;
}

export function readString(buf: Uint8Array, pos: number, len: number): string {
  let s = '';
  for (let i = 0; i < len; i++) {
    const c = buf[pos + i];
    if (c === 0) break;
    s += String.fromCharCode(c);
  }
  return s;
}

/** Iterates the children of a master element whose payload is fully inside buf. */
export function* children(buf: Uint8Array, start: number, end: number): Generator<ElementHeader> {
  let pos = start;
  while (pos < end) {
    const h = readElementHeader(buf, pos);
    if (!h || h.size < 0 || h.dataStart + h.size > end) return;
    yield h;
    pos = h.dataStart + h.size;
  }
}

export const ID = {
  EBML: 0x1a45dfa3,
  Segment: 0x18538067,
  SeekHead: 0x114d9b74,
  Seek: 0x4dbb,
  SeekID: 0x53ab,
  SeekPosition: 0x53ac,
  Info: 0x1549a966,
  TimestampScale: 0x2ad7b1,
  Duration: 0x4489,
  Tracks: 0x1654ae6b,
  TrackEntry: 0xae,
  TrackNumber: 0xd7,
  TrackType: 0x83,
  CodecID: 0x86,
  CodecPrivate: 0x63a2,
  DefaultDuration: 0x23e383,
  ContentEncodings: 0x6d80,
  Video: 0xe0,
  PixelWidth: 0xb0,
  PixelHeight: 0xba,
  Colour: 0x55b0,
  MatrixCoefficients: 0x55b1,
  Range: 0x55b9,
  TransferCharacteristics: 0x55ba,
  Primaries: 0x55bb,
  MaxCLL: 0x55bc,
  MaxFALL: 0x55bd,
  Audio: 0xe1,
  SamplingFrequency: 0xb5,
  Channels: 0x9f,
  Cues: 0x1c53bb6b,
  CuePoint: 0xbb,
  CueTime: 0xb3,
  CueTrackPositions: 0xb7,
  CueTrack: 0xf7,
  CueClusterPosition: 0xf1,
  CueRelativePosition: 0xf0,
  Cluster: 0x1f43b675,
  Timestamp: 0xe7,
  SimpleBlock: 0xa3,
  BlockGroup: 0xa0,
  Block: 0xa1,
  ReferenceBlock: 0xfb,
  Tags: 0x1254c367,
  Chapters: 0x1043a770,
  Attachments: 0x1941a469,
  Void: 0xec,
  CRC32: 0xbf,
} as const;

/** Top-level Segment children; seeing one of these ends an unknown-size Cluster. */
export const TOP_LEVEL_IDS: ReadonlySet<number> = new Set([
  ID.SeekHead,
  ID.Info,
  ID.Tracks,
  ID.Cues,
  ID.Cluster,
  ID.Tags,
  ID.Chapters,
  ID.Attachments,
]);
