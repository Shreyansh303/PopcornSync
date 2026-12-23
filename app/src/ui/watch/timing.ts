// The watching screen's timings (docs/design/screens.md, "Timings"), on a Clock so that the tests run
// them on a fake one. Chat pop-ups, typing, held keys and subtitle notes have theirs in their engines.
import type { Clock } from '../../net/channel.ts';

export const HIDE_MS = 3000;
export const NOTE_MS = 2500;
export const NOTE_FADE_MS = 400;
export const DETAIL_MS = 10_000;
/** A page that reloads links again in about 3 s: trouble shorter than this gets no card. */
export const TROUBLE_GRACE_MS = 5000;

/** The controls and the pointer: hidden 3 s after the last move or key, unless something holds them. */
export class AutoHide {
  private readonly holds = new Set<string>();
  private timer: unknown = null;
  private shown = true;
  private readonly clock: Clock;
  private readonly onChange: (visible: boolean) => void;

  constructor(clock: Clock, onChange: (visible: boolean) => void) {
    this.clock = clock;
    this.onChange = onChange;
    this.arm();
  }

  get visible(): boolean {
    return this.shown;
  }

  /** A mouse move or a key press. */
  activity(): void {
    this.set(true);
    this.arm();
  }

  /** Paused, the pointer over them, a field with the focus, the timing bar open. */
  hold(name: string, on: boolean): void {
    if (on === this.holds.has(name)) return;
    if (on) this.holds.add(name);
    else this.holds.delete(name);
    if (on) this.set(true);
    this.arm();
  }

  dispose(): void {
    this.disarm();
  }

  private arm(): void {
    this.disarm();
    if (this.holds.size) return;
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      this.set(false);
    }, HIDE_MS);
  }

  private disarm(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private set(visible: boolean): void {
    if (visible === this.shown) return;
    this.shown = visible;
    this.onChange(visible);
  }
}

export interface Note {
  /** The same key again updates the note (a merge, a "just after" learned late). */
  key: string;
  /** Whose ticket colour, and the name on it; null for a note without one. */
  who: { seat: 'a' | 'b'; name: string } | null;
  what: string;
  /** Quieter words after it ("from 1:12:03"). */
  aside?: string;
  icon?: 'play' | 'pause' | 'back' | 'ahead' | 'micOff' | 'mic' | 'headphones' | 'headphonesOff' | 'volume';
}

export type ShownNote = Note & { fading: boolean };

/** One note at a time: 2.5 s, then a 400 ms fade. */
export class NoteSlot {
  private current: ShownNote | null = null;
  private timer: unknown = null;
  private readonly clock: Clock;
  private readonly onChange: (note: ShownNote | null) => void;

  constructor(clock: Clock, onChange: (note: ShownNote | null) => void) {
    this.clock = clock;
    this.onChange = onChange;
  }

  show(note: Note): void {
    this.set({ ...note, fading: false });
    this.after(NOTE_MS, () => {
      this.set({ ...note, fading: true });
      this.after(NOTE_FADE_MS, () => this.set(null));
    });
  }

  /** Takes a note back before its time (subtitle steps that add up to nothing). Not one already fading. */
  drop(prefix: string): void {
    if (!this.current || this.current.fading || !this.current.key.startsWith(prefix)) return;
    this.disarm();
    this.set(null);
  }

  dispose(): void {
    this.disarm();
  }

  private after(ms: number, fn: () => void): void {
    this.disarm();
    this.timer = this.clock.setTimeout(() => {
      this.timer = null;
      fn();
    }, ms);
  }

  private disarm(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
  }

  private set(note: ShownNote | null): void {
    this.current = note;
    this.onChange(note);
  }
}

/** True once something has been wrong, without a break, for longer than a reload takes. */
export class Grace {
  private since: number | null = null;

  update(wrong: boolean, now: number, graceMs = TROUBLE_GRACE_MS): boolean {
    if (!wrong) this.since = null;
    else this.since ??= now;
    return this.since !== null && now - this.since >= graceMs;
  }

  /** How long it has been wrong. */
  age(now: number): number {
    return this.since === null ? 0 : now - this.since;
  }
}

/** "Back in 2": whole seconds until the start, never 0. */
export const countdown = (startsAt: number, now: number): number => Math.max(1, Math.ceil((startsAt - now) / 1000));
