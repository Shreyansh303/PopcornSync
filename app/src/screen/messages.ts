// The `screen` extension message: a shared screen's own connection is made over the room's control channel.
//
//   state    what this side shares, or null; on every link and every change. The other side follows it.
//            need: nothing has come from the other side on this link yet, which then says its own. The
//            first words on a new link can go missing.
//   offer    the sharing side's description, for one attempt (n); answer, the other side's to it.
//   ice      an address, for that attempt.
//   again    the watching side's connection broke: make another.
//   stop     the watching side ends it.
import type { ExtensionValidator } from '../net/protocol.ts';
import { isQuality, type Quality } from './quality.ts';

export const SCREEN_TYPE = 'screen' as const;
/** A description that would not fit the control channel is never sent. */
export const MAX_SDP = 12_000;
const MAX_ICE = 1000;

export type Surface = 'browser' | 'window' | 'monitor';

export interface Share extends Quality {
  id: string;
  sound: boolean;
  /** A tab, one app's window or the entire screen; null when Chrome does not say. */
  surface: Surface | null;
}

export type ScreenMsg =
  | { k: 'state'; need: boolean; share: Share | null }
  | { k: 'offer' | 'answer'; id: string; n: number; sdp: string }
  | { k: 'ice'; id: string; n: number; c: string }
  | { k: 'again'; id: string; n: number }
  | { k: 'stop'; id: string };

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const isId = (x: unknown): x is string => typeof x === 'string' && /^[0-9a-f]{16}$/.test(x);
const isN = (x: unknown): x is number => Number.isInteger(x) && (x as number) >= 1 && (x as number) <= 1e6;
const isText = (x: unknown, max: number): x is string => typeof x === 'string' && x.length > 0 && x.length <= max;

function parseShare(x: unknown): Share | null {
  if (!isObj(x) || !isId(x.id) || typeof x.sound !== 'boolean' || !isQuality(x)) return null;
  const surface = x.surface === 'browser' || x.surface === 'window' || x.surface === 'monitor' ? x.surface : null;
  return { id: x.id, sound: x.sound, surface, size: x.size, fps: x.fps };
}

/** The message, or null when anything about it is wrong. Never throws. */
export function parseScreen(m: unknown): ScreenMsg | null {
  if (!isObj(m) || m.t !== SCREEN_TYPE) return null;
  if (m.k === 'state') {
    if (typeof m.need !== 'boolean') return null;
    const { need } = m;
    if (m.share === null) return { k: 'state', need, share: null };
    const share = parseShare(m.share);
    return share && { k: 'state', need, share };
  }
  if (!isId(m.id)) return null;
  if (m.k === 'stop') return { k: 'stop', id: m.id };
  if (!isN(m.n)) return null;
  if (m.k === 'again') return { k: 'again', id: m.id, n: m.n };
  if ((m.k === 'offer' || m.k === 'answer') && isText(m.sdp, MAX_SDP)) return { k: m.k, id: m.id, n: m.n, sdp: m.sdp };
  if (m.k === 'ice' && isText(m.c, MAX_ICE)) return { k: 'ice', id: m.id, n: m.n, c: m.c };
  return null;
}

/** Other extension maps plus the screen message, for RoomOptions.extensions. */
export const withScreen = (other: ReadonlyMap<string, ExtensionValidator>): ReadonlyMap<string, ExtensionValidator> =>
  new Map([...other, [SCREEN_TYPE, (m) => parseScreen(m) !== null]]);
