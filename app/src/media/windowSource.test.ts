// Interface tests for the window source. They run on a small synthetic MKV, so no movie is needed;
// one more block runs the same checks on the real movie when MOVIE_PATH is set.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MOVIE_PATH, NodeByteSource, movieAvailable } from '../test/movie.ts';
import { FakeAacEncoder, MemorySource, SYNTH, buildSyntheticMkv } from '../test/synthMkv.ts';
import { listBoxes } from './mp4.ts';
import { WindowRangeError, WindowSource } from './windowSource.ts';

const top = (b: Uint8Array) => listBoxes(b).filter((x) => x.depth === 0).map((x) => x.type);

describe('WindowSource on a synthetic MKV', () => {
  let ws: WindowSource;
  beforeAll(async () => {
    ws = await WindowSource.open(new MemorySource(buildSyntheticMkv()), new FakeAacEncoder());
  });

  it('builds a window table that tiles the movie', () => {
    expect(ws.windows).toHaveLength(SYNTH.windows);
    expect(ws.durationSec).toBeCloseTo(SYNTH.durationSec, 3);
    ws.windows.forEach((w, i) => {
      expect(w.index).toBe(i);
      expect(w.startSec).toBeCloseTo(i * SYNTH.windowSec, 3);
      expect(w.endSec).toBeCloseTo((i + 1) * SYNTH.windowSec, 3);
      expect(w.sourceBytes).toBeGreaterThan(0);
    });
    expect(ws.windows[0].startSec).toBe(0);
    expect(ws.windows.at(-1)!.endSec).toBeCloseTo(ws.durationSec, 3);
  });

  it('knows the codec strings and the MSE timeline offset', () => {
    expect(ws.videoCodec).toMatch(/^hvc1\./);
    expect(ws.audioCodec).toBe('mp4a.40.2');
    expect(ws.offsetSec).toBeGreaterThan(0);
  });

  it('finds the window containing a movie time, clamped to the table', () => {
    expect(ws.windowIndexAtSec(0)).toBe(0);
    expect(ws.windowIndexAtSec(3.99)).toBe(0);
    expect(ws.windowIndexAtSec(4)).toBe(1);
    expect(ws.windowIndexAtSec(9)).toBe(2);
    expect(ws.windowIndexAtSec(9999)).toBe(SYNTH.windows - 1);
    expect(ws.windowIndexAtSec(-5)).toBe(0);
  });

  it('refuses the init segments until a window was produced, then has both', async () => {
    const fresh = await WindowSource.open(new MemorySource(buildSyntheticMkv()), new FakeAacEncoder());
    expect(() => fresh.initSegments()).toThrow(/Produce a window/);
    await fresh.produce(0, false);
    const init = fresh.initSegments();
    expect(top(init.video)).toEqual(['ftyp', 'moov']);
    expect(top(init.audio)).toEqual(['ftyp', 'moov']);
    const types = listBoxes(init.video).map((b) => b.type);
    expect(types).toEqual(expect.arrayContaining(['hvc1', 'hvcC']));
    expect(listBoxes(init.audio).map((b) => b.type)).toContain('mp4a');
  });

  it('produces windows in order: video and audio segments start with moof, times follow the table', async () => {
    const results = [];
    for (let i = 0; i < ws.windows.length; i++) results.push(await ws.produce(i, i > 0));
    results.forEach((r, i) => {
      expect(r.index).toBe(i);
      expect(top(r.videoSegment)).toEqual(['moof', 'mdat']);
      expect(r.frames).toBe(SYNTH.windowSec * SYNTH.fps);
      expect(r.start).toBeCloseTo(ws.windows[i].startSec + ws.offsetSec, 3);
      expect(r.end).toBeCloseTo(ws.windows[i].endSec + ws.offsetSec, 3);
    });
    const chunks = results.flatMap((r) => r.audioChunks);
    expect(chunks.length).toBeGreaterThan(0);
    for (const c of chunks) {
      expect(top(c.segment)).toEqual(['moof', 'mdat']);
      expect(c.appendEnd).toBeGreaterThan(c.appendStart);
    }
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].appendStart).toBeCloseTo(chunks[i - 1].appendEnd, 3);
  });

  it('can start at any window (a seek), without the earlier ones', async () => {
    const r = await ws.produce(2, false);
    expect(r.index).toBe(2);
    expect(top(r.videoSegment)[0]).toBe('moof');
  });

  it('throws WindowRangeError for an index outside the table', async () => {
    await expect(ws.produce(-1, false)).rejects.toBeInstanceOf(WindowRangeError);
    await expect(ws.produce(SYNTH.windows, false)).rejects.toBeInstanceOf(WindowRangeError);
    await expect(ws.produce(1.5, false)).rejects.toBeInstanceOf(WindowRangeError);
    await expect(ws.produce(Number.NaN, false)).rejects.toThrow(/out of range/);
  });
});

