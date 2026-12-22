import { describe, expect, it } from 'vitest';
import { BarFinder, COLUMNS, edgesOf, NO_BARS, ROWS, type Edges } from './bars.ts';

/** A copy of a frame: each row says how many of its columns show something. */
const frame = (row: (y: number) => number, value = 90) => {
  const px = new Uint8Array(COLUMNS * ROWS * 4).fill(0);
  for (let y = 0; y < ROWS; y++) for (let x = 0; x < COLUMNS; x++) {
    px.fill(x < row(y) ? value : y % 3, (y * COLUMNS + x) * 4, (y * COLUMNS + x) * 4 + 3);
    px[(y * COLUMNS + x) * 4 + 3] = 255;
  }
  return px;
};
const edges = (top: number, bottom = top, firm = true): Edges => ({ top, bottom, firm });
/** Looks every 1.2 s until the bars change; how many looks that took. */
const looks = (f: BarFinder, list: (Edges | null)[], from = 0) => list.findIndex((e, i) => f.add(e, from + i * 1200)) + 1;

describe('the edges of the picture in a frame', () => {
  it('finds bars, also with what compressing leaves in them', () => {
    expect(edgesOf(frame((y) => (y >= 69 && y < 471 ? COLUMNS : 0)))).toEqual(edges(69));
  });
  it('says nothing of a black frame, a fade or a line of text', () => {
    expect(edgesOf(frame(() => 0))).toBeNull();
    expect(edgesOf(frame(() => COLUMNS, 5))).toBeNull();
    expect(edgesOf(frame((y) => (y > 260 && y < 290 ? 30 : 0)))).toBeNull();
  });
  it('knows an edge across the picture from the outline of something', () => {
    expect(edgesOf(frame((y) => (y >= 69 && y < 471 ? 5 : 0)))).toEqual(edges(69, 69, false));
    // Half a row of bar in the first one is no matter.
    expect(edgesOf(frame((y) => (y === 69 || y === 470 ? 3 : y > 69 && y < 470 ? COLUMNS : 0)))?.firm).toBe(true);
  });
});

describe('the bars of a movie', () => {
  it('are known after the same edges for a few seconds', () => {
    const f = new BarFinder(16 / 9);
    expect(looks(f, Array(8).fill(edges(69)))).toBe(4);
    expect(f.bars).toEqual({ top: 69 / 540, bottom: 69 / 540 });
  });
  it('are found between dark scenes, by the brighter ones', () => {
    const f = new BarFinder(16 / 9);
    expect(looks(f, [edges(140, 90, false), null, edges(69), edges(80, 69), edges(69), null, edges(69, 75), edges(69, 70)])).toBe(8);
    expect(f.bars.top).toBe(69 / 540);
  });
  it('are not there in a movie that fills its frame, dark or not', () => {
    const f = new BarFinder(16 / 9);
    expect(looks(f, [edges(0), ...Array(40).fill(edges(60, 60, false)), edges(60), edges(58), edges(3, 0), ...Array(10).fill(edges(200))])).toBe(0);
    expect(f.bars).toBe(NO_BARS);
  });
  it('are found after a logo that fills the frame, once that is a while ago', () => {
    const f = new BarFinder(16 / 9);
    const n = looks(f, [...Array(6).fill(edges(0)), ...Array(60).fill(edges(69))]);
    expect(n * 1.2).toBeGreaterThan(36);
    expect(n * 1.2).toBeLessThan(50);
  });
  it('are the same above and below, and leave a shape that movies have', () => {
    expect(looks(new BarFinder(16 / 9), Array(40).fill(edges(69, 90)))).toBe(0);
    expect(looks(new BarFinder(16 / 9), Array(40).fill(edges(110)))).toBe(0);
    expect(looks(new BarFinder(2.39), Array(40).fill(edges(69)))).toBe(0);
    expect(looks(new BarFinder(4 / 3), Array(40).fill(edges(69)))).toBe(4);
  });
  it('are gone at once when the picture grows into them, and take longer to believe in again', () => {
    const f = new BarFinder(16 / 9);
    looks(f, Array(8).fill(edges(69)));
    expect(f.add(edges(71, 69), 20_000)).toBe(false);
    expect(f.add(null, 21_000)).toBe(false);
    expect(f.add(edges(0), 22_000)).toBe(true);
    expect(f.bars).toBe(NO_BARS);
    expect(looks(f, Array(40).fill(edges(69)), 24_000) * 1.2).toBeGreaterThan(30);
    expect(f.bars.bottom).toBe(69 / 540);
  });
});
