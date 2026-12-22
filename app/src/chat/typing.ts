// The writing side of the typing indicator: on after 1 s of typing, off 3 s after the last key.
import type { Clock } from '../net/channel.ts';

export const TYPING_SHOW_MS = 1000;
export const TYPING_IDLE_MS = 3000;

export class TypingSender {
  private showTimer: unknown = null;
  private idleTimer: unknown = null;
  private shown = false;
  private sentAt = 0;
  private readonly clock: Clock;
  private readonly send: (on: boolean) => void;

  constructor(clock: Clock, send: (on: boolean) => void) {
    this.clock = clock;
    this.send = send;
  }

  /** A key changed the text. */
  input(text: string): void {
    if (!text.trim()) return this.stop(true);
    if (this.idleTimer !== null) this.clock.clearTimeout(this.idleTimer);
    this.idleTimer = this.clock.setTimeout(() => this.stop(true), TYPING_IDLE_MS);
    if (this.shown) {
      // Said again now and then, so the other side does not let it expire.
      if (this.clock.now() - this.sentAt >= 1000) this.emit(true);
    } else {
      this.showTimer ??= this.clock.setTimeout(() => {
        this.shown = true;
        this.emit(true);
      }, TYPING_SHOW_MS);
    }
  }

  /** tell: say so to the other side (not needed when the message itself goes, or the link is gone). */
  stop(tell: boolean): void {
    if (this.showTimer !== null) this.clock.clearTimeout(this.showTimer);
    if (this.idleTimer !== null) this.clock.clearTimeout(this.idleTimer);
    this.showTimer = this.idleTimer = null;
    if (this.shown && tell) this.send(false);
    this.shown = false;
  }

  private emit(on: boolean): void {
    this.sentAt = this.clock.now();
    this.send(on);
  }
}
