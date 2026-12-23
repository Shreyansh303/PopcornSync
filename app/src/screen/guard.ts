// How much of the line a shared screen may take, going by how long its packets are on their way. Pure.
//
// Chrome's own judge of a line goes by the timing of single packets. Over a phone's 5G that timing jumps
// about all the time, and the judge takes it for a full line, again and again, down to 2 pictures a second on
// a line for 120 Mbps. So the picture's connection goes by lost packets alone (byLossOnly in quality.ts).
// That has one weakness: a slow router can keep seconds of packets waiting before it loses the first. This
// watches for that: when the way there and back stays much longer than it was, less is sent until it is short again.

/** Longer by this than the shortest way of late, twice running: packets are waiting somewhere. */
const WAITING_MS = 200;
const CALM_MS = 100;
const LOOKS_WAITING = 2;
/** After going down, the queue gets this many looks to empty. */
const LOOKS_AFTER = 3;
const LOOKS_CALM = 5;
/** The shortest way is the shortest of this many looks: a line can also change for good. */
const LOOKS_KEPT = 60;
const DOWN = 0.7;
const UP = 1.15;
export const LEAST_BPS = 500_000;

export class SpeedGuard {
  /** Bits a second the picture may take; what was asked for when nothing is wrong. */
  cap = Infinity;
  private readonly ways: number[] = [];
  private waiting = 0;
  private calm = 0;
  private rest = 0;

  /** Once a second: the way there and back, what is being sent, and the most the chosen quality takes. True when `cap` changed. */
  look(rttMs: number, sentBps: number, most: number): boolean {
    this.ways.push(rttMs);
    if (this.ways.length > LOOKS_KEPT) this.ways.shift();
    const over = rttMs - Math.min(...this.ways);
    if (this.rest > 0) {
      this.rest--;
      return false;
    }
    this.waiting = over > WAITING_MS ? this.waiting + 1 : 0;
    this.calm = over < CALM_MS ? this.calm + 1 : 0;
    if (this.waiting >= LOOKS_WAITING) {
      this.waiting = 0;
      this.rest = LOOKS_AFTER;
      const now = Math.min(this.cap, most, sentBps > 0 ? sentBps : Infinity);
      const next = Math.max(LEAST_BPS, now * DOWN);
      if (next === this.cap) return false;
      this.cap = next;
      return true;
    }
    if (this.cap === Infinity || this.calm < LOOKS_CALM) return false;
    this.calm = 0;
    this.cap *= UP;
    if (this.cap >= most) this.cap = Infinity;
    return true;
  }
}
