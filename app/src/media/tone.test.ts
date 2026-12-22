import { describe, expect, it } from 'vitest';
import { greyOnScreen, peakOf, rollOff, toCode, toNits, WHITE_NITS } from './tone.ts';

/** What Chrome shows of a grey (0-255): 203 nits is white, sRGB curve, cut above. */
const chrome = (nits: number) => {
  const l = Math.min(1, nits / WHITE_NITS);
  return 255 * (l <= 0.0031308 ? 12.92 * l : 1.055 * l ** (1 / 2.4) - 0.055);
};
const page = (nits: number, peak?: number) => 255 * greyOnScreen(toCode(nits), peak);

describe('HDR on an ordinary screen', () => {
  it('knows PQ, both ways', () => {
    expect(toNits(0)).toBe(0);
    expect(toNits(1)).toBeCloseTo(10_000, 3);
    expect(toCode(100)).toBeCloseTo(0.5081, 4); // ITU-R BT.2408
    expect(toCode(203)).toBeCloseTo(0.5807, 4);
    for (const n of [0.01, 1, 48, 1000]) expect(toNits(toCode(n))).toBeCloseTo(n, 6);
  });
  it('shows what is in the dark: a night scene of a real movie, by its median and its bright parts', () => {
    expect(chrome(0.043)).toBeLessThan(1);
    expect(page(0.043)).toBeGreaterThan(9);
    expect(page(0.6)).toBeGreaterThan(2.5 * chrome(0.6));
    expect(page(2.75)).toBeGreaterThan(1.6 * chrome(2.75));
  });
  it('black is black', () => expect(page(0)).toBe(0));
  it('leaves daylight about as it was', () => {
    expect(page(50) / chrome(50)).toBeLessThan(1.15);
    expect(page(100) / chrome(100)).toBeLessThan(1.1);
  });
  it('gets brighter all the way, and reaches white only at the movie’s peak', () => {
    for (const peak of [WHITE_NITS, 400, 787, 1000, 4000, 10_000]) {
      let last = -1;
      for (let i = 0; i <= 1000; i++) {
        const v = greyOnScreen((i / 1000) * toCode(peak), peak);
        expect(v).toBeGreaterThanOrEqual(last);
        last = v;
      }
      expect(last).toBeCloseTo(1, 3);
    }
    expect(page(400, 1000)).toBeLessThan(254);
  });
  it('rolls nothing off when the movie is no brighter than white', () => {
    expect(rollOff(0.5, toCode(150))).toBe(0.5);
  });
  it('reads how bright the movie gets', () => {
    const box = (type: string, body: number[]) => Uint8Array.from([0, 0, 0, body.length + 8, ...[...type].map((c) => c.charCodeAt(0)), ...body, ...new Array(32).fill(0)]);
    const mdcv = [...new Array(16).fill(0), 0, 0x98, 0x96, 0x80, 0, 0, 0, 1]; // 1000 nits
    expect(peakOf(box('clli', [3, 19, 0, 200]))).toBe(787);
    expect(peakOf(box('mdcv', mdcv))).toBe(1000);
    expect(peakOf(box('clli', [0, 0, 0, 0]))).toBe(1000); // says nothing
    expect(peakOf(box('clli', [0, 90, 0, 20]))).toBe(WHITE_NITS);
    expect(peakOf(new Uint8Array(200))).toBe(1000);
    expect(peakOf(new Uint8Array(0))).toBe(1000);
  });
});
