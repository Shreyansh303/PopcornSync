// The `watch` extension message: what the wiring adds next to the sync messages.
//   pos:  "my player was at `pos` (movie seconds) at shared time `at`", every second while linked, so
//         each side can show the gap to the other and the stats hook can report it.
//   start: "I am watching": sent when a side starts watching and on every (re)connect, so a side whose
//         sync restarted (the host picked another file after a stop) is found again.
//   stop:  "I stopped watching" (left the movie or the room's watch view): the other side's sync treats
//          it like the person leaving.
import type { ExtensionValidator } from '../net/protocol.ts';
import { SYNC_EXTENSIONS } from '../sync/messages.ts';

export const WATCH_TYPE = 'watch' as const;

export interface PosMsg {
  v: 1;
  t: typeof WATCH_TYPE;
  k: 'pos';
  /** Shared clock ms the position was read at. */
  at: number;
  /** Movie seconds. */
  pos: number;
  /** The picture was moving (playing, with data). */
  run: boolean;
  /** Playback rate (1, or a drift nudge). */
  rate: number;
  /** The sender's clock error bound, ms (0 on the host). */
  err: number;
  /** Seconds of the movie loaded from there on (the side without the file). */
  ahead?: number;
}

export interface PresenceMsg {
  v: 1;
  t: typeof WATCH_TYPE;
  k: 'stop' | 'start';
}

export type WatchMessage = PosMsg | PresenceMsg;

const finite = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;

/** The message, or null when malformed. Never throws. */
export function parseWatchMessage(m: unknown): WatchMessage | null {
  if (typeof m !== 'object' || m === null) return null;
  const r = m as Record<string, unknown>;
  if (r.t !== WATCH_TYPE) return null;
  if (r.k === 'stop' || r.k === 'start') return { v: 1, t: WATCH_TYPE, k: r.k };
  if (r.k !== 'pos') return null;
  if (!finite(r.at, -1e15, 1e15) || !finite(r.pos, 0, 1e6) || typeof r.run !== 'boolean' || !finite(r.rate, 0.5, 2) || !finite(r.err, 0, 1e9)) return null;
  return { v: 1, t: WATCH_TYPE, k: 'pos', at: r.at, pos: r.pos, run: r.run, rate: r.rate, err: r.err, ...(finite(r.ahead, 0, 1e6) ? { ahead: r.ahead } : {}) };
}

/** Register in RoomOptions.extensions: the sync messages and the watch message. */
export const WATCH_EXTENSIONS: ReadonlyMap<string, ExtensionValidator> = new Map<string, ExtensionValidator>([
  ...SYNC_EXTENSIONS,
  [WATCH_TYPE, (m) => parseWatchMessage(m) !== null],
]);
