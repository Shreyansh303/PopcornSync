// Chat on the wire: one `chat` extension message on the control channel.
//
//   msg:    a page of messages (one at a time; the next goes once this one is acknowledged).
//           `fresh` marks a message the sender has not had acknowledged yet: it pops up over the movie.
//           The others are history the receiver is missing.
//   ack:    the ids of a page that arrived.
//   sync:   sent on every (re)connect and after a delete: who this side is, what it has (ranges of
//           sequence numbers per author) and what has been deleted. `need`: send me yours too.
//   typing: this side is typing, or stopped.
import type { ExtensionValidator } from '../net/protocol.ts';

export const CHAT_TYPE = 'chat' as const;
export const MAX_CHAT_CHARS = 500;
export const MAX_MOVIE_CHARS = 120;
/** Most messages in one page, and most characters of their JSON (control messages stop at 16 KiB). */
export const PAGE_MESSAGES = 16;
export const PAGE_CHARS = 12_000;
/** Most ranges in one sync, and authors in a delete mark. */
export const MAX_RANGES = 500;
export const MAX_AUTHORS = 32;
const MAX_SEQ = 0x7fffffff;
const MAX_TS = 4e12;

export interface ChatMessage {
  /** 32 hex digits, unique. */
  id: string;
  /** The sender's chat identity, 16 hex digits, kept with the history. */
  from: string;
  /** 1, 2, 3... per sender. */
  seq: number;
  /** ms since 1970, never earlier than anything the sender had seen: the order on both sides. */
  ts: number;
  text: string;
  /** Movie position in seconds when written; null outside the movie. */
  at: number | null;
  /** Tonight's movie (its cleaned title) when written, for the history's day headings. */
  movie?: string;
  /** The sender's seal (seal.ts): only the sender can tell whether it is right. */
  seal?: string;
}

/**
 * Everything of `upto[author]` and below is deleted. An author not listed was never seen by the deleter,
 * so nothing of theirs is; only when the list is full does everything up to `at` count as deleted.
 */
export interface Cleared {
  at: number;
  upto: Record<string, number>;
}

/** Per author, the sequence numbers held, as [first, last] ranges. */
export type Have = Record<string, [number, number][]>;

export type ChatWire =
  | { k: 'msg'; msgs: (ChatMessage & { fresh: boolean })[]; rejected: number }
  | { k: 'ack'; ids: string[] }
  | { k: 'sync'; self: string; have: Have; cleared: Cleared; need: boolean }
  | { k: 'typing'; on: boolean };

/** Characters as a person counts them (an emoji is one). */
export const textLength = (s: string): number => [...s].length;

/** What may be sent: trimmed, control characters made spaces, 1 to 500 characters. Null otherwise. */
export function cleanText(raw: string): string | null {
  const t = raw.replace(/[\u0000-\u001f\u007f]+/g, ' ').trim();
  return t.length > 0 && textLength(t) <= MAX_CHAT_CHARS ? t : null;
}

export const compareMessages = (a: ChatMessage, b: ChatMessage): number =>
  a.ts - b.ts || (a.from < b.from ? -1 : a.from > b.from ? 1 : a.seq - b.seq);

export const isDeleted = (m: ChatMessage, c: Cleared): boolean => {
  const upto = c.upto[m.from];
  return upto !== undefined ? m.seq <= upto : Object.keys(c.upto).length >= MAX_AUTHORS && m.ts <= c.at;
};

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const ID_RE = /^[0-9a-f]{32}$/;
const AUTHOR_RE = /^[0-9a-f]{16}$/;
const int = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isInteger(x) && x >= lo && x <= hi;

/** The message, or null when anything about it is wrong. */
export function parseChatMessage(x: unknown): ChatMessage | null {
  if (!isObj(x)) return null;
  const { id, from, seq, ts, text, at } = x;
  if (typeof id !== 'string' || !ID_RE.test(id) || typeof from !== 'string' || !AUTHOR_RE.test(from)) return null;
  if (!int(seq, 1, MAX_SEQ) || !int(ts, 1, MAX_TS)) return null;
  if (typeof text !== 'string' || text.length > MAX_CHAT_CHARS * 2 || cleanText(text) !== text) return null;
  if (at !== null && !(typeof at === 'number' && at >= 0 && at <= 1e6)) return null;
  // A title that is not one is left out: the message itself is fine.
  const movie = typeof x.movie === 'string' && x.movie.length <= MAX_MOVIE_CHARS * 2 ? cleanText(x.movie) : null;
  const seal = typeof x.seal === 'string' && ID_RE.test(x.seal) ? x.seal : null;
  return { id, from, seq, ts, text, at, ...(movie ? { movie } : {}), ...(seal ? { seal } : {}) };
}

export function parseCleared(x: unknown): Cleared | null {
  if (!isObj(x) || !int(x.at, 0, MAX_TS) || !isObj(x.upto)) return null;
  const entries = Object.entries(x.upto);
  if (entries.length > MAX_AUTHORS || !entries.every(([a, n]) => AUTHOR_RE.test(a) && int(n, 0, MAX_SEQ))) return null;
  return { at: x.at, upto: Object.fromEntries(entries) as Record<string, number> };
}

function parseHave(x: unknown): Have | null {
  if (!isObj(x)) return null;
  const have: Have = {};
  let total = 0;
  for (const [author, ranges] of Object.entries(x)) {
    if (!AUTHOR_RE.test(author) || !Array.isArray(ranges)) return null;
    total += ranges.length;
    if (total > MAX_RANGES) return null;
    if (!ranges.every((r) => Array.isArray(r) && r.length === 2 && int(r[0], 1, MAX_SEQ) && int(r[1], r[0], MAX_SEQ))) return null;
    have[author] = ranges.map((r: [number, number]) => [r[0], r[1]]);
  }
  return have;
}

/** The message, or null when malformed. A bad entry in a page is left out and counted. Never throws. */
export function parseChatWire(m: unknown): ChatWire | null {
  if (!isObj(m) || m.t !== CHAT_TYPE) return null;
  switch (m.k) {
    case 'msg': {
      if (!Array.isArray(m.msgs) || m.msgs.length === 0 || m.msgs.length > PAGE_MESSAGES) return null;
      const msgs: (ChatMessage & { fresh: boolean })[] = [];
      for (const raw of m.msgs) {
        const msg = parseChatMessage(raw);
        if (msg) msgs.push({ ...msg, fresh: (raw as Obj).fresh === true });
      }
      return { k: 'msg', msgs, rejected: m.msgs.length - msgs.length };
    }
    case 'ack':
      return Array.isArray(m.ids) && m.ids.length <= PAGE_MESSAGES && m.ids.every((i) => typeof i === 'string' && ID_RE.test(i)) ? { k: 'ack', ids: [...(m.ids as string[])] } : null;
    case 'sync': {
      const cleared = parseCleared(m.cleared);
      const have = parseHave(m.have);
      if (typeof m.self !== 'string' || !AUTHOR_RE.test(m.self) || !cleared || !have || typeof m.need !== 'boolean') return null;
      return { k: 'sync', self: m.self, have, cleared, need: m.need };
    }
    case 'typing':
      return typeof m.on === 'boolean' ? { k: 'typing', on: m.on } : null;
    default:
      return null;
  }
}

export const CHAT_EXTENSIONS: ReadonlyMap<string, ExtensionValidator> = new Map<string, ExtensionValidator>([[CHAT_TYPE, (m) => parseChatWire(m) !== null]]);
