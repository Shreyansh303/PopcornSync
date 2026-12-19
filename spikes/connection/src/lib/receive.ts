// Receiver-side checks: sequence order and stalls (gaps between arriving bulk messages).

export interface SeqReport {
  received: number;
  /** Number of jumps forward (each jump is one gap, however many messages it skipped). */
  gaps: number;
  /** Messages skipped by those jumps, plus any the sender reported but that never arrived. */
  missing: number;
  /** Messages that arrived with a sequence number at or below one already seen. */
  outOfOrder: number;
  /** Sender's count from its end message, if it arrived. */
  expected: number | null;
}

export class SeqTracker {
  private next = 0;
  private received = 0;
  private gaps = 0;
  private skipped = 0;
  private outOfOrder = 0;
  private expected: number | null = null;

  /** Feeds one sequence number; returns 'gap' or 'out-of-order' when the order is wrong. */
  push(seq: number): 'ok' | 'gap' | 'out-of-order' {
    this.received++;
    if (seq === this.next) {
      this.next++;
      return 'ok';
    }
    if (seq > this.next) {
      this.gaps++;
      this.skipped += seq - this.next;
      this.next = seq + 1;
      return 'gap';
    }
    this.outOfOrder++;
    return 'out-of-order';
  }

  /** Records how many messages the sender says it sent. */
  setExpected(sentMsgs: number): void {
    this.expected = sentMsgs;
  }

  get receivedCount(): number {
    return this.received;
  }

  report(): SeqReport {
    // Messages missing at the tail (after the highest seen) are not covered by gaps.
    const tail = this.expected === null ? 0 : Math.max(0, this.expected - this.next);
    return {
      received: this.received,
      gaps: this.gaps,
      missing: this.skipped + tail,
      outOfOrder: this.outOfOrder,
      expected: this.expected,
    };
  }
}

export interface Stall {
  /** performance.now() of the last message before the gap. */
  from: number;
  ms: number;
}

export interface StallReport {
  count: number;
  longestMs: number;
  /** Longest gap between messages, stall or not. */
  longestGapMs: number;
  stalls: Stall[];
}

export class StallDetector {
  private last: number | null = null;
  private longestGap = 0;
  private readonly stalls: Stall[] = [];
  private readonly thresholdMs: number;

  constructor(thresholdMs = 1000) {
    this.thresholdMs = thresholdMs;
  }

  /** Call on every received message; returns the stall it ended, if any. */
  onData(now: number): Stall | null {
    let stall: Stall | null = null;
    if (this.last !== null) {
      const gap = now - this.last;
      if (gap > this.longestGap) this.longestGap = gap;
      if (gap > this.thresholdMs) {
        stall = { from: this.last, ms: gap };
        this.stalls.push(stall);
      }
    }
    this.last = now;
    return stall;
  }

  /** Counts the trailing gap up to `now` (for a run that ended abnormally, when data should still have been flowing). */
  closeTrailing(now: number): void {
    if (this.last === null) return;
    const gap = now - this.last;
    if (gap > this.longestGap) this.longestGap = gap;
    if (gap > this.thresholdMs) this.stalls.push({ from: this.last, ms: gap });
    this.last = now;
  }

  report(): StallReport {
    const longestMs = this.stalls.reduce((m, s) => Math.max(m, s.ms), 0);
    return { count: this.stalls.length, longestMs, longestGapMs: this.longestGap, stalls: this.stalls.slice(0, 1000) };
  }
}
