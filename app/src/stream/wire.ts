// What goes over the room's bulk channel for streaming: the stream header (once, as a bulk object
// under a reserved window index) and windows (a video segment plus audio chunks with append times).
// See app/README.md, "Streaming".
import { MAX_WINDOW_INDEX } from '../net/protocol.ts';
import type { SinkWindow } from '../media/mseSink.ts';
import { type StreamHeader, decodeStreamHeader } from '../media/streamHeader.ts';

/** The reserved window index the viewer asks for to get the header envelope (no movie has this many windows). */
export const HEADER_INDEX = MAX_WINDOW_INDEX;
/**
 * Indexes from here up to MAX_WINDOW_INDEX (the top 256) are reserved for streaming objects that are not
 * windows; HEADER_INDEX is the top one. The net dev test transfer uses a range just below them.
 */
export const RESERVED_INDEX_FROM = MAX_WINDOW_INDEX - 255;

/** Stream id: 16 bytes = the first 8 bytes of SHA-256(encoded header) + 8 random bytes per opening of the file. */
export const STREAM_ID_BYTES = 16;
const CONTENT_ID_BYTES = 8;

export const WIRE_VERSION = 1;
/** More audio chunks than this in one window is malformed (a 4 s window has 1 to 3). */
export const MAX_AUDIO_CHUNKS = 256;

const WINDOW_MAGIC = [0x50, 0x53, 0x57, 0x4e]; // "PSWN"
const HEADER_MAGIC = [0x50, 0x53, 0x48, 0x45]; // "PSHE"
const WINDOW_FIXED = 48;
const CHUNK_ENTRY = 20;
const ENVELOPE_FIXED = 8 + STREAM_ID_BYTES;

/** Malformed or inconsistent bytes. */
export class WireFormatError extends Error {
  override name = 'WireFormatError';
}

/** The bytes belong to another stream (another movie, or another opening of the file). */
export class StreamMismatchError extends Error {
  override name = 'StreamMismatchError';
}

export const toHex = (b: Uint8Array): string => Array.from(b, (x) => x.toString(16).padStart(2, '0')).join('');

export function fromHex(s: string): Uint8Array<ArrayBuffer> {
  if (!/^([0-9a-f]{2})*$/.test(s)) throw new WireFormatError('Not a hex string.');
  const out = new Uint8Array(s.length / 2);
  for (let i = 0; i < out.length; i++) out[i] = parseInt(s.slice(i * 2, i * 2 + 2), 16);
  return out;
}

async function contentId(encodedHeader: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
  return new Uint8Array(await crypto.subtle.digest('SHA-256', encodedHeader)).subarray(0, CONTENT_ID_BYTES);
}

/** A new stream id for one opening of a file: content hash of the header + random nonce, as hex (32 characters). */
export async function makeStreamId(encodedHeader: Uint8Array<ArrayBuffer>, nonce: Uint8Array = crypto.getRandomValues(new Uint8Array(STREAM_ID_BYTES - CONTENT_ID_BYTES))): Promise<string> {
  const id = new Uint8Array(STREAM_ID_BYTES);
  id.set(await contentId(encodedHeader), 0);
  id.set(nonce.subarray(0, STREAM_ID_BYTES - CONTENT_ID_BYTES), CONTENT_ID_BYTES);
  return toHex(id);
}

function checkStreamId(id: string): Uint8Array<ArrayBuffer> {
  const b = fromHex(id);
  if (b.length !== STREAM_ID_BYTES) throw new WireFormatError(`A stream id has ${STREAM_ID_BYTES} bytes.`);
  return b;
}

const hasMagic = (b: Uint8Array, magic: number[]) => b.length >= magic.length && magic.every((x, i) => b[i] === x);

// ---- the header envelope -------------------------------------------------------------------

/** "PSHE" | u8 version | 3 reserved zero bytes | 16-byte stream id | encoded stream header. */
export function encodeHeaderEnvelope(streamId: string, encodedHeader: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(ENVELOPE_FIXED + encodedHeader.length);
  out.set(HEADER_MAGIC, 0);
  out[4] = WIRE_VERSION;
  out.set(checkStreamId(streamId), 8);
  out.set(encodedHeader, ENVELOPE_FIXED);
  return out;
}

export interface ReceivedHeader {
  streamId: string;
  header: StreamHeader;
  encoded: Uint8Array<ArrayBuffer>;
}

/** Inverse of encodeHeaderEnvelope. Also checks that the stream id's content half matches the header bytes. */
export async function decodeHeaderEnvelope(buf: Uint8Array<ArrayBuffer>): Promise<ReceivedHeader> {
  if (buf.length < ENVELOPE_FIXED || !hasMagic(buf, HEADER_MAGIC)) throw new WireFormatError('Not a stream header envelope.');
  if (buf[4] !== WIRE_VERSION) throw new WireFormatError(`Header envelope version ${buf[4]} is not supported.`);
  if (buf[5] || buf[6] || buf[7]) throw new WireFormatError('Header envelope reserved bytes are not zero.');
  const id = buf.slice(8, ENVELOPE_FIXED);
  const encoded = buf.slice(ENVELOPE_FIXED);
  let header: StreamHeader;
  try {
    header = decodeStreamHeader(encoded);
  } catch (e) {
    throw new WireFormatError(`Bad stream header: ${(e as Error).message}`);
  }
  const want = await contentId(encoded);
  if (want.some((x, i) => x !== id[i])) throw new StreamMismatchError('The stream id does not match the header it came with.');
  return { streamId: toHex(id), header, encoded };
}

