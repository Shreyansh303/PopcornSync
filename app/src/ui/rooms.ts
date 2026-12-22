// The rooms this laptop knows, the last used first, so that each is one press away. The room in use stays
// where it always was (record.ts); this list has all of them, that one included. The links hold the keys, so
// the list never leaves this laptop.
import { toRecord, type RoomRecord, type Store } from './record.ts';

export const ROOMS_KEY = 'popcornsync.rooms';
/** Past this many the one not used for longest goes. */
export const MAX_ROOMS = 50;

export interface KnownRoom extends RoomRecord {
  /** When this laptop was last in it, ms since 1970. */
  usedAt: number;
}

/** Broken entries are left out. current: the room in use, there even when the list was made without it. */
export function loadRooms(store: Store | null, current: RoomRecord | null = null, now = Date.now()): KnownRoom[] {
  let list: unknown = null;
  try {
    const saved = JSON.parse(store?.getItem(ROOMS_KEY) ?? 'null') as { v?: unknown; rooms?: unknown } | null;
    if (saved?.v === 1) list = saved.rooms;
  } catch {
    // None, then.
  }
  const rooms: KnownRoom[] = [];
  for (const x of Array.isArray(list) ? list : []) {
    const record = toRecord(x);
    if (!record) continue;
    const at = (x as { usedAt?: unknown }).usedAt;
    const usedAt = typeof at === 'number' && Number.isFinite(at) && at >= 0 ? at : 0;
    const known = rooms.find((r) => r.key === record.key);
    if (!known) rooms.push({ ...record, usedAt });
  }
  if (current) {
    const at = rooms.findIndex((r) => r.key === current.key);
    if (at < 0) rooms.push({ ...current, usedAt: now });
    else rooms[at] = { ...current, usedAt: rooms[at]!.usedAt };
  }
  return rooms.sort((a, b) => b.usedAt - a.usedAt).slice(0, MAX_ROOMS);
}

function save(store: Store | null, rooms: KnownRoom[]): void {
  try {
    store?.setItem(ROOMS_KEY, JSON.stringify({ v: 1, rooms }));
  } catch {
    // Storage blocked or full: the page says so already for the room itself (App.tsx).
  }
}

/** The room is being used now: on top of the list, as `record` has it. Returns the list. */
export function rememberRoom(store: Store | null, record: RoomRecord, now = Date.now()): KnownRoom[] {
  const rooms = [{ ...record, usedAt: now }, ...loadRooms(store).filter((r) => r.key !== record.key)].slice(0, MAX_ROOMS);
  save(store, rooms);
  return rooms;
}

export function forgetRoom(store: Store | null, key: string): void {
  save(store, loadRooms(store).filter((r) => r.key !== key));
}
