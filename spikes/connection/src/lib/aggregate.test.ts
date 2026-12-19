import { describe, expect, it } from 'vitest';
import { SecondAggregator, toMbps, type Bucket } from './aggregate.ts';

const collect = (start = 0) => {
  const out: Bucket[] = [];
  const agg = new SecondAggregator(start, (b) => out.push(b));
  return { out, agg };
};

describe('SecondAggregator', () => {
  it('counts bytes into the second they happened in, even when noticed late', () => {
    const { out, agg } = collect(1000);
    agg.addRecv(1000, 10);
    agg.addRecv(1999.9, 5);
    agg.addSent(2000, 7); // first byte of the next second closes the first
    expect(out).toEqual([{ start: 1000, durMs: 1000, sentBytes: 0, recvBytes: 15 }]);
    // A throttled timer that only fires 3.5 s later still emits each second separately.
    agg.roll(5500);
    expect(out.map((b) => [b.start, b.sentBytes, b.recvBytes])).toEqual([
      [1000, 0, 15],
      [2000, 7, 0],
      [3000, 0, 0],
      [4000, 0, 0],
    ]);
  });

  it('rebase closes a partial second and starts a new series', () => {
    const { out, agg } = collect(0);
    agg.addRecv(100, 1);
    agg.addRecv(1200, 2);
    agg.rebase(1450);
    expect(out).toEqual([
      { start: 0, durMs: 1000, sentBytes: 0, recvBytes: 1 },
      { start: 1000, durMs: 450, sentBytes: 0, recvBytes: 2 },
    ]);
    agg.addRecv(1450, 3);
    agg.roll(2450);
    expect(out[2]).toEqual({ start: 1450, durMs: 1000, sentBytes: 0, recvBytes: 3 });
  });

  it('rebase at a bucket boundary emits nothing extra', () => {
    const { out, agg } = collect(0);
    agg.rebase(1000);
    expect(out).toHaveLength(1);
    agg.rebase(1000);
    expect(out).toHaveLength(1);
  });

  it('keeps bytes recorded at the rebase instant', () => {
    const { out, agg } = collect(0);
    agg.addSent(1000, 9); // rolls bucket 0, 9 bytes into a bucket starting at 1000
    agg.rebase(1000);
    expect(out[1]).toEqual({ start: 1000, durMs: 0, sentBytes: 9, recvBytes: 0 });
  });

  it('converts to Mbps', () => {
    expect(toMbps(3_500_000, 1000)).toBeCloseTo(28, 9);
    expect(toMbps(100, 0)).toBe(0);
  });
});
