// Wire protocol v1: JSON control messages on the control channel and binary frames on the bulk channel.
// Everything received is validated here; anything unknown, malformed or oversized is rejected with a
// reason (the caller logs it and drops it), never thrown.

export const PROTOCOL_VERSION = 1;
export const CONTROL_CHANNEL_ID = 10;
export const BULK_CHANNEL_ID = 11;

// ---- limits -------------------------------------------------------------------------------------

/** Largest bulk frame (header + payload): one 64 KiB data channel message. */
export const MAX_FRAME_BYTES = 64 * 1024;
export const FRAME_HEADER_BYTES = 28;
/** Payload of every chunk but the last; the last carries the rest. */
export const CHUNK_PAYLOAD_BYTES = MAX_FRAME_BYTES - FRAME_HEADER_BYTES;
/** Largest window. A bad peer cannot make the receiver allocate more than this per request. */
export const MAX_WINDOW_BYTES = 64 * 1024 * 1024;
export const MAX_CHUNKS = Math.ceil(MAX_WINDOW_BYTES / CHUNK_PAYLOAD_BYTES);
/** Control messages longer than this (UTF-16 code units of the JSON text) are dropped unparsed. */
export const MAX_CONTROL_CHARS = 16 * 1024;
/** Most request items in one req, and ids in one cancel. */
export const MAX_ITEMS_PER_MESSAGE = 256;
/** Most lanes in one progress message. */
export const MAX_LANES = 64;
export const MAX_NAME_CHARS = 64;
/** Longest error code and message; longer ones make the whole error message invalid. */
export const MAX_ERROR_CODE_CHARS = 64;
export const MAX_ERROR_MESSAGE_CHARS = 500;
/** Window indexes are 0 .. MAX_WINDOW_INDEX. */
export const MAX_WINDOW_INDEX = 0x7fffffff;

const FRAME_MAGIC = 0x5350; // "PS" little-endian

/** Chunk count for a window of `total` bytes (an empty window is one empty chunk). */
export const chunkCountFor = (total: number): number => Math.max(1, Math.ceil(total / CHUNK_PAYLOAD_BYTES));

/** Payload length of chunk `index` of a window of `total` bytes. */
export const chunkLengthFor = (total: number, index: number): number =>
  Math.max(0, Math.min(CHUNK_PAYLOAD_BYTES, total - index * CHUNK_PAYLOAD_BYTES));

// ---- control messages ---------------------------------------------------------------------------

export type Role = 'host' | 'viewer';

export interface HelloMsg {
  v: 1;
  t: 'hello' | 'hello-ack';
  /** Random per join, kept across reconnects: tells "the same person came back" from "someone new". */
  client: string;
  name: string;
  role: Role;
  /** This side's session id for this link. The other side puts it in every bulk frame it sends. */
  sid: number;
}
export interface PingMsg { v: 1; t: 'ping' | 'pong'; n: number; ts: number }
export interface ReqItem { id: number; index: number }
export interface ReqMsg { v: 1; t: 'req'; items: ReqItem[]; urgent: boolean }
export interface CancelMsg { v: 1; t: 'cancel'; ids: number[]; all: boolean }
export interface WindowDoneMsg { v: 1; t: 'window-done'; id: number; index: number; bytes: number; sha256: string }
export interface ErrorMsg { v: 1; t: 'error'; code: string; message: string; id?: number }
/**
 * Receiver to sender: total bulk bytes received on this link so far (drives the sender's flow control):
 * on the bulk channel, and on each lane that brought something ([lane, bytes], see lanes.ts).
 */
export interface ProgressMsg { v: 1; t: 'progress'; bytes: number; lanes?: [number, number][] }
/** Making the extra connections (lanes.ts). An older page drops these unread and simply gets no lanes. */
export interface LaneMsg { v: 1; t: 'lane'; k: 'offer' | 'answer' | 'ice' | 'gone'; n: number; sdp?: string }
export interface RoomFullMsg { v: 1; t: 'room-full' }
/** To the other person in the room: this side turned a third person away (so both can say so). */
export interface TurnedAwayMsg { v: 1; t: 'turned-away'; client: string; name: string }
/** page: sent as the page goes away (closed or reloading), not by Leave: the seat is kept for a few seconds. */
export interface ByeMsg { v: 1; t: 'bye'; page?: true }

