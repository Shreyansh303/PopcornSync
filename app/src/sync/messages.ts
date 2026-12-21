// Sync messages: one protocol v1 extension type, { v: 1, t: 'sync', k: <kind>, ... }. Register
// SYNC_EXTENSIONS in RoomOptions.extensions; hand each `message` event with t === 'sync' to
// SyncSession.receive(), which validates again (parseSyncMessage) and drops anything malformed,
// never throwing. See app/README.md, "Sync".

import type { ExtensionValidator, Role } from '../net/protocol.ts';
import type { ActionKind, Hold, HoldWhy, PlaybackState, Snapshot, SyncAction } from './state.ts';

export const SYNC_TYPE = 'sync' as const;

/** "I have every action of actor `by` up to n" (contiguous). */
export interface Ack { by: string; n: number }
export interface Digest { ep: number; ver: number; h: number }

interface Base { v: 1; t: 'sync' }
/** `by`: the sender's actor id (one per page): a new one means a new page, with a new clock origin. */
export interface PingMsg extends Base { k: 'ping'; by: string; id: number; t0: number; ack: Ack | null; dig: Digest }
export interface PongMsg extends Base { k: 'pong'; by: string; id: number; t0: number; t1: number; t2: number; ack: Ack | null }
export interface ActionMsg extends Base { k: 'action'; a: SyncAction }
export interface StatusMsg extends Base { k: 'status'; by: string; seq: number; waiting: boolean; why: 'seek' | 'data' | 'clock' | null; ep: number; ver: number }
/** Viewer to host on every (re)connect, and when the states disagree. */
export interface ResyncMsg extends Base { k: 'resync'; snap: Snapshot; changed: boolean; fresh: boolean; cause: 'link' | 'mismatch' }
/** Host to viewer: the state both carry on from (a new epoch). kept: the viewer's own state was the one chosen. */
export interface StateMsg extends Base { k: 'state'; snap: Snapshot; cause: 'link' | 'mismatch'; kept: boolean }

export type SyncMessage = PingMsg | PongMsg | ActionMsg | StatusMsg | ResyncMsg | StateMsg;

/** Fields of a message without the envelope (v, t). */
type OmitEach<T, K extends PropertyKey> = T extends unknown ? Omit<T, K> : never;
export type SyncBody = OmitEach<SyncMessage, 'v' | 't'>;

export const syncMessage = (body: SyncBody): SyncMessage => ({ v: 1, t: SYNC_TYPE, ...body }) as SyncMessage;

// Limits: shared times within +-1e15 ms, positions 0 to 1e6 s, counters safe integers, an action's lead at
// most 10 s, actor ids 4 to 32 characters of [0-9a-z].
const MAX_TIME = 1e15;
const MAX_POS = 1e6;
const MAX_LEAD_MS = 10_000;

const isObj = (x: unknown): x is Record<string, unknown> => typeof x === 'object' && x !== null && !Array.isArray(x);
const isTime = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && Math.abs(x) <= MAX_TIME;
const isPos = (x: unknown): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= MAX_POS;
const isCount = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x >= 0;
const isActor = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-z]{4,32}$/.test(x);
const isRole = (x: unknown): x is Role => x === 'host' || x === 'viewer';
const isWhy = (x: unknown): x is HoldWhy => x === 'buffering' || x === 'seek' || x === 'link';
const KINDS: readonly ActionKind[] = ['play', 'pause', 'seek', 'hold', 'release'];

function parseAck(x: unknown): Ack | null | undefined {
  if (x === null) return null;
  if (!isObj(x) || !isActor(x.by) || !isCount(x.n)) return undefined;
  return { by: x.by, n: x.n };
}

function parseHold(x: unknown): Hold | null | undefined {
  if (x === null) return null;
  if (!isObj(x) || !isWhy(x.why) || !isRole(x.who)) return undefined;
  return { why: x.why, who: x.who };
}

export function parseState(x: unknown): PlaybackState | null {
  if (!isObj(x)) return null;
  const hold = parseHold(x.hold);
  if (typeof x.playing !== 'boolean' || !isPos(x.pos) || !isTime(x.at) || hold === undefined || typeof x.cd !== 'boolean' || !isCount(x.ver) || !isCount(x.ep)) return null;
  return { playing: x.playing, pos: x.pos, at: x.at, hold, cd: x.cd, ver: x.ver, ep: x.ep };
}

