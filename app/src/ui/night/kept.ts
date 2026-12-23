// This tab's copy of the evening while a movie is on (share.ts), in sessionStorage. Checked on reading
// like a message from the other side.
import type { Store } from '../record.ts';
import { NIGHT_TYPE, parseNightWire } from './messages.ts';
import type { Kept } from './share.ts';

export const NIGHT_KEY = 'popcornsync.night';
/** A copy older than this is another evening's. */
export const KEPT_MS = 30 * 60_000;

export function keptNight(store: Store | null, room: string, now: () => number = Date.now): Kept {
  return {
    load() {
      try {
        const saved = JSON.parse(store?.getItem(NIGHT_KEY) ?? 'null') as { room?: unknown; at?: unknown; state?: object } | null;
        if (saved?.room !== room || typeof saved.at !== 'number' || Math.abs(now() - saved.at) > KEPT_MS) return null;
        const wire = parseNightWire({ ...saved.state, t: NIGHT_TYPE, k: 'state', need: false });
        if (!wire) return null;
        const { k: _k, need: _need, ...state } = wire;
        return state;
      } catch {
        return null;
      }
    },
    save(state) {
      try {
        if (state) store?.setItem(NIGHT_KEY, JSON.stringify({ room, at: now(), state }));
        else store?.removeItem(NIGHT_KEY);
      } catch {
        // Blocked or full: both reloading at once lands in the lobby.
      }
    },
  };
}
