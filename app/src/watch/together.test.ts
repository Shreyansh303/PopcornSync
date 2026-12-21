// Watching together in Node, end to end below the media element: two rooms on the fake signaling hub
// and fake channels; the host serves a synthetic movie from a real LocalProvider through a real
// HostStreamer; the viewer fetches through a real RemoteProvider, ViewerCache (in-memory OPFS),
// CachedSource and Prefetcher. Each side's player is a WindowPlayer (it plays only windows it has),
// driven by a WatchTogether (SyncSession on the room). The viewer's clock runs on another origin.
import { describe, expect, it } from 'vitest';
import { openMovie } from '../media/pipeline.ts';
import type { Clock } from '../net/channel.ts';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { FakeLocks } from '../net/fakeTabs.ts';
import { joinRoom } from '../net/room.ts';
import { HostStreamer } from '../stream/hostStreamer.ts';
import type { GetOptions, WindowProvider } from '../stream/provider.ts';
import { LocalProvider } from '../stream/localProvider.ts';
import { HeldSource } from '../test/heldSource.ts';
import { memoryOpfs } from '../test/memoryOpfs.ts';
import { FakeAacEncoder } from '../test/synthMkv.ts';
import { WindowPlayer } from '../test/windowPlayer.ts';
import { ViewerCache } from '../viewer/cache.ts';
import { RemoteProvider } from '../viewer/remoteProvider.ts';
import { CachedSource, Prefetcher } from '../viewer/source.ts';
import { WATCH_EXTENSIONS } from './messages.ts';
import { WatchTogether } from './together.ts';

const PASS = 'correct horse battery staple 42';
const WINDOWS = 30; // 4 s each: a 2 minute movie

/** The viewer's page clock: another origin, so the shared clock has a real offset to find. */
const shifted = (clock: FakeClock, offsetMs: number): Clock => ({
  now: () => clock.now() + offsetMs,
  setTimeout: (fn, ms) => clock.setTimeout(fn, ms),
  clearTimeout: (h) => clock.clearTimeout(h),
});

async function setup() {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, bandwidthBytesPerSec: 20e6, latencyMs: 10 });
  const opts = { signaling: hub.factory, clock, relayUrls: ['wss://relay.example'], extensions: WATCH_EXTENSIONS };
  const hostRoom = joinRoom('movie-night', PASS, 'Ann', { role: 'host', ...opts });
  const viewerRoom = joinRoom('movie-night', PASS, 'Bo', { role: 'viewer', ...opts });
  expect(await clock.until(() => hostRoom.linked && viewerRoom.linked, 10_000)).toBe(true);

  const src = new HeldSource(WINDOWS);
  const plan = await openMovie(src);
  const provider = new LocalProvider(src, plan, new FakeAacEncoder());
  let header = null as Awaited<ReturnType<LocalProvider['header']>> | null;
  void provider.header().then((h) => (header = h));
  await clock.until(() => header !== null, 10_000);
  const windows = header!.header.windows;
  const streamer = new HostStreamer(hostRoom, provider);
  const hostPlayer = new WindowPlayer(clock, provider, windows, { aheadWindows: 4 });
  const host = new WatchTogether({ role: 'host', room: hostRoom, port: hostPlayer, clock });

  const startViewer = async () => {
    const { root } = memoryOpfs();
    const cache = await ViewerCache.open({ root, locks: new FakeLocks().manager({}) });
    const remote = new RemoteProvider(viewerRoom, { clock });
    const source = new CachedSource(remote, cache);
    let ok = false;
    void source.header().then(() => (ok = true));
    await clock.until(() => ok, 10_000);
    const prefetch = new Prefetcher(source, { aheadSec: 30, maxInFlight: 4 });
    // The player gets its windows through a gate: closing it makes the viewer run short of data
    // (as a slow link would), while the host plays on from its own.
    const gate = { closed: false, waiters: [] as (() => void)[] };
    const gated: WindowProvider = {
      header: () => source.header(),
      get: async (i: number, o?: GetOptions) => {
        const w = await source.get(i, o);
        while (gate.closed) await new Promise<void>((r) => gate.waiters.push(r));
        return w;
      },
    };
    const starve = (on: boolean) => {
      gate.closed = on;
      if (!on) for (const r of gate.waiters.splice(0)) r();
    };
    const player = new WindowPlayer(clock, gated, windows, { aheadWindows: 1, onPosition: (sec, seeking) => prefetch.update(sec, seeking) });
    const together = new WatchTogether({ role: 'viewer', room: viewerRoom, port: player, clock: shifted(clock, 7_654_321) });
    return { cache, remote, source, prefetch, player, together, starve };
  };

  const gap = (v: { player: WindowPlayer }) => Math.abs(hostPlayer.position() - v.player.position());
  /** Runs until both pictures move (or maxMs passes); returns the fake ms it took. */
  const untilBothMoving = async (v: { player: WindowPlayer }, maxMs = 20_000) => {
    const t0 = clock.now();
    expect(await clock.until(() => hostPlayer.moving && v.player.moving, maxMs)).toBe(true);
    return clock.now() - t0;
  };
  /** Plays for ms, sampling the gap every 100 ms; returns the largest gap (seconds). */
  const playFor = async (v: { player: WindowPlayer }, ms: number) => {
    let max = 0;
    for (let t = 0; t < ms; t += 100) {
      await clock.run(100);
      if (hostPlayer.moving && v.player.moving) max = Math.max(max, gap(v));
    }
    return max;
  };
  return { clock, hub, hostRoom, viewerRoom, src, provider, streamer, hostPlayer, host, startViewer, gap, untilBothMoving, playFor };
}

