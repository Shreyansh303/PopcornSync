// Who-did-it notes, as data, plus plain-English text in the words of docs/design/microcopy.md.
// The session emits a note with an id; a later note with the same id replaces it (a merge, or a
// "just after" learned when a crossing action arrived).

export type NoteKind = 'play' | 'pause' | 'seek';
export type Who = 'you' | 'them';

export interface NoteRef {
  kind: NoteKind;
  who: Who;
  /** seek: target, seconds. */
  to?: number;
}

export interface ActionNote {
  type: 'action';
  id: number;
  kind: NoteKind;
  who: Who;
  /** pause: where it paused; play: where it started; seek: the target. Seconds. */
  at: number;
  /** seek: where it jumped from. */
  from?: number;
  /** Several seeks by one person within 1.5 s, shown as one ("jumped back 30 s"). */
  merged: boolean;
  /** The other person acted less than 1 s before this one. */
  justAfter: NoteRef | null;
}

/** The other person is back after a link loss. missedSec: how far the one who was away jumped (0 if not at all). */
export interface BackNote {
  type: 'back';
  id: number;
  /** Who jumped to catch up: 'them' on the side that stayed (the host), 'you' on the side that was away. */
  jumped: Who;
  missedSec: number;
}

/** Viewer only: both changed something while apart, the host's state was kept and this side's changes were undone. */
export interface UndoneNote {
  type: 'undone';
  id: number;
}

export type SyncNote = ActionNote | BackNote | UndoneNote;

/** 4323 -> "1:12:03". Always h:mm:ss, as in the design. */
export function formatTime(sec: number): string {
  const s = Math.max(0, Math.floor(sec + 1e-6));
  const h = Math.floor(s / 3600);
  const m = Math.floor((s % 3600) / 60);
  return `${h}:${String(m).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}

/** 35 -> "35 s", 240 -> "4 min". */
export function formatDuration(sec: number): string {
  return sec < 60 ? `${Math.round(sec)} s` : `${Math.round(sec / 60)} min`;
}

const verb = (r: NoteRef): string => (r.kind === 'play' ? 'pressed play' : r.kind === 'pause' ? 'paused' : `jumped to ${formatTime(r.to ?? 0)}`);

/** The note as text. peer: the other person's name. */
export function noteText(note: SyncNote, peer: string): string {
  if (note.type === 'undone') return `You and ${peer} both changed something while disconnected, so ${peer}’s choice was kept`;
  if (note.type === 'back') {
    if (note.missedSec < 2) return `${peer} is back`;
    return note.jumped === 'them'
      ? `${peer} is back. They missed ${formatDuration(note.missedSec)}, so they’ve jumped to you.`
      : `${peer} is back. You missed ${formatDuration(note.missedSec)}, so you’ve jumped to ${peer}.`;
  }
  const who = note.who === 'you' ? 'You' : peer;
  if (note.justAfter) {
    const other = note.justAfter.who === 'you' ? 'you' : peer;
    return `${who} ${verb({ kind: note.kind, who: note.who, to: note.at })}, just after ${other} ${verb(note.justAfter)}`;
  }
  switch (note.kind) {
    case 'play':
      return `${who} pressed play`;
    case 'pause':
      return `${who} paused at ${formatTime(note.at)}`;
    case 'seek': {
      if (note.from === undefined) return `${who} jumped to ${formatTime(note.at)}`;
      const back = note.at < note.from;
      if (note.merged) return `${who} jumped ${back ? 'back' : 'ahead'} ${Math.round(Math.abs(note.at - note.from))} s`;
      return `${who} jumped ${back ? 'back' : 'ahead'} to ${formatTime(note.at)} from ${formatTime(note.from)}`;
    }
  }
}
