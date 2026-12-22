// The viewer over a whole room (fake signaling and channels) against a real host side (LocalProvider +
// HostStreamer) on the synthetic MKV; one block runs on the real movie when MOVIE_PATH is set.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type MoviePlan, openMovie } from '../media/pipeline.ts';
import { WindowSource } from '../media/windowSource.ts';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { FakeLocks } from '../net/fakeTabs.ts';
import { type Room, type RoomRequest, joinRoom } from '../net/room.ts';
import { HostStreamer } from '../stream/hostStreamer.ts';
import { LocalProvider } from '../stream/localProvider.ts';
import { isAbort } from '../stream/provider.ts';
import { encodeWireWindow } from '../stream/wire.ts';
import { firstDifference } from '../test/bytes.ts';
import { HeldSource } from '../test/heldSource.ts';
import { memoryOpfs } from '../test/memoryOpfs.ts';
import { MOVIE_PATH, NodeByteSource, movieAvailable } from '../test/movie.ts';
import { FakeAacEncoder } from '../test/synthMkv.ts';
import { ViewerCache } from './cache.ts';
import { RemoteError, RemoteProvider, type RemoteProviderOptions, StreamChangedError } from './remoteProvider.ts';
import { AHEAD_SEC } from '../media/mseSink.ts';
import { RETRY_DELAYS_MS, nextRetry } from '../stream/player.ts';
import { isRetryable } from './session.ts';
import { CachedSource, PREFETCH_AHEAD_SEC, Prefetcher } from './source.ts';

const PASS = 'correct horse battery staple 42';
const WINDOWS = 16;
const ID0 = '00'.repeat(16);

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

/** Every request the host sees. */
function requestsSeen(host: Room) {
  const seen: RoomRequest[] = [];
  host.events.on('request', (r) => seen.push(r));
  return seen;
}

async function setup(o: { hub?: ConstructorParameters<typeof FakeSignalingHub>[0]; remote?: RemoteProviderOptions; serve?: boolean } = {}) {
  const src = new HeldSource(WINDOWS);
  const plan = await openMovie(src);
  const provider = new LocalProvider(src, plan, new FakeAacEncoder());
  const pair = await linkedPair(o.hub);
  const streamer = o.serve === false ? null : new HostStreamer(pair.host, provider);
  const requests = requestsSeen(pair.host);
  const remote = new RemoteProvider(pair.viewer, { clock: pair.clock, ...o.remote });
  /** What direct production gives for window i (bytes never depend on history). */
  const direct = async (i: number) => encodeWireWindow(i, ID0, await new WindowSource(src, plan, new FakeAacEncoder()).produce(i));
  const same = (i: number) => (w: Parameters<typeof encodeWireWindow>[2]) => encodeWireWindow(i, ID0, w);
  return { ...pair, src, plan, provider, streamer, requests, remote, direct, same };
}

async function withCache(t: Awaited<ReturnType<typeof setup>>, aheadSec = 12, capBytes?: number) {
  const { root, fs } = memoryOpfs();
  const cache = await ViewerCache.open({ root, locks: new FakeLocks().manager({}), capBytes });
  const source = new CachedSource(t.remote, cache);
  await drive(t.clock, source.header());
  const prefetch = new Prefetcher(source, { aheadSec, maxInFlight: 4 });
  return { cache, source, prefetch, root, fs };
}