describe('watching together (rooms, host provider and streamer, viewer cache and prefetch, sync)', () => {
  it('joins at the host’s spot, then play, pause and seeks from either side apply on both, within 0.2 s', async () => {
    const t = await setup();
    // The host watches alone first: the viewer's page has not started watching (no sync link yet).
    t.host.session.play();
    await t.clock.run(10_000);
    expect(t.host.syncLinked).toBe(false);
    expect(t.hostPlayer.position()).toBeGreaterThan(9);

    const v = await t.startViewer();
    await t.untilBothMoving(v);
    expect(t.host.syncLinked && v.together.syncLinked).toBe(true);
    expect(Math.abs(v.player.position() - t.hostPlayer.position())).toBeLessThan(0.2);
    expect(v.player.position()).toBeGreaterThan(9); // joined at the host's spot, not at 0
    const maxPlay = await t.playFor(v, 10_000);
    expect(maxPlay).toBeLessThan(0.2);

    // The viewer pauses: both stop on the same spot.
    v.together.session.pause();
    await t.clock.run(2000);
    expect(t.hostPlayer.playing || v.player.playing).toBe(false);
    expect(t.gap(v)).toBeLessThan(0.05);
    // The host resumes.
    t.host.session.play();
    await t.untilBothMoving(v);
    expect(await t.playFor(v, 3000)).toBeLessThan(0.2);

    // The host seeks far ahead: the viewer's prefetch fetches the new spot, both start together.
    t.host.session.seek(90);
    const hostSeek = await t.untilBothMoving(v);
    expect(v.player.position()).toBeGreaterThan(89.9);
    expect(await t.playFor(v, 3000)).toBeLessThan(0.2);
    // The viewer seeks back.
    v.together.session.seek(30);
    const viewerSeek = await t.untilBothMoving(v);
    expect(t.hostPlayer.position()).toBeGreaterThan(29.9);
    expect(t.hostPlayer.position()).toBeLessThan(31);
    expect(await t.playFor(v, 3000)).toBeLessThan(0.2);
    // A short rewind into what both still have: no new windows from the host needed.
    const fromHost = v.source.stats().fromHost;
    v.together.session.seek(t.hostPlayer.position() - 5);
    const rewind = await t.untilBothMoving(v);
    expect(v.source.stats().fromHost).toBe(fromHost);
    expect(rewind).toBeLessThan(1000);

    const hs = t.host.stats();
    const vs = v.together.stats();
    expect(vs.mismatches + hs.mismatches).toBe(0);
    expect(vs.seeks.length).toBeGreaterThanOrEqual(3);
    for (const s of vs.seeks) expect(s.readyMs).not.toBeNull();
    expect(vs.gap.samples).toBeGreaterThan(0);
    expect(vs.gap.maxMs!).toBeLessThan(200);
    console.log(
      `[metrics] together (synthetic windows, fake link 160 Mbps, 10 ms one way): host seek to 90 s: both moving after ${hostSeek} ms; viewer seek to 30 s: ${viewerSeek} ms; short rewind: ${rewind} ms; ` +
        `gap p50 ${vs.gap.p50Ms} ms, max ${vs.gap.maxMs} ms; viewer clock error bound ${vs.errorBoundMs.toFixed(1)} ms; resyncs ${vs.resyncs}`,
    );
    v.together.dispose();
    t.host.dispose();
  }, 120_000);

  it('when the viewer runs short of data, both pause and resume together', async () => {
    const t = await setup();
    const v = await t.startViewer();
    t.host.session.play();
    await t.untilBothMoving(v);
    await t.clock.run(5000);
    v.starve(true); // the viewer gets no more windows: it plays out the one or two it has
    expect(await t.clock.until(() => t.host.session.view.phase === 'catching-up', 30_000)).toBe(true);
    expect(t.host.session.view.waiting).toBe('them');
    expect(v.together.session.view).toMatchObject({ phase: 'catching-up', waiting: 'you' });
    await t.clock.run(200);
    expect(t.hostPlayer.playing).toBe(false); // the host paused too, with data in hand
    const heldAt = t.hostPlayer.position();
    expect(Math.abs(v.player.position() - heldAt)).toBeLessThan(0.05);
    await t.clock.run(3000);
    v.starve(false);
    await t.untilBothMoving(v, 30_000);
    expect(t.hostPlayer.position()).toBeLessThan(heldAt + 0.5);
    expect(await t.playFor(v, 5000)).toBeLessThan(0.2);
    v.together.dispose();
    t.host.dispose();
  }, 120_000);

  it('a link drop pauses both; after the reconnect they go on from the same spot', async () => {
    const t = await setup();
    const v = await t.startViewer();
    t.host.session.play();
    await t.untilBothMoving(v);
    await t.clock.run(5000);
    t.hub.cutAll();
    expect(await t.clock.until(() => !t.hostRoom.linked && !t.viewerRoom.linked, 30_000)).toBe(true);
    await t.clock.run(500);
    expect(t.hostPlayer.playing || v.player.playing).toBe(false);
    expect(v.together.session.view.phase).toBe('reconnecting');
    const hostAt = t.hostPlayer.position();
    const viewerAt = v.player.position();
    expect(Math.abs(hostAt - viewerAt)).toBeLessThan(0.3);
    expect(await t.clock.until(() => t.hostRoom.linked && t.viewerRoom.linked, 60_000)).toBe(true);
    await t.untilBothMoving(v, 30_000);
    // On from where the host stopped (the host's state wins after a split), within a few frames.
    expect(Math.abs(v.player.position() - hostAt)).toBeLessThan(0.5);
    expect(await t.playFor(v, 5000)).toBeLessThan(0.2);
    expect(v.together.stats().mismatches).toBe(0);
    v.together.dispose();
    t.host.dispose();
  }, 120_000);

  it('the host’s sync restarting (another file, after a stop) is found again by a viewer still watching', async () => {
    const t = await setup();
    const v = await t.startViewer();
    t.host.session.play();
    await t.untilBothMoving(v);
    t.host.dispose(); // sends stop
    await t.clock.run(500);
    expect(v.together.session.view.phase).toBe('dropped-out');
    const host2 = new WatchTogether({ role: 'host', room: t.hostRoom, port: t.hostPlayer, clock: t.clock });
    expect(await t.clock.until(() => host2.syncLinked && v.together.syncLinked, 10_000)).toBe(true);
    host2.session.play();
    await t.untilBothMoving(v);
    expect(await t.playFor(v, 3000)).toBeLessThan(0.2);
    v.together.dispose();
    host2.dispose();
  }, 120_000);

  it('"stop watching" on the viewer: the host sees the viewer leave, and a new start joins again', async () => {
    const t = await setup();
    const v = await t.startViewer();
    t.host.session.play();
    await t.untilBothMoving(v);
    v.together.dispose();
    v.player.stop();
    await t.clock.run(500);
    expect(t.host.session.view.phase).toBe('dropped-out');
    expect(t.host.session.chooseAlone()).toBe(true);
    await t.clock.run(3000);
    expect(t.hostPlayer.moving).toBe(true);
    const v2 = await t.startViewer();
    await t.untilBothMoving(v2);
    expect(t.gap(v2)).toBeLessThan(0.2);
    v2.together.dispose();
    t.host.dispose();
  }, 120_000);
});
