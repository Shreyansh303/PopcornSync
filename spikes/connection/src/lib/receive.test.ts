import { describe, expect, it } from 'vitest';
import { SeqTracker, StallDetector } from './receive.ts';

describe('SeqTracker', () => {
  it('a clean run has no gaps', () => {
    const s = new SeqTracker();
    for (let i = 0; i < 1000; i++) expect(s.push(i)).toBe('ok');
    s.setExpected(1000);
    expect(s.report()).toEqual({ received: 1000, gaps: 0, missing: 0, outOfOrder: 0, expected: 1000 });
  });

  it('counts each jump once and the messages it skipped', () => {
    const s = new SeqTracker();
    for (const seq of [0, 1, 2, 5, 6, 10]) s.push(seq);
    expect(s.report()).toMatchObject({ received: 6, gaps: 2, missing: 2 + 3, outOfOrder: 0 });
  });

  it('flags duplicates and reordering', () => {
    const s = new SeqTracker();
    expect([0, 1, 3, 2, 3, 4].map((x) => s.push(x))).toEqual(['ok', 'ok', 'gap', 'out-of-order', 'out-of-order', 'ok']);
    expect(s.report()).toMatchObject({ gaps: 1, missing: 1, outOfOrder: 2 });
  });

  it('counts a lost tail against the sender count', () => {
    const s = new SeqTracker();
    for (let i = 0; i < 90; i++) s.push(i);
    s.setExpected(100);
    expect(s.report()).toMatchObject({ gaps: 0, missing: 10 });
  });

  it('a missing first message is a gap', () => {
    const s = new SeqTracker();
    expect(s.push(1)).toBe('gap');
    expect(s.report()).toMatchObject({ gaps: 1, missing: 1 });
  });
});

describe('StallDetector', () => {
  it('records gaps over the threshold only', () => {
    const d = new StallDetector(1000);
    expect(d.onData(0)).toBeNull();
    expect(d.onData(999)).toBeNull();
    expect(d.onData(1999)).toBeNull(); // exactly 1000 ms is not over 1 s
    expect(d.onData(3500)).toEqual({ from: 1999, ms: 1501 });
    expect(d.onData(3510)).toBeNull();
    expect(d.onData(6000)).toEqual({ from: 3510, ms: 2490 });
    const r = d.report();
    expect(r.count).toBe(2);
    expect(r.longestMs).toBe(2490);
    expect(r.longestGapMs).toBe(2490);
  });

  it('can count the trailing silence of a run that broke off', () => {
    const d = new StallDetector(1000);
    d.onData(0);
    d.onData(10);
    d.closeTrailing(4010);
    expect(d.report()).toMatchObject({ count: 1, longestMs: 4000 });
  });

  it('reports the longest gap even without stalls', () => {
    const d = new StallDetector(1000);
    d.onData(0);
    d.onData(300);
    d.onData(320);
    expect(d.report()).toMatchObject({ count: 0, longestMs: 0, longestGapMs: 300 });
  });
});
