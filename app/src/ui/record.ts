// The room this laptop remembers: one versioned record in localStorage, checked on every read.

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
}

/** Most earlier rooms remembered. */
export const MAX_PAST = 4;

export interface Store {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/** A broken record counts as none. */
export function parseRecord(raw: string | null): RoomRecord | null {
  if (!raw) return null;
  try {
    const r = JSON.parse(raw) as Partial<Record<keyof RoomRecord, unknown>> | null;
    if (!r || r.v !== 1 || typeof r.key !== 'string' || !isKey(r.key)) return null;
    if (r.role !== 'maker' && r.role !== 'joiner') return null;
    if (typeof r.them !== 'string' || typeof r.note !== 'string') return null;
    const me = cleanText(r.me, MAX_NAME);
    if (!me) return null;
    const list = (x: unknown, ok: (s: string) => boolean) => (Array.isArray(x) ? x.filter((s): s is string => typeof s === 'string' && ok(s)).slice(0, MAX_PAST) : []);
    const past = list(r.past, isKey);
    const proofs = list(r.proofs, isProof);
    return {
      v: 1, key: r.key, me, them: cleanText(r.them, MAX_NAME), role: r.role, note: cleanText(r.note, MAX_NOTE),
      ...(past.length ? { past } : {}),
      ...(proofs.length ? { proofs } : {}),
    };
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

export function loadRecord(store: Store | null): RoomRecord | null {
  try {
    return parseRecord(store?.getItem(RECORD_KEY) ?? null);
  } catch {
    return null;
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
