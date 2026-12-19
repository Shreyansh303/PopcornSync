// Wire formats for the two pre-negotiated data channels.
//
// bulk (id 11, ordered, reliable): fixed-size binary messages. Header, little-endian:
//   u32 magic, u32 testId, u32 seq, u32 reserved; the rest is zero filler.
// control (id 10, ordered, reliable): one JSON object per message, see ControlMessage.

export const CONTROL_CHANNEL_ID = 10;
export const BULK_CHANNEL_ID = 11;
export const MESSAGE_BYTES = 64 * 1024;
export const BULK_MAGIC = 0x31425350; // "PSB1" read as little-endian bytes
export const BULK_HEADER_BYTES = 16;
export const PROTOCOL_VERSION = 1;

export function writeBulkHeader(view: DataView, testId: number, seq: number): void {
  view.setUint32(0, BULK_MAGIC, true);
  view.setUint32(4, testId >>> 0, true);
  view.setUint32(8, seq >>> 0, true);
  view.setUint32(12, 0, true);
}

export interface BulkHeader {
  testId: number;
  seq: number;
}

export function readBulkHeader(data: ArrayBuffer): BulkHeader | null {
  if (data.byteLength < BULK_HEADER_BYTES) return null;
  const view = new DataView(data, 0, BULK_HEADER_BYTES);
  if (view.getUint32(0, true) !== BULK_MAGIC) return null;
  return { testId: view.getUint32(4, true), seq: view.getUint32(8, true) };
}

export type Visibility = 'visible' | 'hidden';
export type EndReason = 'completed' | 'stopped';

export type ControlMessage =
  | { t: 'hello'; v: number; ua: string }
  | { t: 'hello-ack'; v: number; ua: string }
  | { t: 'ping'; n: number; ts: number; vis: Visibility }
  | { t: 'pong'; n: number; ts: number; vis: Visibility }
  | { t: 'vis'; vis: Visibility }
  | { t: 'start'; id: number; targetMbps: number | null; durationS: number; msgBytes: number }
  | { t: 'start-ack'; id: number }
  | { t: 'start-nack'; id: number; reason: string }
  | { t: 'ack'; id: number; msgs: number; bytes: number }
  | { t: 'tick'; id: number }
  | { t: 'paused'; wallMs: number; perfMs: number }
  | { t: 'end'; id: number; sentMsgs: number; sentBytes: number; reason: EndReason }
  | { t: 'stop'; id: number }
  | { t: 'summary'; id: number; summary: unknown };

const isNum = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v);
const isVis = (v: unknown): v is Visibility => v === 'visible' || v === 'hidden';

/** Parses one control message; returns null for anything malformed (the peer is untrusted input). */
export function parseControl(text: unknown): ControlMessage | null {
  if (typeof text !== 'string' || text.length > 256 * 1024) return null;
  let m: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return null;
    m = parsed as Record<string, unknown>;
  } catch {
    return null;
  }
  switch (m.t) {
    case 'hello':
    case 'hello-ack':
      return isNum(m.v) && typeof m.ua === 'string' ? { t: m.t, v: m.v, ua: m.ua.slice(0, 512) } : null;
    case 'ping':
    case 'pong':
      return isNum(m.n) && isNum(m.ts) && isVis(m.vis) ? { t: m.t, n: m.n, ts: m.ts, vis: m.vis } : null;
    case 'vis':
      return isVis(m.vis) ? { t: 'vis', vis: m.vis } : null;
    case 'start':
      if (!isNum(m.id) || !isNum(m.durationS) || !isNum(m.msgBytes)) return null;
      if (!(m.targetMbps === null || (isNum(m.targetMbps) && m.targetMbps > 0))) return null;
      return { t: 'start', id: m.id, targetMbps: m.targetMbps, durationS: m.durationS, msgBytes: m.msgBytes };
    case 'start-ack':
      return isNum(m.id) ? { t: 'start-ack', id: m.id } : null;
    case 'start-nack':
      return isNum(m.id) && typeof m.reason === 'string' ? { t: 'start-nack', id: m.id, reason: m.reason.slice(0, 200) } : null;
    case 'ack':
      return isNum(m.id) && isNum(m.msgs) && isNum(m.bytes) ? { t: 'ack', id: m.id, msgs: m.msgs, bytes: m.bytes } : null;
    case 'tick':
      return isNum(m.id) ? { t: 'tick', id: m.id } : null;
    case 'paused':
      return isNum(m.wallMs) && isNum(m.perfMs) ? { t: 'paused', wallMs: m.wallMs, perfMs: m.perfMs } : null;
    case 'end':
      if (!isNum(m.id) || !isNum(m.sentMsgs) || !isNum(m.sentBytes)) return null;
      if (m.reason !== 'completed' && m.reason !== 'stopped') return null;
      return { t: 'end', id: m.id, sentMsgs: m.sentMsgs, sentBytes: m.sentBytes, reason: m.reason };
    case 'stop':
      return isNum(m.id) ? { t: 'stop', id: m.id } : null;
    case 'summary':
      return isNum(m.id) && m.summary && typeof m.summary === 'object' ? { t: 'summary', id: m.id, summary: m.summary } : null;
    default:
      return null;
  }
}
