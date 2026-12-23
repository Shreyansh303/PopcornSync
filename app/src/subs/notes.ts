// Who-did-it notes for subtitles (docs/design/microcopy.md), merged when they come quickly: the same
// person and kind within 1.5 s update one note. A note stays 2.5 s.
import type { Clock } from '../net/channel.ts';
import { languageName } from './files.ts';
import type { SubsNote } from './session.ts';

export const NOTE_MS = 2500;
export const MERGE_MS = 1500;

export function noteText(n: SubsNote, peerName: string): string {
  const who = n.who === 'you' ? 'You' : peerName;
  if (n.kind === 'removed') return `${who} removed the subtitles`;
  if (n.kind === 'reset') return `${who} reset the subtitle timing`;
  if (n.kind === 'added') {
    const language = languageName(n.language);
    const did = n.instead ? 'changed' : 'added';
    return language ? `${who} ${did} subtitles: ${language}` : `${who} ${did} ${n.instead ? 'the ' : ''}subtitles`;
  }
  return `${who} moved subtitles ${(Math.abs(n.ms) / 1000).toFixed(1)} s ${n.ms < 0 ? 'earlier' : 'later'}`;
}

export interface ShownSubsNote {
  id: number;
  text: string;
}

export class NoteBoard {
  private note: { id: number; n: SubsNote; at: number } | null = null;
  private timer: unknown = null;
  private seq = 0;
  private readonly clock: Clock;
  private readonly peerName: () => string;
  private readonly show: (note: ShownSubsNote | null) => void;

  constructor(clock: Clock, peerName: () => string, show: (note: ShownSubsNote | null) => void) {
    this.clock = clock;
    this.peerName = peerName;
    this.show = show;
  }

  add(n: SubsNote): void {
    const last = this.note;
    const now = this.clock.now();
    const merge = last && last.n.kind === n.kind && last.n.who === n.who && now - last.at <= MERGE_MS;
    const before = merge && last.n.kind === 'timing' ? last.n.ms : 0;
    const merged: SubsNote = n.kind === 'timing' ? { ...n, ms: n.ms + before } : n;
    this.note = { id: merge ? last.id : ++this.seq, n: merged, at: now };
    // Steps there and back again add up to nothing: nothing to tell.
    this.show(merged.kind === 'timing' && merged.ms === 0 ? null : { id: this.note.id, text: noteText(merged, this.peerName()) });
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = this.clock.setTimeout(() => this.show(null), NOTE_MS);
  }

  dispose(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
  }
}
