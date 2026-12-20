// A manual clock for tests: timers run only when advance() moves time past them. Real promises (such
// as SubtleCrypto hashing) still settle on the real event loop, so run() advances in steps and yields
// to it in between.

import type { Clock } from './channel.ts';

interface Timer {
  id: number;
  at: number;
  seq: number;
  fn: () => void;
}

export class FakeClock implements Clock {
  private t = 0;
  private seq = 0;
  private nextId = 1;
  private timers: Timer[] = [];

  now(): number {
    return this.t;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    const id = this.nextId++;
    this.timers.push({ id, at: this.t + Math.max(0, ms || 0), seq: this.seq++, fn });
    return id;
  }

  clearTimeout(handle: unknown): void {
    this.timers = this.timers.filter((x) => x.id !== handle);
  }

  get pending(): number {
    return this.timers.length;
  }

  /** Moves time forward by ms, running every timer that falls due, in order. */
  advance(ms: number): void {
    const target = this.t + ms;
    for (;;) {
      let next: Timer | null = null;
      for (const x of this.timers) if (x.at <= target && (!next || x.at < next.at || (x.at === next.at && x.seq < next.seq))) next = x;
      if (!next) break;
      this.timers = this.timers.filter((x) => x !== next);
      this.t = Math.max(this.t, next.at);
      next.fn();
    }
    this.t = target;
  }

  /** Advances ms in steps of stepMs, letting real promises settle between steps. */
  async run(ms: number, stepMs = 10): Promise<void> {
    let left = ms;
    while (left > 0) {
      const d = Math.min(stepMs, left);
      this.advance(d);
      left -= d;
      await realTick();
    }
  }

  /**
   * Runs in steps until cond() is true or maxMs of fake time passes, then waits up to realGraceMs of
   * real time without moving the clock (real work such as hashing a big window may still be running).
   * Returns whether cond() became true.
   */
  async until(cond: () => boolean, maxMs = 60_000, stepMs = 10, realGraceMs = 5000): Promise<boolean> {
    let waited = 0;
    while (!cond()) {
      if (waited >= maxMs) {
        const end = Date.now() + realGraceMs;
        while (!cond() && Date.now() < end) await new Promise((r) => setTimeout(r, 5));
        return cond();
      }
      this.advance(stepMs);
      waited += stepMs;
      await realTick();
    }
    return true;
  }
}

const immediate = (globalThis as unknown as { setImmediate?: (fn: () => void) => void }).setImmediate;

/** One turn of the real event loop (setImmediate in Node, so stepping stays fast). */
export const realTick = (): Promise<void> => new Promise((r) => (immediate ? immediate(r) : setTimeout(r, 0)));
