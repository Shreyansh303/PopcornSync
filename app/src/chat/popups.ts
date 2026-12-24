// The pop-up lane: at most three messages, each for 5 s + 60 ms a character (up to 12 s), then a 600 ms
// fade. Hovering the lane holds every message in it.
import type { Clock } from '../net/channel.ts';
import { textLength } from './messages.ts';

export const POPUP_MAX = 3;
export const POPUP_FADE_MS = 600;
/** Of the other side's, at most this many in this long: the rest is in the history. */
export const POPUP_MOST = 30;
export const POPUP_MOST_MS = 30_000;
export const popupMs = (text: string): number => Math.min(12_000, 5000 + 60 * textLength(text));

export interface Popup {
  id: string;
  fading: boolean;
}

interface Entry extends Popup {
  showMs: number;
  /** Time left before the fade, as of `since`. */
  left: number;
  since: number;
  timer: unknown;
}

export class PopupLane {
  private entries: Entry[] = [];
  private came: number[] = [];
  private held = false;
  private readonly clock: Clock;
  private readonly onChange: (list: Popup[]) => void;

  constructor(clock: Clock, onChange: (list: Popup[]) => void) {
    this.clock = clock;
    this.onChange = onChange;
  }

  list(): Popup[] {
    return this.entries.map(({ id, fading }) => ({ id, fading }));
  }

  add(id: string, text: string, theirs = false): void {
    if (theirs) {
      const now = this.clock.now();
      this.came = this.came.filter((at) => now - at < POPUP_MOST_MS);
      if (this.came.length >= POPUP_MOST) return;
      this.came.push(now);
    }
    const showMs = popupMs(text);
    const e: Entry = { id, fading: false, showMs, left: showMs, since: this.clock.now(), timer: null };
    this.entries.push(e);
    while (this.entries.length > POPUP_MAX) this.clear(this.entries.shift()!);
    if (!this.held) this.start(e);
    this.changed();
  }

  hold(held: boolean): void {
    if (held === this.held) return;
    this.held = held;
    for (const e of this.entries) {
      if (held) {
        this.clear(e);
        // One already fading comes back, and gets its fade again once let go.
        e.left = e.fading ? 0 : Math.max(0, e.left - (this.clock.now() - e.since));
        e.fading = false;
      } else {
        e.since = this.clock.now();
        this.start(e);
      }
    }
    this.changed();
  }

  /** Drops the ones that no longer exist (deleted history). */
  retain(exists: (id: string) => boolean): void {
    this.entries.filter((e) => !exists(e.id)).forEach((e) => this.clear(e));
    this.entries = this.entries.filter((e) => exists(e.id));
    if (!this.entries.length) this.held = false;
    this.changed();
  }

  dispose(): void {
    this.entries.forEach((e) => this.clear(e));
    this.entries = [];
  }

  private start(e: Entry): void {
    e.timer = this.clock.setTimeout(() => {
      e.fading = true;
      e.timer = this.clock.setTimeout(() => {
        this.entries = this.entries.filter((x) => x !== e);
        this.changed();
      }, POPUP_FADE_MS);
      this.changed();
    }, e.left);
  }

  private clear(e: Entry): void {
    if (e.timer !== null) this.clock.clearTimeout(e.timer);
    e.timer = null;
  }

  private changed(): void {
    this.onChange(this.list());
  }
}