/** Who is there, and whether they may come in (door.ts). Before hello. */
export type DoorMsg = { v: 1; t: 'door' } & (
  | { k: 'commit'; commit: string }
  | { k: 'open'; key: string; nonce: string; client: string; name: string; role: Role; sig: string }
  | { k: 'yes' | 'no' | 'wait' }
);

export type CoreMessage = DoorMsg | HelloMsg | PingMsg | ReqMsg | CancelMsg | WindowDoneMsg | ProgressMsg | ErrorMsg | RoomFullMsg | TurnedAwayMsg | ByeMsg | LaneMsg;
export type CoreType = CoreMessage['t'];

/** A later message type (sync, chat, dev tools) carried in v1: { v: 1, t: '<type>', ...fields }. */
export interface ExtensionMsg { v: 1; t: string; [field: string]: unknown }
/** Validates an extension message's fields; return false to drop it. */
export type ExtensionValidator = (msg: Record<string, unknown>) => boolean;
export type Extensions = ReadonlyMap<string, ExtensionValidator>;

export type ParseResult =
  | { kind: 'core'; msg: CoreMessage }
  | { kind: 'ext'; msg: ExtensionMsg }
  | { kind: 'version'; theirs: number }
  | { kind: 'drop'; reason: string };

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const isU32 = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 0xffffffff;
const isId = (x: unknown): x is number => isU32(x) && x !== 0;
/** A window index the protocol accepts: an integer from 0 to MAX_WINDOW_INDEX. */
export const isIndex = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= MAX_WINDOW_INDEX;
const isFiniteNum = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x);
const isBytes = (x: unknown): x is number => Number.isSafeInteger(x) && (x as number) >= 0;
const isStr = (x: unknown, max: number): x is string => typeof x === 'string' && x.length <= max;
const TYPE_RE = /^[a-z][a-z0-9.-]{0,31}$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const CLIENT_RE = /^[0-9a-f]{8,64}$/;
/** 65, 16 and 64 bytes in base64url. */
const KEY_RE = /^[A-Za-z0-9_-]{87}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{22}$/;
const SIG_RE = /^[A-Za-z0-9_-]{86}$/;
const is = (x: unknown, re: RegExp): x is string => typeof x === 'string' && re.test(x);
const isClient = (x: unknown): x is string => typeof x === 'string' && CLIENT_RE.test(x);

