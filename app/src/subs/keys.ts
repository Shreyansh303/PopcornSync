// Subtitle keys: C shows or hides them, [ and ] move them 0.1 s earlier or later (held: every 250 ms
// after 500 ms). Off while a text field has focus or a confirm dialog is open.
import { isTextField, type KeyLike } from '../chat/keys.ts';
import type { Clock } from '../net/channel.ts';

export const STEP_MS = 100;
export const HOLD_DELAY_MS = 500;
export const HOLD_EVERY_MS = 250;

export type SubsKey = 'toggle' | 'earlier' | 'later' | null;

export function subsKeyAction(e: KeyLike, confirming = false): SubsKey {
  if (confirming || e.ctrlKey || e.metaKey || e.altKey || isTextField(e.target)) return null;
  if (e.key === '[') return 'earlier';
  if (e.key === ']') return 'later';
  return (e.key === 'c' || e.key === 'C') && !e.repeat ? 'toggle' : null;
}

/** Steps once at once, then while held. The keyboard's own repeat is not used. */
export class Holder {
  private timer: unknown = null;
  private held: string | null = null;
  private readonly clock: Clock;
  private readonly released: () => void;

  constructor(clock: Clock, released: () => void = () => {}) {
    this.clock = clock;
    this.released = released;
  }

  down(key: string, step: () => void): void {
    if (this.held === key) return;
    this.up();
    this.held = key;
    step();
    const again = (ms: number) => {
      this.timer = this.clock.setTimeout(() => {
        step();
        again(HOLD_EVERY_MS);
      }, ms);
    };
    again(HOLD_DELAY_MS);
  }

  up(): void {
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    this.timer = null;
    if (this.held === null) return;
    this.held = null;
    this.released();
  }
}