// ---- windows -------------------------------------------------------------------------------

export interface WireWindow {
  index: number;
  streamId: string;
  window: SinkWindow;
}

/**
 * Layout (little-endian):
 *   0  "PSWN" | 4 u8 version | 5 u8 flags (0) | 6 u16 audio chunk count k | 8 u32 window index |
 *   12 16-byte stream id | 28 f64 start | 36 f64 end | 44 u32 video length |
 *   48 k x (f64 appendStart, f64 appendEnd, u32 segment length) | video segment | audio segments in order.
 */
export function encodeWireWindow(index: number, streamId: string, w: SinkWindow): Uint8Array<ArrayBuffer> {
  if (!Number.isInteger(index) || index < 0 || index >= RESERVED_INDEX_FROM) throw new RangeError(`Bad window index ${index}.`);
  const k = w.audioChunks.length;
  if (k > MAX_AUDIO_CHUNKS) throw new RangeError(`Too many audio chunks (${k}).`);
  let total = WINDOW_FIXED + k * CHUNK_ENTRY + w.videoSegment.length;
  for (const c of w.audioChunks) total += c.segment.length;
  const out = new Uint8Array(total);
  const dv = new DataView(out.buffer);
  out.set(WINDOW_MAGIC, 0);
  out[4] = WIRE_VERSION;
  dv.setUint16(6, k, true);
  dv.setUint32(8, index, true);
  out.set(checkStreamId(streamId), 12);
  dv.setFloat64(28, w.start, true);
  dv.setFloat64(36, w.end, true);
  dv.setUint32(44, w.videoSegment.length, true);
  let p = WINDOW_FIXED;
  for (const c of w.audioChunks) {
    dv.setFloat64(p, c.appendStart, true);
    dv.setFloat64(p + 8, c.appendEnd, true);
    dv.setUint32(p + 16, c.segment.length, true);
    p += CHUNK_ENTRY;
  }
  out.set(w.videoSegment, p);
  p += w.videoSegment.length;
  for (const c of w.audioChunks) {
    out.set(c.segment, p);
    p += c.segment.length;
  }
  return out;
}

export interface DecodeExpect {
  /** Required: the id of the header the receiver holds. A window of another stream throws StreamMismatchError. */
  streamId: string;
  /** Reject a window with another index (WireFormatError). */
  index?: number;
}

/**
 * Inverse of encodeWireWindow, with strict checks: every length must add up to exactly the buffer's
 * length, times must be finite and increasing. The segments are views into `buf` (no copy).
 */
export function decodeWireWindow(buf: Uint8Array<ArrayBuffer>, expect: DecodeExpect): WireWindow {
  const bad = (why: string): never => {
    throw new WireFormatError(`Bad window: ${why}.`);
  };
  if (buf.length < WINDOW_FIXED) bad('too short');
  if (!hasMagic(buf, WINDOW_MAGIC)) bad('no magic');
  if (buf[4] !== WIRE_VERSION) bad(`version ${buf[4]} is not supported`);
  if (buf[5] !== 0) bad('unknown flags');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const k = dv.getUint16(6, true);
  const index = dv.getUint32(8, true);
  const streamId = toHex(buf.subarray(12, 28));
  const start = dv.getFloat64(28, true);
  const end = dv.getFloat64(36, true);
  const videoLen = dv.getUint32(44, true);
  if (k > MAX_AUDIO_CHUNKS) bad('too many audio chunks');
  if (index >= RESERVED_INDEX_FROM) bad('reserved index');
  if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) bad('times');
  if (videoLen === 0) bad('empty video segment');
  const tableEnd = WINDOW_FIXED + k * CHUNK_ENTRY;
  if (tableEnd > buf.length) bad('chunk table past the end');
  let total = tableEnd + videoLen;
  const entries: { appendStart: number; appendEnd: number; len: number }[] = [];
  for (let i = 0; i < k; i++) {
    const p = WINDOW_FIXED + i * CHUNK_ENTRY;
    const appendStart = dv.getFloat64(p, true);
    const appendEnd = dv.getFloat64(p + 8, true);
    const len = dv.getUint32(p + 16, true);
    if (!Number.isFinite(appendStart) || !Number.isFinite(appendEnd) || !(appendEnd > appendStart)) bad(`audio chunk ${i} times`);
    if (len === 0) bad(`audio chunk ${i} is empty`);
    total += len;
    entries.push({ appendStart, appendEnd, len });
  }
  if (total !== buf.length) bad(`lengths add up to ${total}, not ${buf.length}`);
  if (expect.streamId !== streamId) throw new StreamMismatchError(`Window ${index} belongs to another stream.`);
  if (expect.index !== undefined && expect.index !== index) bad(`index ${index}, expected ${expect.index}`);
  let p = tableEnd;
  const videoSegment = buf.subarray(p, p + videoLen);
  p += videoLen;
  const audioChunks = entries.map((e) => {
    const segment = buf.subarray(p, p + e.len);
    p += e.len;
    return { segment, appendStart: e.appendStart, appendEnd: e.appendEnd };
  });
  return { index, streamId, window: { start, end, videoSegment, audioChunks } };
}