function validCore(m: Obj): CoreMessage | null {
  switch (m.t) {
    case 'hello':
    case 'hello-ack':
      return isClient(m.client) && isStr(m.name, MAX_NAME_CHARS) && (m.role === 'host' || m.role === 'viewer') && isId(m.sid)
        ? { v: 1, t: m.t, client: m.client, name: m.name, role: m.role, sid: m.sid }
        : null;
    case 'door':
      if (m.k === 'yes' || m.k === 'no' || m.k === 'wait') return { v: 1, t: 'door', k: m.k };
      if (m.k === 'commit') return is(m.commit, HEX64_RE) ? { v: 1, t: 'door', k: 'commit', commit: m.commit } : null;
      return m.k === 'open' && is(m.key, KEY_RE) && is(m.nonce, NONCE_RE) && is(m.sig, SIG_RE) && isClient(m.client) && isStr(m.name, MAX_NAME_CHARS) && (m.role === 'host' || m.role === 'viewer')
        ? { v: 1, t: 'door', k: 'open', key: m.key, nonce: m.nonce, client: m.client, name: m.name, role: m.role, sig: m.sig }
        : null;
    case 'ping':
    case 'pong':
      return isU32(m.n) && isFiniteNum(m.ts) ? { v: 1, t: m.t, n: m.n, ts: m.ts } : null;
    case 'req': {
      if (!Array.isArray(m.items) || m.items.length === 0 || m.items.length > MAX_ITEMS_PER_MESSAGE || typeof m.urgent !== 'boolean') return null;
      const items: ReqItem[] = [];
      for (const it of m.items) {
        if (!isObj(it) || !isId(it.id) || !isIndex(it.index)) return null;
        items.push({ id: it.id, index: it.index });
      }
      return { v: 1, t: 'req', items, urgent: m.urgent };
    }
    case 'cancel': {
      if (!Array.isArray(m.ids) || m.ids.length > MAX_ITEMS_PER_MESSAGE || typeof m.all !== 'boolean') return null;
      if (!m.ids.every(isId)) return null;
      if (!m.all && m.ids.length === 0) return null;
      return { v: 1, t: 'cancel', ids: [...(m.ids as number[])], all: m.all };
    }
    case 'window-done':
      return isId(m.id) && isIndex(m.index) && isU32(m.bytes) && m.bytes <= MAX_WINDOW_BYTES && typeof m.sha256 === 'string' && HEX64_RE.test(m.sha256)
        ? { v: 1, t: 'window-done', id: m.id, index: m.index, bytes: m.bytes, sha256: m.sha256 }
        : null;
    case 'progress':
      return isBytes(m.bytes) && (m.lanes === undefined || (Array.isArray(m.lanes) && m.lanes.length <= MAX_LANES && m.lanes.every((l) => Array.isArray(l) && l.length === 2 && isId(l[0]) && isBytes(l[1]))))
        ? { v: 1, t: 'progress', bytes: m.bytes, ...(m.lanes ? { lanes: m.lanes as [number, number][] } : {}) }
        : null;
    case 'lane': {
      if ((m.k !== 'offer' && m.k !== 'answer' && m.k !== 'ice' && m.k !== 'gone') || !isId(m.n)) return null;
      if (m.k === 'gone') return { v: 1, t: 'lane', k: 'gone', n: m.n };
      return isStr(m.sdp, MAX_CONTROL_CHARS) ? { v: 1, t: 'lane', k: m.k, n: m.n, sdp: m.sdp } : null;
    }
    case 'error': {
      if (!isStr(m.code, MAX_ERROR_CODE_CHARS) || !isStr(m.message, MAX_ERROR_MESSAGE_CHARS) || (m.id !== undefined && !isId(m.id))) return null;
      const e: ErrorMsg = { v: 1, t: 'error', code: m.code, message: m.message };
      if (m.id !== undefined) e.id = m.id as number;
      return e;
    }
    case 'turned-away':
      return isClient(m.client) && isStr(m.name, MAX_NAME_CHARS) ? { v: 1, t: 'turned-away', client: m.client, name: m.name } : null;
    case 'room-full':
      return { v: 1, t: m.t };
    case 'bye':
      if (m.page !== undefined && typeof m.page !== 'boolean') return null;
      return m.page === true ? { v: 1, t: 'bye', page: true } : { v: 1, t: 'bye' };
    default:
      return null;
  }
}

const CORE_TYPES: ReadonlySet<string> = new Set<CoreType>(['door', 'hello', 'hello-ack', 'ping', 'pong', 'req', 'cancel', 'window-done', 'progress', 'error', 'room-full', 'turned-away', 'bye', 'lane']);

/** Parses and validates one control channel message. Never throws. */
export function parseControl(data: unknown, extensions?: Extensions): ParseResult {
  if (typeof data !== 'string') return { kind: 'drop', reason: 'not text' };
  if (data.length > MAX_CONTROL_CHARS) return { kind: 'drop', reason: 'too long' };
  let raw: unknown;
  try {
    raw = JSON.parse(data);
  } catch {
    return { kind: 'drop', reason: 'not JSON' };
  }
  if (!isObj(raw)) return { kind: 'drop', reason: 'not an object' };
  if (raw.v !== PROTOCOL_VERSION) {
    return typeof raw.v === 'number' && Number.isFinite(raw.v) ? { kind: 'version', theirs: raw.v } : { kind: 'drop', reason: 'no version field' };
  }
  if (typeof raw.t !== 'string' || !TYPE_RE.test(raw.t)) return { kind: 'drop', reason: 'bad type' };
  if (CORE_TYPES.has(raw.t)) {
    const msg = validCore(raw);
    return msg ? { kind: 'core', msg } : { kind: 'drop', reason: `malformed ${raw.t}` };
  }
  const validate = extensions?.get(raw.t);
  if (!validate) return { kind: 'drop', reason: `unknown type ${raw.t}` };
  let ok = false;
  try {
    ok = validate(raw);
  } catch {
    ok = false;
  }
  return ok ? { kind: 'ext', msg: raw as ExtensionMsg } : { kind: 'drop', reason: `malformed ${raw.t}` };
}

