// The room this laptop is in: one versioned record in localStorage, checked on every read. All its rooms: rooms.ts.

import { isLaptop } from '../net/laptop.ts';
import { isKey } from './key.ts';
import { isProof } from './link.ts';
import { cleanText, MAX_NAME, MAX_NOTE } from './text.ts';

export const RECORD_KEY = 'popcornsync.room';

export interface RoomRecord {
  v: 1;
  key: string;
  /** This person's name. */
  me: string;
  /** The other person's latest known name; may be empty. */
  them: string;
  /** 'maker' made the room (person A, hosts); 'joiner' came by the link (person B). */
  role: 'maker' | 'joiner';
  /** The note on the invite; may be empty. */
  note: string;
  /** Keys of the rooms this one replaced, newest first: their chat history belongs to this one. */
  past?: string[];
  /** For the invite: proofs that this room's maker had those rooms (panels/carry.ts). */
  proofs?: string[];
  /** The other person's laptops, let in before (net/door.ts), the newest last. */
  laptops?: string[];
}

/** Most earlier rooms remembered. */
export const MAX_PAST = 4;
export const MAX_LAPTOPS = 8;

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** Each once; the oldest go when there are too many. */
export function withLaptops(list: readonly unknown[]): Pick<RoomRecord, 'laptops'> {
  const laptops = [...new Set(list.filter(isLaptop))].slice(-MAX_LAPTOPS);
  return laptops.length ? { laptops } : {};
}

/** What was stored, as a record; null when anything about it is wrong. */
export function toRecord(x: unknown): RoomRecord | null {
  const r = x as Partial<Record<keyof RoomRecord, unknown>> | null | undefined;
  if (!r || r.v !== 1 || typeof r.key !== 'string' || !isKey(r.key)) return null;
  if (r.role !== 'maker' && r.role !== 'joiner') return null;
  if (typeof r.them !== 'string' || typeof r.note !== 'string') return null;
  const me = cleanText(r.me, MAX_NAME);
  if (!me) return null;
  const list = (l: unknown, ok: (s: string) => boolean) => (Array.isArray(l) ? l.filter((s): s is string => typeof s === 'string' && ok(s)).slice(0, MAX_PAST) : []);
  const past = list(r.past, isKey);
  const proofs = list(r.proofs, isProof);
  return {
    v: 1, key: r.key, me, them: cleanText(r.them, MAX_NAME), role: r.role, note: cleanText(r.note, MAX_NOTE),
    ...(past.length ? { past } : {}),
    ...(proofs.length ? { proofs } : {}),
    ...withLaptops(Array.isArray(r.laptops) ? r.laptops : []),
  };
}

/** A broken record counts as none. */
export function parseRecord(raw: string | null): RoomRecord | null {
  if (!raw) return null;
  try {
    return toRecord(JSON.parse(raw));
  } catch {
    return null;
  }
}

/** The page's localStorage, or null when the browser blocks it. A full one can still be read. */
export function pageStore(): Store | null {
  try {
    const s = window.localStorage;
    s.getItem(RECORD_KEY);
    return s;
  } catch {
    return null;
  }
}

/** The tab's own storage: it goes through a reload, and is gone with the tab. */
export function tabStore(): Store | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

export function loadRecord(store: Store | null): RoomRecord | null {
  try {
    return parseRecord(store?.getItem(RECORD_KEY) ?? null);
  } catch {
    return null;
  }
}

export function dropRecord(store: Store | null): void {
  try {
    store?.removeItem(RECORD_KEY);
  } catch {
    // Blocked: nothing was saved either.
  }
}

const INSIDE_KEY = 'popcornsync.inside';

/** Whether this tab is in its room. Kept for the tab only, so that a reload stays there and a new tab starts with the rooms. */
export function tabInside(): boolean {
  try {
    return window.sessionStorage.getItem(INSIDE_KEY) === '1';
  } catch {
    return false;
  }
}

export function setTabInside(): void {
  try {
    window.sessionStorage.setItem(INSIDE_KEY, '1');
  } catch {
    // Blocked: a reload shows the rooms, or the link in the address bar.
  }
}

export function leaveTabInside(): void {
  try {
    window.sessionStorage.removeItem(INSIDE_KEY);
  } catch {
    // Blocked: nothing was kept.
  }
}

/** False when it could not be written (storage blocked or full). */
export function saveRecord(store: Store | null, record: RoomRecord): boolean {
  if (!store) return false;
  try {
    store.setItem(RECORD_KEY, JSON.stringify(record));
    return true;
  } catch {
    return false;
  }
}
