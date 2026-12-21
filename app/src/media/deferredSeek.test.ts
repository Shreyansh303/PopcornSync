import { describe, expect, it } from 'vitest';
import { DeferredSeek } from './deferredSeek.ts';

describe('DeferredSeek', () => {
  it('keeps the latest seek made before the sink is ready and applies it once, then seeks at once', () => {
    const d = new DeferredSeek();
    const applied: number[] = [];
    d.request(600);
    d.request(3600); // a later request replaces the earlier one
    expect(d.waiting).toBe(3600);
    expect(applied).toEqual([]);
    expect(d.ready((s) => applied.push(s))).toBe(3600);
    expect(applied).toEqual([3600]);
    expect(d.waiting).toBeNull();
    d.request(10);
    expect(applied).toEqual([3600, 10]);
  });

  it('applies nothing when no seek was asked for before ready', () => {
    const d = new DeferredSeek();
    const applied: number[] = [];
    expect(d.ready((s) => applied.push(s))).toBeNull();
    expect(applied).toEqual([]);
  });
});