describe.skipIf(!movieAvailable)('WindowSource on the real movie from MOVIE_PATH', () => {
  let src: NodeByteSource;
  let ws: WindowSource;
  beforeAll(async () => {
    src = new NodeByteSource(MOVIE_PATH);
    ws = await WindowSource.open(src, new FakeAacEncoder());
  });
  afterAll(() => src?.close());

  it('has a window table that tiles the movie in order', () => {
    expect(ws.windows.length).toBeGreaterThan(1);
    expect(ws.windows[0].startSec).toBe(0);
    ws.windows.forEach((w, i) => {
      expect(w.index).toBe(i);
      expect(w.endSec).toBeGreaterThan(w.startSec);
      if (i > 0) expect(w.startSec).toBeCloseTo(ws.windows[i - 1].endSec, 6);
    });
    expect(ws.windows.at(-1)!.endSec).toBeCloseTo(ws.durationSec, 0);
  });

  it('gives init segments and window bytes that start with ftyp/moov and moof', async () => {
    const mid = Math.floor(ws.windows.length / 3);
    const r = await ws.produce(mid, false);
    expect(top(r.videoSegment)[0]).toBe('moof');
    const init = ws.initSegments();
    expect(top(init.video)).toEqual(['ftyp', 'moov']);
    expect(top(init.audio)).toEqual(['ftyp', 'moov']);
    await expect(ws.produce(ws.windows.length, false)).rejects.toBeInstanceOf(WindowRangeError);
  });
});

describe('WindowSource.header (the stream header)', () => {
  it('builds the header without a prior produce, and window 0 is not read twice', async () => {
    const src = new MemorySource(buildSyntheticMkv());
    let reads = 0;
    const counting = { size: src.size, read: (o: number, l: number) => (reads++, src.read(o, l)) };
    const ws = await WindowSource.open(counting, new FakeAacEncoder());
    const h = await ws.header();
    const readsAfterHeader = reads;
    expect(h.version).toBe(1);
    expect(h.videoCodec).toMatch(/^hvc1\./);
    expect(h.audioCodec).toBe('mp4a.40.2');
    expect(h.durationSec).toBeCloseTo(SYNTH.durationSec, 3);
    expect(h.offsetSec).toBe(ws.offsetSec);
    expect(h.width).toBe(3840);
    expect(h.height).toBe(2160);
    expect(h.frameRate).toBeCloseTo(24, 1);
    expect(h.bitrate).toBeGreaterThan(0);
    expect(h.windows).toHaveLength(SYNTH.windows);
    h.windows.forEach((w, i) => {
      expect(w.startSec).toBeCloseTo(i * SYNTH.windowSec, 3);
      expect(w.durationSec).toBeCloseTo(SYNTH.windowSec, 3);
    });
    expect(top(h.initVideo)).toEqual(['ftyp', 'moov']);
    expect(top(h.initAudio)).toEqual(['ftyp', 'moov']);
    const w0 = await ws.produce(0, false);
    expect(reads).toBe(readsAfterHeader);
    expect(top(w0.videoSegment)[0]).toBe('moof');
    const w1 = await ws.produce(1, true);
    expect(w1.index).toBe(1);
    expect(reads).toBeGreaterThan(readsAfterHeader);
  });

  it('can be asked twice', async () => {
    const ws = await WindowSource.open(new MemorySource(buildSyntheticMkv()), new FakeAacEncoder());
    const a = await ws.header();
    const b = await ws.header();
    expect(b.initVideo).toEqual(a.initVideo);
  });
});
