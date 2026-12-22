import { describe, expect, it } from 'vitest';
import { greyOnScreen, toCode, toNits } from './tone.ts';

/** What Chrome shows of a grey (0-255): 203 nits is white, sRGB curve, cut above. */
const chrome = (nits: number) => {
  const l = Math.min(1, nits / 203);
  return 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
};
const page = (nits: number) => 255 * greyOnScreen(toCode(nits));

describe('HDR on an ordinary screen', () => {
  it('knows PQ, both ways', () => {
    expect(toNits(0)).toBe(0);
    expect(toNits(1)).toBeCloseTo(10_000, 3);
    expect(toCode(100)).toBeCloseTo(0.5081, 4); // ITU-R BT.2408
    expect(toCode(203)).toBeCloseTo(0.5807, 4);
    for (const n of [0.01, 1, 48, 1000]) expect(toNits(toCode(n))).toBeCloseTo(n, 6);
  });
  it('is as bright as VLC, measured on its picture of a real movie', () => {
    for (const [nits, vlc] of [[0.088, 7.1], [0.259, 10.4], [4.24, 38.8], [8.4, 52.7], [16.3, 70.5], [23.2, 82.6], [42.4, 106], [137, 163.4]]) {
      expect(Math.abs(page(nits) - vlc)).toBeLessThan(2.5);
    }
  });
  it('shows what is in the dark: a night scene of a real movie, by its median and its bright parts', () => {
    expect(chrome(0.043)).toBeLessThan(1);
    expect(page(0.043)).toBeGreaterThan(4);
    expect(page(0.6)).toBeGreaterThan(1.5 * chrome(0.6));
  });
  it('leaves the middle about as it was', () => {
    for (const n of [4, 8, 16]) expect(page(n) / chrome(n)).toBeGreaterThan(0.85);
    for (const n of [4, 8, 16]) expect(page(n) / chrome(n)).toBeLessThan(1.05);
  });
  it('is black at nothing, gets brighter all the way, and keeps steps far above Chrome’s white', () => {
    expect(page(0)).toBeCloseTo(0, 3);
    let last = -1;
    for (let i = 0; i <= 1000; i++) {
      const v = greyOnScreen(i / 1000);
      expect(v).toBeGreaterThanOrEqual(last);
      last = v;
    }
    expect(last).toBe(1);
    expect(page(1000)).toBeGreaterThan(page(600) + 10);
    expect(page(1000)).toBeLessThan(254);
  });
});
