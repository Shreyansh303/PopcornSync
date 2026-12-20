// HostStreamer through a whole room (fake signaling and fake channels), on the synthetic MKV; one
// block runs on the real movie when MOVIE_PATH is set.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type MoviePlan, openMovie } from '../media/pipeline.ts';
import type { ByteSource } from '../media/byteSource.ts';
import { WindowSource } from '../media/windowSource.ts';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import type { WindowFailed, WindowReceived } from '../net/reassembler.ts';
import { type Room, joinRoom } from '../net/room.ts';
import { firstDifference } from '../test/bytes.ts';
import { HeldSource } from '../test/heldSource.ts';
import { MOVIE_PATH, NodeByteSource, movieAvailable } from '../test/movie.ts';
import { FakeAacEncoder } from '../test/synthMkv.ts';
import { HostStreamer } from './hostStreamer.ts';
import { LocalProvider } from './localProvider.ts';
import { FetchError, StubFetcher, checkWindow } from './viewerStub.ts';
import { StreamMismatchError, encodeWireWindow } from './wire.ts';

const PASS = 'correct horse battery staple 42';
const WINDOWS = 8;

async function linkedPair(hubOpts: ConstructorParameters<typeof FakeSignalingHub>[0] = {}) {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, bandwidthBytesPerSec: 50e6, latencyMs: 5, ...hubOpts });
  const opts = { signaling: hub.factory, clock, relayUrls: ['wss://relay.example'] };
  const host = joinRoom('movie-night', PASS, 'Ann', { role: 'host', ...opts });
  const viewer = joinRoom('movie-night', PASS, 'Bo', { role: 'viewer', ...opts });
  expect(await clock.until(() => host.linked && viewer.linked, 10_000)).toBe(true);
  return { clock, hub, host, viewer };
}

/** Moves the fake clock until the promise settles, then returns it. */
async function drive<T>(clock: FakeClock, p: Promise<T>, maxMs = 30_000): Promise<T> {
  let done = false;
  p.then(
    () => (done = true),
    () => (done = true),
  );
  await clock.until(() => done, maxMs);
  return p;
}

function windowsSeen(viewer: Room) {
  const got: WindowReceived[] = [];
  const failed: WindowFailed[] = [];
  viewer.events.on('window', (w) => got.push(w));
  viewer.events.on('window-failed', (f) => failed.push(f));
  return { got, failed };
}

async function setup(providerOpts: ConstructorParameters<typeof LocalProvider>[3] = {}) {
  const src = new HeldSource(WINDOWS);
  const plan = await openMovie(src);
  const provider = new LocalProvider(src, plan, new FakeAacEncoder(), providerOpts);
  const pair = await linkedPair();
  const streamer = new HostStreamer(pair.host, provider);
  const fetcher = new StubFetcher(pair.viewer);
  return { ...pair, src, plan, provider, streamer, fetcher };
}