describe('RemoteProvider', () => {
  it('fetches and checks the header and stream id, then windows identical to direct production', async () => {
    const t = await setup();
    const info = await drive(t.clock, t.remote.header());
    expect(info.streamId).toBe((await t.provider.header()).streamId);
    expect(info.header.windows).toHaveLength(WINDOWS);
    for (const i of [0, 5, 2]) expect(t.same(i)(await drive(t.clock, t.remote.get(i)))).toEqual(await t.direct(i));
  });

  it('de-duplicates concurrent gets for the same window', async () => {
    const t = await setup();
    await drive(t.clock, t.remote.header());
    const before = t.requests.length;
    const [a, b, c] = await drive(t.clock, Promise.all([t.remote.get(3), t.remote.get(3), t.remote.fetch(3)]));
    expect(t.requests.length - before).toBe(1);
    expect(a).toBe(b);
    expect(c.window).toBe(a);
  });

  it('cancels on abort once every asker is gone', async () => {
    const t = await setup();
    await drive(t.clock, t.remote.header());
    t.src.hold();
    void t.remote.get(1).catch(() => undefined); // 1 is being produced (the read is held), so 4 waits in the queue
    await t.clock.run(100);
    const ac1 = new AbortController();
    const ac2 = new AbortController();
    const p1 = t.remote.get(4, { signal: ac1.signal });
    const p2 = t.remote.get(4, { signal: ac2.signal });
    await t.clock.run(100);
    ac1.abort();
    await expect(p1).rejects.toSatisfy(isAbort);
    expect(t.remote.pending(4)).toBe('on the link'); // the other asker still wants it
    ac2.abort();
    await expect(p2).rejects.toSatisfy(isAbort);
    expect(t.remote.pending(4)).toBeNull();
    await t.clock.run(200);
    expect(t.provider.stats().cancelled).toBe(1); // dropped on the host before production
    t.src.release();
  });

  it('keeps at most maxOutstanding requests on the link, the rest wait (urgent first)', async () => {
    const t = await setup({ remote: { maxOutstanding: 2 } });
    await drive(t.clock, t.remote.header());
    t.src.hold();
    const before = t.requests.length;
    const all = [1, 2, 3, 4].map((i) => t.remote.get(i));
    const urgent = t.remote.get(9, { urgent: true });
    await t.clock.run(100);
    expect(t.remote.stats()).toMatchObject({ inFlight: 2, queued: 3 });
    expect(t.requests.slice(before).map((r) => r.index)).toEqual([1, 2]);
    t.src.release();
    await drive(t.clock, Promise.all([...all, urgent]));
    expect(t.requests.slice(before).map((r) => r.index)).toEqual([1, 2, 9, 3, 4]);
  });

  it('a reconnect mid-window drops the partial window, asks again on the new link and completes', async () => {
    const t = await setup({ hub: { bandwidthBytesPerSec: 4000, latencyMs: 5 } });
    await drive(t.clock, t.remote.header(), 60_000);
    const p = t.remote.get(6);
    await t.clock.until(() => (t.viewer.stats().link?.assemblingBytes ?? 0) > 0, 10_000);
    expect(t.viewer.stats().link!.assemblingBytes).toBeGreaterThan(0); // part of the window has arrived
    t.hub.cutAll();
    await t.clock.run(50);
    expect(t.remote.pending(6)).toBe('waiting for the link');
    const w = await drive(t.clock, p, 120_000);
    expect(t.same(6)(w)).toEqual(await t.direct(6));
    expect(t.remote.stats().resent).toBeGreaterThanOrEqual(1);
  });

  it('asks again when the host does not answer (no movie open yet)', async () => {
    const t = await setup({ serve: false, remote: { requestTimeoutMs: 2000 } });
    const p = t.remote.header();
    await t.clock.run(1500);
    new HostStreamer(t.host, t.provider); // the host opens the movie now
    const info = await drive(t.clock, p);
    expect(info.streamId).toBe((await t.provider.header()).streamId);
    expect(t.remote.stats().resent).toBe(1);
  });

  it("gives the host's errors as typed errors, and a changed stream as StreamChangedError", async () => {
    const t = await setup();
    await drive(t.clock, t.remote.header());
    await expect(t.remote.get(WINDOWS)).rejects.toMatchObject({ name: 'RemoteError', code: 'bad-index' });
    const w2 = t.plan.windows[2];
    t.src.failRange = [w2.byteStart, w2.byteStart + 1];
    const e = await drive(t.clock, t.remote.get(2)).catch((x: unknown) => x);
    expect(e).toBeInstanceOf(RemoteError);
    expect((e as RemoteError).code).toBe('unreadable');
    t.src.failRange = null;
    // The host reopens the file: a new stream id.
    t.streamer!.stop();
    new HostStreamer(t.host, new LocalProvider(t.src, t.plan, new FakeAacEncoder()));
    await expect(drive(t.clock, t.remote.get(7))).rejects.toBeInstanceOf(StreamChangedError);
  });
});

