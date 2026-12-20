import { describe, expect, it } from 'vitest';
import { openMovie } from '../media/pipeline.ts';
import { WindowSource } from '../media/windowSource.ts';
import { HeldSource } from '../test/heldSource.ts';
import { FakeAacEncoder } from '../test/synthMkv.ts';
import { windowBytes } from './cache.ts';
import { LocalProvider } from './localProvider.ts';
import { StreamError, isAbort } from './provider.ts';
import { encodeWireWindow } from './wire.ts';

const ID = '00112233445566778899aabbccddeeff';
const WINDOWS = 8;

const flush = () => new Promise((r) => setTimeout(r, 5));

async function setup(opts: ConstructorParameters<typeof LocalProvider>[3] = {}, encoder = new FakeAacEncoder()) {
  const src = new HeldSource(WINDOWS);
  const plan = await openMovie(src);
  const p = new LocalProvider(src, plan, encoder, opts);
  await p.header();
  return { src, plan, p };
}

describe('LocalProvider', () => {
  it('gives the header once, with window 0 produced for it and cached', async () => {
    const { p } = await setup();
    const a = await p.header();
    expect(await p.header()).toBe(a);
    expect(a.header.windows).toHaveLength(WINDOWS);
    expect(a.streamId).toMatch(/^[0-9a-f]{32}$/);
    expect(p.stats().produced).toBe(1);
    expect(p.cached(0)).toBe(true);
    await p.get(0);
    expect(p.stats()).toMatchObject({ produced: 1, cacheHits: 1 });
  });

  it('gives a window the same bytes however and in whatever order it was produced', async () => {
    const { src, plan, p } = await setup();
    // In sequence, as a jump target, alone, and through the provider after a scrambled order.
    const seq = new WindowSource(src, plan, new FakeAacEncoder());
    await seq.header();
    const inOrder: Uint8Array[] = [];
    for (let i = 0; i < WINDOWS; i++) inOrder.push(encodeWireWindow(i, ID, await seq.produce(i, i > 0)));
    expect(seq.prerollReads).toBe(0);
    for (const i of [5, 2, 7, 0, 3, 6, 1, 4]) expect(encodeWireWindow(i, ID, await p.get(i)), `provider ${i}`).toEqual(inOrder[i]);
    for (let i = 0; i < WINDOWS; i++) {
      const alone = new WindowSource(src, plan, new FakeAacEncoder());
      expect(encodeWireWindow(i, ID, await alone.produce(i, false)), `alone ${i}`).toEqual(inOrder[i]);
    }
  });

  it('seek forward, seek back a little, play through: the audio has no gap (QA repro)', async () => {
    const src = new HeldSource(16);
    const p = new LocalProvider(src, await openMovie(src), new FakeAacEncoder());
    await p.header();
    await p.get(8);
    await p.get(9); // the seek forward
    const played = [];
    for (const i of [6, 7, 8, 9, 10]) played.push(await p.get(i)); // back to 6, then play into the cached 8 and 9
    expect(p.stats().cacheHits).toBe(2);
    const chunks = played.flatMap((w) => w.audioChunks);
    expect(chunks[0].appendStart).toBeLessThanOrEqual(played[0].start + 0.1);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].appendStart, `chunk ${i}`).toBeCloseTo(chunks[i - 1].appendEnd, 9);
    expect(chunks.at(-1)!.appendEnd).toBeGreaterThan(played.at(-1)!.end - 0.1);
    // Each window carries about its own length of audio.
    for (const w of played) expect(w.audioChunks.reduce((s, c) => s + c.appendEnd - c.appendStart, 0)).toBeGreaterThan(w.end - w.start - 0.1);
  });

  it('plays the whole movie gap-free in order, with no window read twice', async () => {
    const src = new HeldSource(16);
    const p = new LocalProvider(src, await openMovie(src), new FakeAacEncoder());
    await p.header();
    const all = [];
    for (let i = 0; i < 16; i++) all.push(await p.get(i));
    const chunks = all.flatMap((w) => w.audioChunks);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].appendStart).toBeCloseTo(chunks[i - 1].appendEnd, 9);
    expect(chunks.at(-1)!.appendEnd).toBeCloseTo(all.at(-1)!.end, 1);
    expect(p.stats().prerollReads).toBe(0);
  });

  it('two requests for one window share one production', async () => {
    const { p } = await setup();
    const [a, b] = await Promise.all([p.get(3), p.get(3)]);
    expect(a).toBe(b);
    expect(p.stats()).toMatchObject({ produced: 2, joined: 1 });
  });

  it('takes requests in order, urgent ones first', async () => {
    const { src, p } = await setup();
    const done: number[] = [];
    src.hold();
    const all = [p.get(1), p.get(2), p.get(3), p.get(6, { urgent: true }), p.get(4), p.get(7, { urgent: true })].map((x) => x.then((r) => done.push(r.index)));
    await flush();
    expect(p.stats()).toMatchObject({ producing: 1, queueLength: 5 });
    src.release();
    await Promise.all(all);
    expect(done).toEqual([1, 6, 7, 2, 3, 4]);
  });

  it('an urgent ask for a queued window moves it up', async () => {
    const { src, p } = await setup();
    const done: number[] = [];
    src.hold();
    const all = [p.get(1), p.get(2), p.get(3)].map((x) => x.then((r) => done.push(r.index)));
    await flush();
    all.push(p.get(3, { urgent: true }).then(() => 0));
    src.release();
    await Promise.all(all);
    expect(done).toEqual([1, 3, 2]);
  });

  it('drops a cancelled request before its production starts; one that started finishes into the cache', async () => {
    const { src, p } = await setup();
    src.hold();
    const running = new AbortController();
    const queued = new AbortController();
    const a = p.get(1, { signal: running.signal });
    const b = p.get(2, { signal: queued.signal });
    const c = p.get(3);
    await flush();
    running.abort();
    queued.abort();
    await expect(a).rejects.toSatisfy(isAbort);
    await expect(b).rejects.toSatisfy(isAbort);
    expect(p.stats()).toMatchObject({ cancelled: 1, queueLength: 1 });
    src.release();
    await c;
    expect(p.cached(1)).toBe(true);
    expect(p.cached(2)).toBe(false);
    expect(p.stats().produced).toBe(3); // 0, 1, 3
    // An already-aborted signal is refused at once.
    await expect(p.get(5, { signal: AbortSignal.abort() })).rejects.toSatisfy(isAbort);
  });

  it('a cancel by one asker does not drop a window another asker still wants', async () => {
    const { src, p } = await setup();
    src.hold();
    const first = p.get(1);
    const ac = new AbortController();
    const mine = p.get(2, { signal: ac.signal });
    const theirs = p.get(2);
    await flush();
    ac.abort();
    await expect(mine).rejects.toSatisfy(isAbort);
    src.release();
    await first;
    expect((await theirs).index).toBe(2);
  });

  it('is bounded by bytes: an evicted window is produced again when asked', async () => {
    const ref = await setup();
    const big = Math.max(...(await Promise.all([1, 2, 3, 4].map(async (i) => windowBytes(await ref.p.get(i))))));
    const limit = 2 * big;
    const { p } = await setup({ cacheBytes: limit });
    for (let i = 1; i < WINDOWS; i++) {
      await p.get(i);
      expect(p.stats().cacheBytes).toBeLessThanOrEqual(limit);
    }
    expect(p.cached(WINDOWS - 1)).toBe(true);
    expect(p.cached(0) || p.cached(1)).toBe(false);
    expect(p.stats().cacheEvictions).toBeGreaterThan(0);
    const produced = p.stats().produced;
    await p.get(1);
    expect(p.stats().produced).toBe(produced + 1);
  });

  it('errors reach the asker and never wedge the queue', async () => {
    let calls = 0;
    const enc = new FakeAacEncoder();
    const flaky = {
      encode: (input: Uint8Array<ArrayBuffer>) => {
        calls++;
        if (failNext) {
          failNext = false;
          return Promise.reject(new Error('encoder crashed'));
        }
        return enc.encode(input);
      },
    };
    let failNext = false;
    const { src, plan, p } = await setup({}, flaky as unknown as FakeAacEncoder);
    // Bad index: refused before queueing.
    await expect(p.get(WINDOWS)).rejects.toMatchObject({ code: 'bad-index' });
    await expect(p.get(-1)).rejects.toBeInstanceOf(StreamError);
    // Unreadable file for window 2: that request fails, the next ones are served.
    const w2 = plan.windows[2];
    src.failRange = [w2.byteStart, w2.byteStart + 1]; // only the read that starts window 2
    const r2 = p.get(2);
    const r3 = p.get(4); // not 3: window 3 primes its audio from window 2, so it would fail too
    await expect(r2).rejects.toMatchObject({ code: 'unreadable' });
    src.failRange = null;
    expect((await r3).index).toBe(4);
    // Production failure (the encoder): fails, the queue goes on.
    failNext = true;
    const before = calls;
    const r5 = p.get(5);
    const r6 = p.get(6);
    await expect(r5).rejects.toMatchObject({ code: 'production-failed' });
    expect((await r6).index).toBe(6);
    expect(calls).toBeGreaterThan(before);
    expect((await p.get(2)).index).toBe(2); // the failed window works once the file reads again
    expect(p.stats()).toMatchObject({ failures: 2, queueLength: 0, producing: null });
  });

  it('close rejects what is queued', async () => {
    const { src, p } = await setup();
    src.hold();
    const a = p.get(1);
    const b = p.get(2);
    await flush();
    p.close();
    await expect(b).rejects.toMatchObject({ code: 'closed' });
    src.release();
    expect((await a).index).toBe(1);
    await expect(p.get(3)).rejects.toMatchObject({ code: 'closed' });
  });
});
