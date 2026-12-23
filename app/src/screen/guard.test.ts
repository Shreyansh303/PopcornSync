import { describe, expect, it } from 'vitest';
import { LEAST_BPS, SpeedGuard } from './guard.ts';

const MOST = 12e6;
const feed = (g: SpeedGuard, ways: number[], sent = 10e6) => ways.map((w) => g.look(w, sent, MOST));

describe('how much a shared screen may take', () => {
  it('leaves an uneven line alone', () => {
    const g = new SpeedGuard();
    feed(g, Array.from({ length: 200 }, (_, i) => 60 + ((i * 37) % 90) + (i % 9 === 0 ? 250 : 0)));
    expect(g.cap).toBe(Infinity);
  });

  it('goes down when packets wait, gives the queue time, and goes down again', () => {
    const g = new SpeedGuard();
    feed(g, [40, 45, 400]);
    expect(g.cap).toBe(Infinity);
    feed(g, [700]);
    expect(g.cap).toBeCloseTo(7e6);
    feed(g, [900, 900, 900, 900]);
    expect(g.cap).toBeCloseTo(7e6);
    feed(g, [900]);
    expect(g.cap).toBeCloseTo(4.9e6);
  });

  it('never below the least, also when nothing is known to be sent', () => {
    const g = new SpeedGuard();
    feed(g, [40, ...Array<number>(50).fill(2000)], 0);
    expect(g.cap).toBe(LEAST_BPS);
  });

  it('comes back step by step, and is then out of the way', () => {
    const g = new SpeedGuard();
    feed(g, [40, 500, 500, 40, 40, 40]);
    const low = g.cap;
    feed(g, Array<number>(5).fill(50));
    expect(g.cap).toBeCloseTo(low * 1.15);
    feed(g, Array<number>(40).fill(50));
    expect(g.cap).toBe(Infinity);
  });

  it('takes a longer way for the new normal after a minute', () => {
    const g = new SpeedGuard();
    feed(g, [40, ...Array<number>(300).fill(400)]);
    expect(g.cap).toBe(Infinity);
  });
});
