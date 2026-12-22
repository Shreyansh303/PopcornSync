// Black bars that are part of the video: many wide movies come as a 16:9 file with the bars in it. The
// video's own shape does not tell, so the picture has to be looked at: rows that are black from side to
// side, the same ones time after time. barWatch.ts looks; this decides.

/** The size of the copy that is looked at. A row stands for four of a 4K picture. */
export const COLUMNS = 48;
export const ROWS = 540;

/** Up to here a number out of 255 is black: the bars themselves, and what compressing them leaves. */
const BLACK = 6;
/** Less picture than this in a frame, and it says nothing: a fade, a line of text on black. */
const LEAST_PICTURE = 0.3;
/** Of the first row with a picture in it, this much has to show something. The edge of a dark room does not. */
const WIDE = 0.5;
/** Nothing is filmed wider than this. */
const WIDEST = 2.85;
/** Bars thinner than this are of no use to anyone. */
const THINNEST = 0.02;
/** So often the same edges, and over so long. Longer once a frame has proved an earlier answer wrong. */
const SAMPLES = 3;
const PROOF_MS = 3500;
const PROOF_AGAIN_MS = 30_000;
/** What was seen longer ago does not count: a studio's logo that filled the frame, say. */
const KEPT_MS = PROOF_AGAIN_MS + 6000;

/** The black above and below the picture, as parts of the video's height. */
export interface Bars {
  top: number;
  bottom: number;
}
export const NO_BARS: Bars = { top: 0, bottom: 0 };

export interface Edges {
  /** Black rows before the picture begins, and after it ends. */
  top: number;
  bottom: number;
  /** The picture begins and ends across most of its width. */
  firm: boolean;
}

/** Where the picture begins and ends in a small copy of a frame (RGBA, the top row first). Null: too dark to say. */
export function edgesOf(pixels: Uint8Array | Uint8ClampedArray, columns = COLUMNS, rows = ROWS): Edges | null {
  const lit: number[] = [];
  for (let y = 0; y < rows; y++) {
    let n = 0;
    for (let i = y * columns * 4, end = i + columns * 4; i < end; i += 4) if (Math.max(pixels[i], pixels[i + 1], pixels[i + 2]) > BLACK) n++;
    lit.push(n);
  }
  if (lit.filter(Boolean).length < rows * LEAST_PICTURE) return null;
  const top = lit.findIndex(Boolean);
  const last = lit.findLastIndex(Boolean);
  // The row at the edge itself may be half bar, half picture: the one inside it counts as well.
  const wide = (a: number, b: number) => Math.max(lit[a], lit[b] ?? 0) >= columns * WIDE;
  return { top, bottom: rows - 1 - last, firm: wide(top, top + 1) && wide(last, last - 1) };
}

export class BarFinder {
  bars: Bars = NO_BARS;
  private readonly shape: number;
  private readonly rows: number;
  private seen: { at: number; edges: Edges }[] = [];
  private proof = PROOF_MS;

  /** shape: the video's own, width by height. */
  constructor(shape: number, rows = ROWS) {
    this.shape = shape;
    this.rows = rows;
  }

  /** One more look at the movie, at a time in milliseconds. True: the bars are different now. */
  add(edges: Edges | null, at: number): boolean {
    if (!edges) return false;
    const { rows } = this;
    // A picture where a bar was taken to be: there is none. It takes more to believe in one again.
    if (this.bars !== NO_BARS && (edges.top < this.bars.top * rows - 1 || edges.bottom < this.bars.bottom * rows - 1)) {
      this.bars = NO_BARS;
      this.seen = [];
      this.proof = PROOF_AGAIN_MS;
      return true;
    }
    if (this.bars !== NO_BARS) return false;
    this.seen.push({ at, edges });
    this.seen = this.seen.filter((s) => at - s.at <= KEPT_MS);
    const top = Math.min(...this.seen.map((s) => s.edges.top));
    const bottom = Math.min(...this.seen.map((s) => s.edges.bottom));
    if (Math.min(top, bottom) < rows * THINNEST || Math.abs(top - bottom) > rows * 0.015) return false;
    if (this.shape / (1 - (top + bottom) / rows) > WIDEST) return false;
    const same = this.seen.filter(({ edges: e }) => e.firm && e.top <= top + 1 && e.bottom <= bottom + 1);
    if (same.length < SAMPLES || same[same.length - 1].at - same[0].at < this.proof) return false;
    this.bars = { top: top / rows, bottom: bottom / rows };
    this.seen = [];
    return true;
  }
}