/** Distributive Omit, so each member of the union keeps its own fields. */
export type WithoutV<T> = T extends unknown ? Omit<T, 'v'> : never;

export const encodeControl = (msg: WithoutV<CoreMessage> | Omit<ExtensionMsg, 'v'>): string => JSON.stringify({ v: PROTOCOL_VERSION, ...msg });

// ---- bulk frames --------------------------------------------------------------------------------

export interface FrameHeader {
  /** The receiver's session id for this link. */
  session: number;
  requestId: number;
  windowIndex: number;
  chunkIndex: number;
  chunkCount: number;
  /** Window length in bytes. */
  totalLength: number;
}

export type FrameResult = { ok: true; header: FrameHeader; payload: Uint8Array } | { ok: false; reason: string };

/** Writes header + payload into one new ArrayBuffer (one data channel message). */
export function encodeFrame(h: FrameHeader, payload: Uint8Array): ArrayBuffer {
  const len = FRAME_HEADER_BYTES + payload.byteLength;
  if (len > MAX_FRAME_BYTES) throw new RangeError('frame too large');
  const buf = new ArrayBuffer(len);
  const dv = new DataView(buf);
  dv.setUint16(0, FRAME_MAGIC, true);
  dv.setUint8(2, PROTOCOL_VERSION);
  dv.setUint8(3, 0);
  dv.setUint32(4, h.session, true);
  dv.setUint32(8, h.requestId, true);
  dv.setUint32(12, h.windowIndex, true);
  dv.setUint32(16, h.chunkIndex, true);
  dv.setUint32(20, h.chunkCount, true);
  dv.setUint32(24, h.totalLength, true);
  new Uint8Array(buf, FRAME_HEADER_BYTES).set(payload);
  return buf;
}

/** Reads and checks one bulk frame. The payload is a view into `data` (no copy). */
export function decodeFrame(data: unknown): FrameResult {
  if (!(data instanceof ArrayBuffer)) return { ok: false, reason: 'not binary' };
  if (data.byteLength < FRAME_HEADER_BYTES) return { ok: false, reason: 'too short' };
  if (data.byteLength > MAX_FRAME_BYTES) return { ok: false, reason: 'too long' };
  const dv = new DataView(data);
  if (dv.getUint16(0, true) !== FRAME_MAGIC) return { ok: false, reason: 'bad magic' };
  const version = dv.getUint8(2);
  if (version !== PROTOCOL_VERSION) return { ok: false, reason: `frame version ${version}` };
  if (dv.getUint8(3) !== 0) return { ok: false, reason: 'unknown flags' };
  const header: FrameHeader = {
    session: dv.getUint32(4, true),
    requestId: dv.getUint32(8, true),
    windowIndex: dv.getUint32(12, true),
    chunkIndex: dv.getUint32(16, true),
    chunkCount: dv.getUint32(20, true),
    totalLength: dv.getUint32(24, true),
  };
  if (header.requestId === 0) return { ok: false, reason: 'request id 0' };
  if (header.windowIndex > MAX_WINDOW_INDEX) return { ok: false, reason: 'window index out of range' };
  if (header.totalLength > MAX_WINDOW_BYTES) return { ok: false, reason: 'window too large' };
  if (header.chunkCount !== chunkCountFor(header.totalLength)) return { ok: false, reason: 'chunk count does not match length' };
  if (header.chunkIndex >= header.chunkCount) return { ok: false, reason: 'chunk index out of range' };
  const payloadLen = data.byteLength - FRAME_HEADER_BYTES;
  if (payloadLen !== chunkLengthFor(header.totalLength, header.chunkIndex)) return { ok: false, reason: 'payload length does not match' };
  return { ok: true, header, payload: new Uint8Array(data, FRAME_HEADER_BYTES, payloadLen) };
}

// ---- integrity ----------------------------------------------------------------------------------

/**
 * SHA-256 of a window as lowercase hex. SHA-256 rather than CRC32 because SubtleCrypto has it built in,
 * runs it off the main thread, and it catches mixed-up windows as well as corruption.
 */
export async function sha256Hex(bytes: Uint8Array<ArrayBuffer>): Promise<string> {
  const d = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  let s = '';
  for (const b of d) s += b.toString(16).padStart(2, '0');
  return s;
}
