// What the watching screen makes of the sync session and the room: which card, which note. Pure.
import { formatTime, noteText, type SyncNote } from '../../sync/notes.ts';
import type { SyncPhase } from '../../sync/session.ts';
import { t } from '../strings.ts';
import type { Note } from './timing.ts';

/** The other side's position messages come once a second; older than this, they are not watching. */
export const PEER_FRESH_MS = 6000;

export type Trouble = 'reconnecting' | 'lost' | 'friend';

/**
 * What is wrong between the two while the movie is on. 'friend': the room is linked but their player is
 * not there (still loading, failed, or gone).
 */
export function troubleOf(s: { linked: boolean; phase: SyncPhase; solo: boolean; peerAgeMs: number | null }): Trouble | null {
  if (s.solo) return null;
  if (!s.linked) return s.phase === 'dropped-out' ? 'lost' : 'reconnecting';
  if (s.phase === 'dropped-out' || s.peerAgeMs === null || s.peerAgeMs > PEER_FRESH_MS) return 'friend';
  return null;
}

export interface Seats {
  /** This laptop's ticket colour and the other's: a made the room. */
  me: 'a' | 'b';
  them: 'a' | 'b';
  name: string;
  you: string;
}

/** A sync note as the chip and the words beside it. Null: nothing worth telling (the movie starting). */
export function syncNote(n: SyncNote, seats: Seats): Note | null {
  if (n.type === 'action' && n.kind === 'play' && n.at < 0.5 && !n.justAfter) return null;
  const note = split(`sync${n.id}`, noteText(n, seats.name), seats);
  if (n.type !== 'action') return note;
  if (n.kind !== 'seek') return { ...note, icon: n.kind };
  const back = n.from !== undefined && n.at < n.from;
  const from = n.from !== undefined && !n.merged && !n.justAfter ? ` from ${formatTime(n.from)}` : '';
  return {
    ...note,
    icon: back ? 'back' : 'ahead',
    ...(from && note.what.endsWith(from) ? { what: note.what.slice(0, -from.length), aside: from.trim() } : {}),
  };
}

/** "Alex paused at 1:12:03" into the name on the ticket and the rest. */
export function split(key: string, text: string, seats: Seats): Note {
  for (const [name, seat] of [[seats.you, seats.me], [seats.name, seats.them]] as const) {
    if (name && text.startsWith(`${name} `)) return { key, who: { seat, name }, what: text.slice(name.length + 1) };
  }
  return { key, who: null, what: text };
}

/** Overlapping or touching stretches of movie as one, in order. */
export function mergeRanges(ranges: readonly (readonly [number, number])[], gapSec = 0.5): [number, number][] {
  const out: [number, number][] = [];
  for (const [from, to] of [...ranges].sort((a, b) => a[0] - b[0])) {
    const last = out[out.length - 1];
    if (last && from <= last[1] + gapSec) last[1] = Math.max(last[1], to);
    else out.push([from, to]);
  }
  return out;
}

/** What the globe in the controls shows. */
export interface ConnectionNow {
  /** It is about the other laptop: this one has the file. */
  theirs: boolean;
  /** Seconds loaded from where the movie stands, or null while unknown. */
  aheadSec: number | null;
  /** The rest of the movie is loaded. */
  toEnd: boolean;
  /** Bytes per second of the movie on their way now, and what it needs on average. */
  bps: number;
  needBps: number | null;
}

/** More than this ahead: a slow moment cannot stop the movie. */
const PLENTY_SEC = 60;
/** Less than this, with less coming in than it needs: it may stop. */
const SHORT_SEC = 30;

export function connectionState(n: ConnectionNow): 'plenty' | 'fine' | 'short' {
  if (n.toEnd || (n.aheadSec ?? 0) >= PLENTY_SEC) return 'plenty';
  return n.needBps !== null && n.aheadSec !== null && n.aheadSec < SHORT_SEC && n.bps < n.needBps ? 'short' : 'fine';
}

export const mbps = (bytesPerSec: number): string => {
  const n = (bytesPerSec * 8) / 1e6;
  return n > 0 && n < 9.95 ? n.toFixed(1) : String(Math.round(n));
};

export function aheadText(n: ConnectionNow): string {
  if (n.toEnd) return t('conn.toEnd');
  if (n.aheadSec === null) return '–';
  const sec = Math.max(0, Math.floor(n.aheadSec));
  return sec < 60 ? t('conn.sec', { s: sec }) : t('conn.min', { m: Math.floor(sec / 60), s: sec % 60 });
}

export interface Picture {
  top: number;
  height: number;
  left: number;
  width: number;
}

/** The picture letterboxed to its own shape (width / height) inside a box. */
/**
 * The chat in the black bar under the picture: how many lines it has room for, without and with the box
 * to write in. Null: the bar is too thin for even one, and the chat goes over the picture.
 */
export function linesInBar(bar: number): { lines: number; writing: number } | null {
  if (bar < 40) return null;
  const fit = (room: number) => Math.max(0, Math.min(5, Math.floor(room / CHAT_LINE_PX)));
  return { lines: Math.max(1, fit(bar - 20)), writing: fit(bar - 60) };
}
const CHAT_LINE_PX = 25;

export function pictureIn(width: number, height: number, shape: number): Picture {
  const s = shape > 0 && Number.isFinite(shape) ? shape : 16 / 9;
  const w = Math.min(width, height * s);
  const h = Math.min(height, width / s);
  return { left: (width - w) / 2, top: (height - h) / 2, width: w, height: h };
}
