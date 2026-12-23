// Where a movie was left, for each room, so that the two can carry on another evening. Kept on both laptops,
// so either of them can host the next time. The movie is known by subs/files.ts movieKey: the same file.
import { MAX_TITLE, MAX_TRACK } from './night/messages.ts';
import { isKey } from './key.ts';
import type { Store } from './record.ts';
import { cleanText } from './text.ts';

export const SPOTS_KEY = 'popcornsync.spots';
/** Movies remembered in a room, the last watched first. */
export const MAX_SPOTS = 20;
/** Less than this into a movie is its beginning. */
export const MIN_SPOT_SEC = 60;
/** From here on it is the credits: the movie was seen. */
export const SEEN_SHARE = 0.95;

export interface Spot {
  /** movieKey of the file. */
  movie: string;
  title: string;
  /** Movie seconds. */
  sec: number;
  durationSec: number;
  /** When, ms since 1970. */
  at: number;
  /** The file was on this laptop. */
  mine: boolean;
  /** Seconds both had been watching, as the host counted; for the end screen. */
  togetherSec: number;
  /** The sound track chosen for it, by its number in the file. */
  sound?: number;
}

const num = (x: unknown, hi: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= 0 && x <= hi;

function toSpot(x: unknown): Spot | null {
  const s = x as Partial<Record<keyof Spot, unknown>> | null | undefined;
  if (!s || typeof s.movie !== 'string' || !/^[0-9a-f]{32}$/.test(s.movie)) return null;
  const title = cleanText(s.title, MAX_TITLE);
  if (!title || !num(s.sec, 1e6) || !num(s.durationSec, 1e6) || !num(s.at, 8e15) || !num(s.togetherSec, 1e6)) return null;
  return { movie: s.movie, title, sec: s.sec, durationSec: s.durationSec, at: s.at, mine: s.mine === true, togetherSec: s.togetherSec, ...(num(s.sound, MAX_TRACK) ? { sound: s.sound } : {}) };
}

function load(store: Store | null): Record<string, Spot[]> {
  const rooms: Record<string, Spot[]> = {};
  try {
    const saved = JSON.parse(store?.getItem(SPOTS_KEY) ?? 'null') as { v?: unknown; rooms?: unknown } | null;
    if (saved?.v !== 1 || typeof saved.rooms !== 'object' || saved.rooms === null) return rooms;
    for (const [key, list] of Object.entries(saved.rooms)) {
      if (!isKey(key) || !Array.isArray(list)) continue;
      const spots = list.map(toSpot).filter((s): s is Spot => s !== null).slice(0, MAX_SPOTS);
      if (spots.length) rooms[key] = spots;
    }
  } catch {
    // None, then.
  }
  return rooms;
}

/** Reads, changes one room's spots, and writes. Another tab may have written since. */
function change(store: Store | null, fn: (rooms: Record<string, Spot[]>) => void): void {
  const rooms = load(store);
  fn(rooms);
  try {
    store?.setItem(SPOTS_KEY, JSON.stringify({ v: 1, rooms }));
  } catch {
    // Storage blocked or full: the movie starts from the beginning next time.
  }
}

/** The movies left unfinished in a room, the last watched first. */
export const spotsOf = (store: Store | null, room: string): Spot[] => load(store)[room] ?? [];

/** Whether a place in a movie is worth coming back to. */
export const worthKeeping = (sec: number, durationSec: number): boolean => sec >= MIN_SPOT_SEC && sec < durationSec * SEEN_SHARE;

export function saveSpot(store: Store | null, room: string, spot: Spot): void {
  change(store, (rooms) => (rooms[room] = [spot, ...(rooms[room] ?? []).filter((s) => s.movie !== spot.movie)].slice(0, MAX_SPOTS)));
}

/** The movie was seen to its end. */
export function dropSpot(store: Store | null, room: string, movie: string): void {
  if (!spotsOf(store, room).some((s) => s.movie === movie)) return;
  change(store, (rooms) => {
    rooms[room] = rooms[room]!.filter((s) => s.movie !== movie);
    if (!rooms[room].length) delete rooms[room];
  });
}

/** The room is gone; `to`: the one in its place, which goes on with its movies. */
export function moveSpots(store: Store | null, from: string, to: string | null = null): void {
  if (!spotsOf(store, from).length) return;
  change(store, (rooms) => {
    if (to) rooms[to] = [...(rooms[to] ?? []), ...rooms[from]!].slice(0, MAX_SPOTS);
    delete rooms[from];
  });
}
