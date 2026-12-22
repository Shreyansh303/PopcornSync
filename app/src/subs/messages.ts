// Subtitles on the wire: one `subs` extension message on the control channel.
//
//   state: the movie, the shared file and timing registers, and whether the sender holds the file's
//          bytes. Sent on every (re)connect and on every change. `need`: send me yours too.
//   get:   one page of a file, from a byte offset (which also acknowledges the page before).
//   page:  that page, base64.
//   none:  the sender does not hold that file.
import type { ExtensionValidator, Role } from '../net/protocol.ts';
import { MAX_SRT_BYTES } from './srt.ts';

export const SUBS_TYPE = 'subs' as const;
/** Bytes in a page: 12,000 characters of base64 (control messages stop at 16 KiB). */
export const PAGE_BYTES = 9000;
export const MAX_FILE_NAME = 200;
/** The furthest the timing moves. */
export const MAX_OFFSET_MS = 600_000;
const MAX_REV = 8e15;

/** A change's place in the order: the higher counter wins, then the higher author id. */
export interface Stamp {
  rev: number;
  by: string;
}

export interface FileReg extends Stamp {
  /** SHA-256 of the file's bytes; null: the subtitles were removed. */
  id: string | null;
  name: string;
  language: string | null;
  size: number;
  /** Who made this change. */
  from: Role;
}

export interface TimeReg extends Stamp {
  /** Positive: later than the file says. */
  ms: number;
  /** The file this timing belongs to; it does not carry over to another. */
  of: string;
  reset: boolean;
  from: Role;
}

export interface SharedState {
  /** Null until the host's movie is known. */
  movie: string | null;
  file: FileReg | null;
  time: TimeReg | null;
}

export type SubsWire =
  | ({ k: 'state'; have: boolean; need: boolean } & SharedState)
  | { k: 'get'; id: string; from: number }
  | { k: 'page'; id: string; from: number; data: string }
  | { k: 'none'; id: string };

export const newer = (a: Stamp | null, b: Stamp | null): boolean => a !== null && (b === null || a.rev > b.rev || (a.rev === b.rev && a.by > b.by));

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const int = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;
const SHA_RE = /^[0-9a-f]{64}$/;
const AUTHOR_RE = /^[0-9a-f]{16}$/;
const MOVIE_RE = /^[0-9a-f]{32}$/;
const LANG_RE = /^[a-z]{2,3}(-[A-Z]{2})?$/;
const B64_RE = /^[A-Za-z0-9+/]*={0,2}$/;
const sha = (x: unknown): x is string => typeof x === 'string' && SHA_RE.test(x);
const role = (x: unknown): x is Role => x === 'host' || x === 'viewer';
const stamped = (x: Obj) => int(x.rev, 1, MAX_REV) && typeof x.by === 'string' && AUTHOR_RE.test(x.by) && role(x.from);

function parseFile(x: unknown): FileReg | null {
  if (!isObj(x) || !stamped(x)) return null;
  const { rev, by, id, name, language, size, from } = x as unknown as FileReg;
  if (id !== null && !sha(id)) return null;
  if (typeof name !== 'string' || name.length > MAX_FILE_NAME || /[\u0000-\u001f\u007f]/.test(name)) return null;
  if (language !== null && !(typeof language === 'string' && LANG_RE.test(language))) return null;
  if (!int(size, 0, MAX_SRT_BYTES)) return null;
  return { rev, by, id, name, language, size, from };
}

function parseTime(x: unknown): TimeReg | null {
  if (!isObj(x) || !stamped(x)) return null;
  const { rev, by, ms, of, reset, from } = x as unknown as TimeReg;
  if (!int(ms, -MAX_OFFSET_MS, MAX_OFFSET_MS) || !sha(of) || typeof reset !== 'boolean') return null;
  return { rev, by, ms, of, reset, from };
}

/** The message, or null when anything about it is wrong. Never throws. */
export function parseSubsWire(m: unknown): SubsWire | null {
  if (!isObj(m) || m.t !== SUBS_TYPE) return null;
  switch (m.k) {
    case 'state': {
      const { movie, have, need } = m;
      if (movie !== null && !(typeof movie === 'string' && MOVIE_RE.test(movie))) return null;
      const file = m.file === null ? null : parseFile(m.file);
      const time = m.time === null ? null : parseTime(m.time);
      if ((m.file !== null && !file) || (m.time !== null && !time) || typeof have !== 'boolean' || typeof need !== 'boolean') return null;
      return { k: 'state', movie, file, time, have, need };
    }
    case 'get':
      return sha(m.id) && int(m.from, 0, MAX_SRT_BYTES) ? { k: 'get', id: m.id, from: m.from } : null;
    case 'page': {
      const { id, from, data } = m;
      if (!sha(id) || !int(from, 0, MAX_SRT_BYTES) || typeof data !== 'string' || data.length > (PAGE_BYTES / 3) * 4) return null;
      return data.length % 4 === 0 && B64_RE.test(data) ? { k: 'page', id, from, data } : null;
    }
    case 'none':
      return sha(m.id) ? { k: 'none', id: m.id } : null;
    default:
      return null;
  }
}

export function toBase64(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes));
}

export function fromBase64(data: string): Uint8Array<ArrayBuffer> | null {
  try {
    return Uint8Array.from(atob(data), (c) => c.charCodeAt(0));
  } catch {
    return null;
  }
}

export const SUBS_EXTENSIONS: ReadonlyMap<string, ExtensionValidator> = new Map<string, ExtensionValidator>([[SUBS_TYPE, (m) => parseSubsWire(m) !== null]]);