describe('CachedSource and Prefetcher', () => {
  it('prefetch keeps the target ahead of the playhead, refilling as it moves', async () => {
    const t = await setup();
    const v = await withCache(t, 12); // 12 s = windows i to i + 3
    v.prefetch.update(0);
    await t.clock.until(() => v.prefetch.pending.length === 0 && v.cache.indexes().length >= 4, 10_000);
    expect(v.cache.indexes()).toEqual([0, 1, 2, 3]);
    v.cache.setPlayhead(9);
    v.prefetch.update(9);
    await t.clock.until(() => v.prefetch.pending.length === 0 && v.cache.has(v.source.info!.streamId, 5), 10_000);
    expect(v.cache.indexes()).toEqual([0, 1, 2, 3, 4, 5]);
  });

  it('rewinding inside the cache makes no requests', async () => {
    const t = await setup();
    const v = await withCache(t, 20);
    v.prefetch.update(0);
    await t.clock.until(() => v.prefetch.pending.length === 0 && v.cache.indexes().length >= 6, 10_000);
    for (let i = 0; i <= 5; i++) await drive(t.clock, v.source.get(i)); // "played" 0 to 5
    const before = t.requests.length;
    v.prefetch.update(8, true); // rewind 12 s from 20 s
    for (const i of [2, 3, 4]) expect(t.same(i)(await v.source.get(i))).toEqual(await t.direct(i));
    await t.clock.run(200);
    expect(t.requests.slice(before).filter((r) => r.index <= 5)).toEqual([]); // 6 and 7 are new ahead of 8 s
    expect(v.source.stats().fromCache).toBeGreaterThanOrEqual(9);
  });

  it('a long seek cancels what is no longer needed and asks urgently from the new place', async () => {
    const t = await setup();
    const v = await withCache(t, 12);
    t.src.hold();
    v.prefetch.update(4); // windows 1 to 4, all waiting for held reads
    await t.clock.run(100);
    expect(v.prefetch.pending.sort((a, b) => a - b)).toEqual([1, 2, 3, 4]);
    const before = t.requests.length;
    v.prefetch.update(40, true); // windows 10 to 13
    expect(v.prefetch.n.cancelled).toBe(4);
    await t.clock.run(100);
    const asked = t.requests.slice(before);
    expect(asked.map((r) => r.index)).toEqual([10, 11, 12, 13]);
    expect(asked.map((r) => r.urgent)).toEqual([true, true, false, false]); // the spot can be at the end of its window
    expect(t.remote.stats().cancelled).toBe(4);
    t.src.release();
    await t.clock.until(() => v.prefetch.pending.length === 0, 10_000);
    expect(v.cache.indexes()).toEqual(expect.arrayContaining([10, 11, 12, 13]));
  });
});