describe('HostStreamer', () => {
  it('delivers the header with its stream id before any window', async () => {
    const t = await setup();
    const got = await drive(t.clock, t.fetcher.fetchHeader());
    const info = await t.provider.header();
    expect(got.value.streamId).toBe(info.streamId);
    expect(got.value.encoded).toEqual(info.encoded);
    expect(got.value.header.windows).toHaveLength(WINDOWS);
    expect(t.streamer.stats()).toMatchObject({ headersServed: 1, windowsServed: 0 });
  });

  it('windows through the room are byte-identical to direct production, non-adjacent and jumping back', async () => {
    const t = await setup();
    const id = (await drive(t.clock, t.fetcher.fetchHeader())).value.streamId;
    const order = [1, 2, 5, 6, 3, 7, 0];
    const received = new Map<number, Uint8Array>();
    for (const i of order) {
      const w = (await drive(t.clock, t.fetcher.fetchWindow(i))).value;
      expect(checkWindow(t.fetcher.header!.header, w)).toEqual([]);
      received.set(i, encodeWireWindow(i, id, w.window));
    }
    // Direct production: a fresh WindowSource for each window, alone (bytes never depend on history).
    const want = new Map<number, Uint8Array>();
    for (const i of order) want.set(i, encodeWireWindow(i, id, await new WindowSource(t.src, t.plan, new FakeAacEncoder()).produce(i)));
    for (const i of order) expect(received.get(i), `window ${i}`).toEqual(want.get(i));
    expect(t.streamer.stats()).toMatchObject({ windowsServed: order.length, requestErrors: 0 });
  });

  it('urgent requests jump the production queue', async () => {
    const t = await setup();
    await drive(t.clock, t.fetcher.fetchHeader());
    const seen = windowsSeen(t.viewer);
    t.src.hold();
    t.viewer.request([1, 2, 3]);
    await t.clock.run(100);
    t.viewer.request([6], { urgent: true });
    await t.clock.run(100);
    expect(t.provider.stats()).toMatchObject({ producing: 1, queueLength: 3 });
    t.src.release();
    expect(await t.clock.until(() => seen.got.length === 4, 30_000)).toBe(true);
    expect(seen.got.map((w) => w.index)).toEqual([1, 6, 2, 3]);
  });

  it('a request cancelled before its production starts is never produced', async () => {
    const t = await setup();
    await drive(t.clock, t.fetcher.fetchHeader());
    const seen = windowsSeen(t.viewer);
    t.src.hold();
    const [, id2] = t.viewer.request([1, 2, 3])!;
    await t.clock.run(100);
    t.viewer.cancel([id2]);
    await t.clock.run(100);
    t.src.release();
    expect(await t.clock.until(() => seen.got.length === 2, 30_000)).toBe(true);
    expect(seen.got.map((w) => w.index)).toEqual([1, 3]);
    expect(seen.failed).toEqual([{ id: id2, index: 2, reason: 'cancelled' }]);
    expect(t.provider.cached(2)).toBe(false);
    expect(t.provider.stats()).toMatchObject({ cancelled: 1, produced: 3 }); // 0 (header), 1, 3
    expect(t.streamer.stats().answering).toBe(0);
  });

  it("shares the cache with the host's own player, bounded by bytes", async () => {
    const t = await setup({ cacheBytes: 60_000 });
    await drive(t.clock, t.fetcher.fetchHeader());
    await t.provider.get(4); // the host's player
    const produced = t.provider.stats().produced;
    await drive(t.clock, t.fetcher.fetchWindow(4));
    expect(t.provider.stats().produced).toBe(produced);
    expect(t.provider.stats().cacheHits).toBe(1);
    for (let i = 0; i < WINDOWS; i++) await drive(t.clock, t.fetcher.fetchWindow(i));
    expect(t.provider.stats().cacheBytes).toBeLessThanOrEqual(60_000);
    expect(t.provider.stats().cacheEvictions).toBeGreaterThan(0);
  });

  it('answers errors as request errors, and the queue goes on', async () => {
    const t = await setup();
    await drive(t.clock, t.fetcher.fetchHeader());
    await expect(drive(t.clock, t.fetcher.fetchWindow(WINDOWS + 10))).rejects.toMatchObject({ reason: 'peer-error: bad-index' });
    const w2 = t.plan.windows[2];
    t.src.failRange = [w2.byteStart, w2.byteStart + 1];
    await expect(drive(t.clock, t.fetcher.fetchWindow(2))).rejects.toBeInstanceOf(FetchError);
    expect(t.streamer.stats().lastError).toMatch(/^unreadable/);
    expect((await drive(t.clock, t.fetcher.fetchWindow(4))).value.index).toBe(4); // 3 would read 2 for its audio priming
    t.src.failRange = null;
    expect((await drive(t.clock, t.fetcher.fetchWindow(2))).value.index).toBe(2);
    expect(t.streamer.stats()).toMatchObject({ requestErrors: 2, windowsServed: 2 });
  });

  it('keeps serving across a reconnect mid-request, and keeps what it produced', async () => {
    const t = await setup();
    await drive(t.clock, t.fetcher.fetchHeader());
    const seen = windowsSeen(t.viewer);
    t.src.hold();
    t.viewer.request([3]);
    await t.clock.run(100);
    expect(t.provider.stats().producing).toBe(3);
    t.hub.cutAll();
    await t.clock.run(50);
    expect(seen.failed.map((f) => f.reason)).toEqual(['link-lost']);
    t.src.release();
    expect(await t.clock.until(() => t.host.linked && t.viewer.linked, 60_000, 50)).toBe(true);
    expect(t.provider.cached(3)).toBe(true); // the production that was running finished into the cache
    const produced = t.provider.stats().produced;
    expect((await drive(t.clock, t.fetcher.fetchWindow(3))).value.index).toBe(3);
    expect((await drive(t.clock, t.fetcher.fetchWindow(4))).value.index).toBe(4);
    expect(t.provider.stats().produced).toBe(produced + 1); // 3 from the cache, 4 new
    expect(t.streamer.stats()).toMatchObject({ windowsServed: 2, answering: 0 });
  });

  it('stop() answers every request in flight with closed, and drops the ones not yet produced', async () => {
    const t = await setup();
    await drive(t.clock, t.fetcher.fetchHeader());
    const seen = windowsSeen(t.viewer);
    t.src.hold();
    t.viewer.request([1, 2, 3]);
    await t.clock.run(100);
    expect(t.streamer.stats().answering).toBe(3);
    t.streamer.stop();
    expect(await t.clock.until(() => seen.failed.length === 3, 10_000)).toBe(true);
    expect(seen.failed.map((f) => f.reason)).toEqual(['peer-error: closed', 'peer-error: closed', 'peer-error: closed']);
    t.src.release();
    await t.clock.run(200);
    expect(seen.got).toEqual([]);
    expect(t.provider.stats()).toMatchObject({ cancelled: 2, queueLength: 0 }); // 1 was running: it finishes into the cache
    expect(t.streamer.stats()).toMatchObject({ answering: 0, cancelled: 0 });
  });

  it('a window of another opening of the file is rejected by the viewer', async () => {
    const t = await setup();
    await drive(t.clock, t.fetcher.fetchHeader());
    // The host reopens the file: same movie, new stream id.
    t.streamer.stop();
    const reopened = new LocalProvider(t.src, t.plan, new FakeAacEncoder());
    const s2 = new HostStreamer(t.host, reopened);
    expect((await reopened.header()).streamId.slice(0, 16)).toBe(t.fetcher.header!.streamId.slice(0, 16));
    await expect(drive(t.clock, t.fetcher.fetchWindow(1))).rejects.toBeInstanceOf(StreamMismatchError);
    // Fetching the header again picks up the new stream.
    expect((await drive(t.clock, t.fetcher.fetchHeader())).value.streamId).toBe((await reopened.header()).streamId);
    expect((await drive(t.clock, t.fetcher.fetchWindow(1))).value.index).toBe(1);
    s2.stop();
  });
});

