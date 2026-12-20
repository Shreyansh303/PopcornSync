import { describe, expect, it } from 'vitest';
import { WindowCache } from './cache.ts';

describe('WindowCache', () => {
  it('evicts the least recently used to stay within its byte limit', () => {
    const c = new WindowCache<string>(100);
    c.set(1, 'a', 40);
    c.set(2, 'b', 40);
    expect(c.get(1)).toBe('a'); // 1 is now the most recent
    c.set(3, 'c', 40);
    expect(c.keys()).toEqual([1, 3]);
    expect(c.bytes).toBe(80);
    expect(c.evictions).toBe(1);
    c.set(4, 'd', 100);
    expect(c.keys()).toEqual([4]);
    expect(c.bytes).toBe(100);
  });

  it('does not keep a value larger than the limit, and replaces a key in place', () => {
    const c = new WindowCache<string>(100);
    c.set(1, 'a', 30);
    c.set(1, 'a2', 50);
    expect(c.bytes).toBe(50);
    expect(c.get(1)).toBe('a2');
    c.set(2, 'huge', 101);
    expect(c.has(2)).toBe(false);
    expect(c.keys()).toEqual([1]);
    expect(() => new WindowCache(-1)).toThrow(RangeError);
  });
});