describe('fix cycle 1', () => {
  it('a window the cache has no room for is not fetched again and again (no request storm)', async () => {
    const t = await setup();
    const size = (await t.direct(0)).length;
    const v = await withCache(t, 30, Math.floor(size * 2.5)); // room for two windows
    v.cache.setPlayhead(0);
    v.prefetch.update(0);
    await t.clock.run(10_000); // the playhead stands still
    const after10 = t.requests.length;
    await t.clock.run(10_000);
    expect(t.requests.length).toBe(after10); // nothing more is asked for
    expect(t.requests.filter((r) => r.index !== 2 ** 31 - 1).length).toBeLessThanOrEqual(8); // the first round only
    expect(v.cache.indexes()).toEqual([0, 1]);
    expect(v.prefetch.n.noRoom).toBeGreaterThanOrEqual(1);
    // The playhead moves into window 1: window 0 is now evictable, so window 2 fits.
    v.cache.setPlayhead(4.5);
    v.prefetch.update(4.5);
    await t.clock.until(() => v.cache.has(v.source.info!.streamId, 2), 10_000);
    expect(v.cache.indexes()).toEqual([1, 2]);
    const moved = t.requests.length;
    await t.clock.run(10_000);
    expect(t.requests.length - moved).toBeLessThanOrEqual(4); // a few more tries, then quiet again
    const later = t.requests.length;
    await t.clock.run(10_000);
    expect(t.requests.length).toBe(later);
  });

  it('the cache leads MSE by far: by default it takes all the cache has room for', async () => {
    expect(PREFETCH_AHEAD_SEC).toBeGreaterThan(20 * AHEAD_SEC);
    const t = await setup();
    const v = await withCache(t);
    const prefetch = new Prefetcher(v.source, { maxInFlight: 4 }); // the default lead
    prefetch.update(0);
    await t.clock.until(() => prefetch.pending.length === 0 && v.cache.indexes().length >= WINDOWS, 20_000);
    expect(v.cache.indexes()).toEqual([...Array(WINDOWS).keys()]);
  });

  it('does not start windows the cache could not keep', async () => {
    const t = await setup();
    const size = (await t.direct(0)).length;
    const v = await withCache(t, 1200, Math.floor(size * 6.2));
    v.cache.setPlayhead(0);
    v.prefetch.update(0);
    await t.clock.run(5000);
    const kept = v.cache.indexes();
    expect(kept.length).toBeGreaterThanOrEqual(4);
    expect(kept).toEqual([...Array(kept.length).keys()]);
    // Here a window is twice the size of its part of the file (tiny pictures), so one or two may still be too many.
    expect(v.prefetch.n.noRoom).toBeLessThanOrEqual(1);
    expect(t.requests.filter((r) => r.index < WINDOWS).length).toBeLessThanOrEqual(kept.length + 2);
    expect(v.cache.stats().evictions).toBe(0);
  });

  it('after a jump to a spot whose old prefetches are still ahead, what is needed now goes first', async () => {
    const t = await setup();
    const v = await withCache(t, 1200);
    t.src.hold();
    v.prefetch.update(40); // windows 10 to 13
    await t.clock.run(100);
    const before = t.requests.length;
    v.prefetch.update(8, true); // back to window 2: 10 to 13 are ahead of it, within the 20 minutes
    expect(v.prefetch.pending.sort((a, b) => a - b)).toEqual([2, 3, 4, 5]);
    await t.clock.run(100);
    expect(t.requests.slice(before).map((r) => [r.index, r.urgent])).toEqual([[2, true], [3, true], [4, false], [5, false]]);
    // A short jump on keeps what is still among the next ones.
    const kept = t.requests.length;
    v.prefetch.update(12, true); // window 3
    expect(v.prefetch.pending.sort((a, b) => a - b)).toEqual([3, 4, 5, 6]);
    await t.clock.run(100);
    expect(t.requests.slice(kept).map((r) => r.index)).toEqual([6]);
    t.src.release();
  });

  it('after a jump back with the cache full of what lies further on, the new spot still gets its lead', async () => {
    const t = await setup();
    const size = (await t.direct(0)).length;
    const v = await withCache(t, 1200, Math.floor(size * 7.2));
    const play = async (sec: number, seek: boolean) => {
      v.cache.setPlayhead(sec);
      v.prefetch.update(sec, seek);
      await t.clock.run(5000);
    };
    await play(36, true); // window 9 on: as many as fit
    const far = v.cache.indexes();
    expect(far.length).toBeGreaterThanOrEqual(5);
    expect(far[0]).toBe(9);
    await play(0, true);
    await play(0.5, false);
    // All in a row from the playhead; what is left of the old spot is only what fits beside it.
    const lead = v.cache.indexes().filter((i) => i < 9);
    expect(lead.length).toBeGreaterThanOrEqual(5);
    expect(lead).toEqual([...Array(lead.length).keys()]);
    const asked = t.requests.length;
    await t.clock.run(10_000);
    expect(t.requests.length - asked).toBeLessThanOrEqual(2); // and it is quiet then
  });

  it('a window that comes in slowly is not thrown away and asked for again', async () => {
    const t = await setup({ hub: { bandwidthBytesPerSec: 4000 }, remote: { requestTimeoutMs: 1500 } }); // over two seconds a window
    expect((await t.direct(3)).length / 4000).toBeGreaterThan(2);
    await drive(t.clock, t.remote.header(), 60_000);
    const resent = t.remote.stats().resent;
    const all = [3, 4, 5].map((i) => t.remote.get(i)); // the last waits behind the others for longer than the limit
    await drive(t.clock, Promise.all(all), 60_000);
    expect(t.remote.stats().resent).toBe(resent);
    expect(t.requests.filter((r) => r.index === 3)).toHaveLength(1);
  });

  it('an urgent ask does not start a window over that is coming in already', async () => {
    const size = (await (await setup()).direct(3)).length;
    const t = await setup({ hub: { bandwidthBytesPerSec: size / 4 } });
    await drive(t.clock, t.remote.header(), 60_000);
    const first = t.remote.get(3);
    await t.clock.until(() => (t.viewer.stats().link?.assemblingBytes ?? 0) > 0, 10_000);
    const again = t.remote.get(3, { urgent: true });
    await drive(t.clock, Promise.all([first, again]), 30_000);
    expect(t.requests.filter((r) => r.index === 3)).toHaveLength(1);
    expect(t.remote.stats().cancelled).toBe(0);
  });

  it('the player and the prefetch asking at once share one request, one count and one write', async () => {
    const t = await setup();
    const v = await withCache(t);
    const before = t.requests.length;
    const [w, stored] = await drive(t.clock, Promise.all([v.source.get(3), v.source.prefetch(3)]));
    expect(stored).toBe(true);
    expect(t.same(3)(w)).toEqual(await t.direct(3));
    expect(t.requests.length - before).toBe(1);
    expect(v.source.stats()).toEqual({ fromCache: 0, fromHost: 1 });
    expect(v.cache.stats().writes).toBe(1);
  });

  it("the player's window does not wait for its cache write (held in memory meanwhile)", async () => {
    const t = await setup();
    const v = await withCache(t);
    v.fs.interruptNextWrite = true; // this write never finishes
    const w = await drive(t.clock, v.source.get(4));
    expect(t.same(4)(w)).toEqual(await t.direct(4));
    expect(v.source.cached(4)).toBe(true);
    const before = t.requests.length;
    expect(t.same(4)(await v.source.get(4))).toEqual(await t.direct(4)); // from the hold, no request
    expect(t.requests.length).toBe(before);
  });

  it('after the end the prefetch rests until a seek', async () => {
    const t = await setup();
    const v = await withCache(t);
    v.prefetch.pause();
    v.prefetch.update(50);
    await t.clock.run(500);
    expect(v.prefetch.n.started).toBe(0);
    v.prefetch.update(8, true);
    expect(v.prefetch.n.started).toBeGreaterThan(0);
  });

  it("retries the player's window on transient host errors with backoff, and gives up on permanent ones", () => {
    const err = new RemoteError(7, 'production-failed');
    let f = nextRetry(null, 7, err, isRetryable);
    const delays: number[] = [];
    while (f) {
      delays.push(f.delayMs);
      f = nextRetry(f, 7, err, isRetryable);
    }
    expect(delays).toEqual(RETRY_DELAYS_MS);
    expect(nextRetry({ index: 7, count: 4 }, 8, err, isRetryable)?.count).toBe(1); // another window starts over
    for (const code of ['closed', 'unreadable', 'production-failed']) expect(isRetryable(new RemoteError(1, code))).toBe(true);
    expect(isRetryable(new Error('hash mismatch, 3 times'))).toBe(true);
    expect(nextRetry(null, 7, new RemoteError(7, 'bad-index'), isRetryable)).toBeNull();
    expect(nextRetry(null, 7, new StreamChangedError('another movie'), isRetryable)).toBeNull();
  });
});