describe.skipIf(!movieAvailable)('HostStreamer on the real movie from MOVIE_PATH', () => {
  let src: NodeByteSource;
  let plan: MoviePlan;
  beforeAll(async () => {
    src = new NodeByteSource(MOVIE_PATH);
    plan = await openMovie(src);
  });
  afterAll(() => src?.close());

  it('serves the header and windows near the start, middle and end, matching direct production', async () => {
    const shared: ByteSource = src;
    const provider = new LocalProvider(shared, plan, new FakeAacEncoder());
    const pair = await linkedPair({ bandwidthBytesPerSec: 200e6, latencyMs: 5 });
    const streamer = new HostStreamer(pair.host, provider);
    const fetcher = new StubFetcher(pair.viewer);
    const head = (await drive(pair.clock, fetcher.fetchHeader(), 60_000)).value;
    const n = head.header.windows.length;
    expect(n).toBe(plan.windows.length);
    const mid = Math.floor(n / 2);
    const end = n - 1;
    const got = new Map<number, Uint8Array>();
    for (const i of [1, mid, end]) {
      const f = await drive(pair.clock, fetcher.fetchWindow(i), 120_000);
      expect(checkWindow(head.header, f.value)).toEqual([]);
      got.set(i, encodeWireWindow(i, head.streamId, f.value.window));
    }
    // Each window matches a fresh WindowSource producing just that window (bytes never depend on history).
    for (const i of [1, mid, end]) {
      const alone = await new WindowSource(shared, plan, new FakeAacEncoder()).produce(i, false);
      expect(firstDifference(got.get(i)!, encodeWireWindow(i, head.streamId, alone)), `window ${i}`).toBe(-1);
    }
    expect(got.get(mid)!.length).toBeGreaterThan(1e6);
    expect(streamer.stats()).toMatchObject({ headersServed: 1, windowsServed: 3, requestErrors: 0 });
    streamer.stop();
    await drive(pair.clock, Promise.all([pair.host.leave(), pair.viewer.leave()]), 10_000); // leave() waits on (fake) timers
  }, 120_000);

  it('seek forward, seek back a little, play through: gap-free audio, and windows identical to sequential production', async () => {
    const provider = new LocalProvider(src, plan, new FakeAacEncoder());
    await provider.header();
    const k = Math.floor(plan.windows.length / 2);
    await provider.get(k + 2);
    await provider.get(k + 3);
    const played = [];
    for (let i = k; i <= k + 4; i++) played.push(await provider.get(i));
    expect(provider.stats().cacheHits).toBe(2);
    const chunks = played.flatMap((w) => w.audioChunks);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].appendStart, `chunk ${i}`).toBeCloseTo(chunks[i - 1].appendEnd, 9);
    for (const w of played) expect(w.audioChunks.reduce((s, c) => s + c.appendEnd - c.appendStart, 0)).toBeGreaterThan(w.end - w.start - 0.1);
    // The same windows produced in sequence from k - 1.
    const seq = new WindowSource(src, plan, new FakeAacEncoder());
    await seq.produce(k - 1, false);
    for (let i = k; i <= k + 4; i++) {
      const w = await seq.produce(i, true);
      expect(firstDifference(encodeWireWindow(i, '00'.repeat(16), w), encodeWireWindow(i, '00'.repeat(16), played[i - k])), `window ${i}`).toBe(-1);
    }
  }, 120_000);

});
