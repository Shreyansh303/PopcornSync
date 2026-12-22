// The host's tab out of sight (D16b): the tab's title says to keep it open, and on return after more than
// a minute a note says why. Also the one-time note at the first movie (hidden.start). Nothing here is
// ever shown on the viewer's side.

export const AWAY_MS = 60_000;
export const START_NOTE_KEY = 'popcornsync.keepOpenSeen';

export interface AwayInput {
  /** Hosting, and the movie is on. */
  hosting: boolean;
  /** The other person's player is there, as far as this laptop knows. */
  theyWatch: boolean;
  /** This tab cannot be seen. */
  hidden: boolean;
}

export interface AwayWorld {
  /** Wall clock, ms: it goes on while the laptop sleeps. */
  now(): number;
  /** Sets the tab's title, or gives back the one it had (null). */
  title(text: string | null): void;
  changed(): void;
  /** Whether the first-time note was shown in this browser before, and that it is now. */
  seen(): boolean;
  markSeen(): void;
}

export class HiddenWatch {
  /** The note to show: 'start' the first time, 'back' after being away. */
  note: 'start' | 'back' | null = null;
  private readonly world: AwayWorld;
  private readonly text: () => string;
  private since: number | null = null;
  private titled: string | null = null;

  constructor(world: AwayWorld, title: () => string) {
    this.world = world;
    this.text = title;
  }

  update({ hosting, theyWatch, hidden }: AwayInput): void {
    const want = hosting && hidden && theyWatch ? this.text() : null;
    if (want !== this.titled) {
      this.titled = want;
      this.world.title(want);
    }
    if (!hosting) {
      this.since = null;
      return this.set(null);
    }
    if (hidden) {
      this.since ??= this.world.now();
      return;
    }
    const away = this.since === null ? 0 : this.world.now() - this.since;
    this.since = null;
    if (this.note === null && !this.world.seen()) {
      this.world.markSeen();
      this.set('start');
    } else if (away > AWAY_MS) this.set('back');
  }

  dismiss(): void {
    this.set(null);
  }

  private set(note: HiddenWatch['note']): void {
    if (note === this.note) return;
    this.note = note;
    this.world.changed();
  }
}