describe.skipIf(!movieAvailable)('Viewer on the real movie from MOVIE_PATH', () => {
  let src: NodeByteSource;
  let plan: MoviePlan;
  beforeAll(async () => {
    src = new NodeByteSource(MOVIE_PATH);
    plan = await openMovie(src);
  });
  afterAll(() => src?.close());

  it('plays windows near the start, middle and end through the room and the cache, with seeks, identical to direct production', async () => {
    const provider = new LocalProvider(src, plan, new FakeAacEncoder());
    const pair = await linkedPair({ bandwidthBytesPerSec: 200e6, latencyMs: 5 });
    const streamer = new HostStreamer(pair.host, provider);
    const requests = requestsSeen(pair.host);
    const remote = new RemoteProvider(pair.viewer, { clock: pair.clock });
    const { root } = memoryOpfs();
    const cache = await ViewerCache.open({ root, locks: null, broadcast: null });
    const source = new CachedSource(remote, cache);
    const info = await drive(pair.clock, source.header(), 60_000);
    const n = info.header.windows.length;
    const mid = Math.floor(n / 2);
    // Play from the start, seek to the middle, rewind one window (from the cache), seek near the end.
    const order = [0, 1, 2, mid, mid + 1, mid + 2, mid + 1, n - 3, n - 2, n - 1];
    for (const i of order) {
      cache.setPlayhead(info.header.windows[i].startSec);
      const w = await drive(pair.clock, source.get(i, { urgent: true }), 120_000);
      const want = await new WindowSource(src, plan, new FakeAacEncoder()).produce(i);
      expect(firstDifference(encodeWireWindow(i, ID0, w), encodeWireWindow(i, ID0, want)), `window ${i}`).toBe(-1);
    }
    await drive(pair.clock, source.settled());
    expect(requests.filter((r) => r.index === mid + 1)).toHaveLength(1); // the rewind came from the cache
    expect(source.stats()).toEqual({ fromCache: 1, fromHost: order.length - 1 });
    expect(cache.stats().windows).toBe(order.length - 1);
    streamer.stop();
    await cache.close();
    expect(cache.stats().bytes).toBe(0);
  }, 120_000);
});