function parseSnapshot(x: unknown): Snapshot | null {
  if (!isObj(x) || !isTime(x.since)) return null;
  const st = parseState(x.st);
  return st ? { st, since: x.since } : null;
}

export function parseAction(x: unknown): SyncAction | null {
  if (!isObj(x)) return null;
  const { by, r, n, kind, press, eff, sys } = x;
  if (!isActor(by) || !isRole(r) || !isCount(n) || n < 1 || !KINDS.includes(kind as ActionKind) || !isTime(press) || !isTime(eff) || typeof sys !== 'boolean') return null;
  if (eff < press || eff - press > MAX_LEAD_MS) return null;
  const a: SyncAction = { by, r, n, kind: kind as ActionKind, press, eff, sys };
  switch (a.kind) {
    case 'seek':
      if (!isPos(x.to) || (x.from !== undefined && !isPos(x.from))) return null;
      a.to = x.to;
      if (x.from !== undefined) a.from = x.from as number;
      break;
    case 'hold':
      if (!isWhy(x.why) || (x.pos !== undefined && !isPos(x.pos))) return null;
      a.why = x.why;
      if (x.pos !== undefined) a.pos = x.pos as number;
      break;
    case 'pause':
      if (x.pos !== undefined && !isPos(x.pos)) return null;
      if (x.pos !== undefined) a.pos = x.pos as number;
      break;
    case 'release':
      if (typeof x.cd !== 'boolean') return null;
      a.cd = x.cd;
      break;
    default:
      break;
  }
  return a;
}

/** A clean, typed copy of a valid sync message, or null. Never throws. */
export function parseSyncMessage(raw: unknown): SyncMessage | null {
  try {
    if (!isObj(raw) || raw.v !== 1 || raw.t !== SYNC_TYPE) return null;
    const env = { v: 1 as const, t: SYNC_TYPE };
    switch (raw.k) {
      case 'ping': {
        const ack = parseAck(raw.ack);
        const d = raw.dig;
        if (!isActor(raw.by) || !isCount(raw.id) || !isTime(raw.t0) || ack === undefined || !isObj(d) || !isCount(d.ep) || !isCount(d.ver) || !isCount(d.h) || d.h > 0xffffffff) return null;
        return { ...env, k: 'ping', by: raw.by, id: raw.id, t0: raw.t0, ack, dig: { ep: d.ep, ver: d.ver, h: d.h } };
      }
      case 'pong': {
        const ack = parseAck(raw.ack);
        if (!isActor(raw.by) || !isCount(raw.id) || !isTime(raw.t0) || !isTime(raw.t1) || !isTime(raw.t2) || ack === undefined) return null;
        return { ...env, k: 'pong', by: raw.by, id: raw.id, t0: raw.t0, t1: raw.t1, t2: raw.t2, ack };
      }
      case 'action': {
        const a = parseAction(raw.a);
        return a ? { ...env, k: 'action', a } : null;
      }
      case 'status': {
        const why = raw.why;
        if (!isActor(raw.by) || !isCount(raw.seq) || typeof raw.waiting !== 'boolean' || !(why === null || why === 'seek' || why === 'data' || why === 'clock') || !isCount(raw.ep) || !isCount(raw.ver)) return null;
        return { ...env, k: 'status', by: raw.by, seq: raw.seq, waiting: raw.waiting, why, ep: raw.ep, ver: raw.ver };
      }
      case 'resync': {
        const snap = parseSnapshot(raw.snap);
        if (!snap || typeof raw.changed !== 'boolean' || typeof raw.fresh !== 'boolean' || !(raw.cause === 'link' || raw.cause === 'mismatch')) return null;
        return { ...env, k: 'resync', snap, changed: raw.changed, fresh: raw.fresh, cause: raw.cause };
      }
      case 'state': {
        const snap = parseSnapshot(raw.snap);
        if (!snap || !(raw.cause === 'link' || raw.cause === 'mismatch') || typeof raw.kept !== 'boolean') return null;
        return { ...env, k: 'state', snap, cause: raw.cause, kept: raw.kept };
      }
      default:
        return null;
    }
  } catch {
    return null;
  }
}

/** For RoomOptions.extensions: the room drops a sync message this rejects. */
export const SYNC_EXTENSIONS: ReadonlyMap<string, ExtensionValidator> = new Map<string, ExtensionValidator>([[SYNC_TYPE, (m) => parseSyncMessage(m) !== null]]);
