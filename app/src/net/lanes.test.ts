// The extra connections for the movie (lanes.ts, sendLane.ts), through two Links on fake wires: each lane
// has a wire of its own, as each real one has a connection of its own.
import { describe, expect, it } from 'vitest';
import type { Clock } from './channel.ts';
import { createFakeLink, FakeWire, type FakeChannel } from './fakeChannel.ts';
import { FakeClock } from './fakeClock.ts';
import type { LaneConn } from './lanes.ts';
import { Link, type LinkOptions } from './link.ts';
import { parseControl, sha256Hex } from './protocol.ts';
import type { WindowFailed, WindowReceived } from './reassembler.ts';

const MiB = 1024 * 1024;

/** Connections between two pages: an offer names a wire, the answer picks up its other end. */
class LaneWorld {
  readonly wires = new Map<string, FakeWire>();
  private n = 0;
  /** The next lanes that never connect. */
  dead = 0;
  readonly clock: Clock;
  private readonly bps: number;
  private readonly latencyMs: number;

  constructor(clock: Clock, bps: number, latencyMs: number) {
    this.clock = clock;
    this.bps = bps;
    this.latencyMs = latencyMs;
  }

  /** Both ends of a pair open once the answer is in. */
  private readonly ends = new Map<string, FakeChannel>();

  open = (): LaneConn => {
    let real: FakeChannel | null = null;
    let closed = false;
    const queue: [string, (e: Event) => void][] = [];
    const channel = {
      get readyState() {
        return closed ? 'closed' : (real?.readyState ?? 'connecting');
      },
      get bufferedAmount() {
        return real?.bufferedAmount ?? 0;
      },
      bufferedAmountLowThreshold: 0,
      binaryType: 'arraybuffer',
      send: (d: ArrayBuffer) => real!.send(d),
      close: () => real?.close(),
      addEventListener: (type: string, fn: (e: Event) => void) => (real ? real.addEventListener(type, fn) : void queue.push([type, fn])),
      removeEventListener: () => {},
    } as unknown as LaneConn['channel'];
    const take = (ch: FakeChannel) => {
      real = ch;
      for (const [type, fn] of queue.splice(0)) {
        ch.addEventListener(type, fn);
        if (type === 'open' && ch.readyState === 'open') fn(new Event('open')); // it opened before this end was handed over
      }
    };
    const failed: (() => void)[] = [];
    let id = '';
    return {
      channel,
      offer: async () => {
        id = `wire-${++this.n}`;
        return id;
      },
      answer: async (offer) => {
        id = offer;
        if (this.dead > 0) {
          this.dead--;
          return 'dead';
        }
        const wire = new FakeWire({ bandwidthBytesPerSec: this.bps, latencyMs: this.latencyMs, clock: this.clock });
        const [a, b] = wire.channelPair(id, { openDelayMs: [30, 30] });
        this.wires.set(id, wire);
        this.ends.set(id, a);
        take(b);
        return id;
      },
      accept: async (answer) => {
        const mine = this.ends.get(answer);
        if (mine) take(mine);
      },
      onCandidate: () => {},
      addCandidate: () => {},
      onFailed: (fn) => failed.push(fn),
      close: () => {
        if (closed) return;
        closed = true;
        real?.close();
      },
    };
  };
}

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

async function pair(o: { lanes?: number; laneBps?: number; latencyMs?: number; viewerLanes?: boolean; dead?: number } = {}) {
  const clock = new FakeClock();
  const main = createFakeLink({ clock, bandwidthBytesPerSec: 20e6, latencyMs: o.latencyMs ?? 15 });
  const world = new LaneWorld(clock, o.laneBps ?? 400_000, o.latencyMs ?? 15);
  world.dead = o.dead ?? 0;
  const make = (side: 'a' | 'b', lanes: boolean, extra: Partial<LinkOptions> = {}) =>
    new Link({
      control: main[side].control, bulk: main[side].bulk, clock,
      self: side === 'a' ? { client: 'aaaaaaaaaaaaaaaa', name: 'Viewer', role: 'viewer' } : { client: 'bbbbbbbbbbbbbbbb', name: 'Host', role: 'host' },
      ...(lanes ? { openLane: world.open, lanes: o.lanes ?? 8 } : {}), ...extra,
    });
  const viewer = make('a', o.viewerLanes !== false);
  const host = make('b', true);
  const got: WindowReceived[] = [];
  const failed: WindowFailed[] = [];
  viewer.events.on('window', (w) => got.push(w));
  viewer.events.on('window-failed', (f) => failed.push(f));
  const sent = new Map<number, Uint8Array<ArrayBuffer>>();
  host.events.on('request', ({ id, index }) => host.supply(id, sent.get(index)!));
  expect(await clock.until(() => viewer.linked && host.linked, 5000)).toBe(true);
  return { clock, main, world, viewer, host, got, failed, sent };
}

describe('lanes', () => {
  it('carries the movie over all of them together, and leaves the first connection free', async () => {
    const t = await pair({ lanes: 8, laneBps: 400_000 }); // 8 x 3.2 Mbps
    expect(await t.clock.until(() => t.host.stats().lanes === 8, 10_000)).toBe(true);
    for (let i = 0; i < 6; i++) t.sent.set(i, randomBytes(4 * MiB));
    const before = t.main.b.bulk.sentBytes;
    const t0 = t.clock.now();
    t.viewer.request([0, 1, 2, 3, 4, 5]);
    expect(await t.clock.until(() => t.got.length === 6, 60_000)).toBe(true);
    const bps = (24 * MiB * 1000) / (t.clock.now() - t0);
    expect(bps).toBeGreaterThan(0.75 * 8 * 400_000);
    expect(t.main.b.bulk.sentBytes - before).toBe(0);
    for (const w of t.got) expect(await sha256Hex(w.bytes)).toBe(await sha256Hex(t.sent.get(w.index)!));
    expect(t.failed).toEqual([]);
    expect(t.host.stats().flowMode).toBe('lanes');
  });

  it('sends again what was on its way on a lane that dies, and replaces the lane', async () => {
    const t = await pair({ lanes: 4 });
    await t.clock.until(() => t.host.stats().lanes === 4, 10_000);
    t.sent.set(0, randomBytes(6 * MiB));
    t.viewer.request([0]);
    await t.clock.run(800, 10);
    [...t.world.wires.values()][1].disconnect();
    await t.clock.run(50, 10);
    expect(t.host.stats().lanes).toBe(3);
    expect(await t.clock.until(() => t.got.length === 1, 30_000)).toBe(true);
    expect(await sha256Hex(t.got[0].bytes)).toBe(await sha256Hex(t.sent.get(0)!));
    expect(t.host.stats().framesResent).toBeGreaterThan(0);
    expect(t.failed).toEqual([]);
    expect(await t.clock.until(() => t.host.stats().lanes === 4 && t.viewer.stats().lanes === 4, 10_000)).toBe(true);
  });

  it('does not send again what was cancelled once all of it had been handed out', async () => {
    const t = await pair({ lanes: 3, laneBps: 100_000 });
    await t.clock.until(() => t.host.stats().lanes === 3, 10_000);
    t.sent.set(0, randomBytes(300_000));
    const [id] = t.viewer.request([0])!;
    await t.clock.until(() => t.host.stats().windowsSent === 1, 10_000); // on its way, not there yet
    expect(t.host.stats().inFlightBytes).toBeGreaterThan(0);
    t.viewer.cancel([id]);
    await t.clock.run(50, 10);
    t.world.dead = 1000;
    const onBulk = t.main.b.bulk.sentBytes;
    for (const w of t.world.wires.values()) w.disconnect();
    await t.clock.run(5000, 10);
    expect(t.host.stats().framesResent).toBe(0);
    expect(t.main.b.bulk.sentBytes).toBe(onBulk);
  });

  it('goes around a lane that only stalls', async () => {
    const t = await pair({ lanes: 4 });
    await t.clock.until(() => t.host.stats().lanes === 4, 10_000);
    t.sent.set(0, randomBytes(5 * MiB));
    t.viewer.request([0]);
    await t.clock.run(800, 10);
    [...t.world.wires.values()][2].setBandwidth(1); // what is sent there from now on never arrives
    expect(await t.clock.until(() => t.got.length === 1, 20_000)).toBe(true);
    expect(await sha256Hex(t.got[0].bytes)).toBe(await sha256Hex(t.sent.get(0)!));
    expect(t.host.stats().framesResent).toBeGreaterThan(0);
  });

  it('goes on over the first connection when every lane is gone', async () => {
    const t = await pair({ lanes: 3 });
    await t.clock.until(() => t.host.stats().lanes === 3, 10_000);
    t.sent.set(0, randomBytes(5 * MiB)).set(1, randomBytes(2 * MiB));
    t.viewer.request([0, 1]);
    await t.clock.run(700, 10);
    t.world.dead = 1000; // and no new one comes up
    for (const w of t.world.wires.values()) w.disconnect();
    expect(await t.clock.until(() => t.got.length === 2, 30_000)).toBe(true);
    for (const w of t.got) expect(await sha256Hex(w.bytes)).toBe(await sha256Hex(t.sent.get(w.index)!));
    expect(t.host.stats().lanes).toBe(0);
    expect(t.failed).toEqual([]);
  });

  it('keeps trying for lanes that do not come up, more seldom each time', async () => {
    const t = await pair({ lanes: 4, dead: 6 });
    expect(await t.clock.until(() => t.host.stats().lanes === 4 && t.viewer.stats().lanes === 4, 60_000, 50)).toBe(true);
  });

  it('works with a page that knows no lanes', async () => {
    const t = await pair({ viewerLanes: false });
    t.sent.set(0, randomBytes(2 * MiB));
    t.viewer.request([0]);
    expect(await t.clock.until(() => t.got.length === 1, 20_000)).toBe(true);
    expect(t.host.stats().lanes).toBe(0);
  });

  it('an urgent window goes before the others, on lanes too; a cancelled one stops', async () => {
    const t = await pair({ lanes: 4 });
    await t.clock.until(() => t.host.stats().lanes === 4, 10_000);
    for (let i = 0; i < 4; i++) t.sent.set(i, randomBytes(4 * MiB));
    const ids = t.viewer.request([0, 1, 2])!;
    await t.clock.run(500, 10);
    t.viewer.request([3], { urgent: true });
    t.viewer.cancel([ids[1]]);
    expect(await t.clock.until(() => t.got.length === 3, 60_000)).toBe(true);
    expect(t.got.map((w) => w.index)).toEqual([3, 0, 2]);
  });

  it('both sides close everything with the link', async () => {
    const t = await pair({ lanes: 4 });
    await t.clock.until(() => t.host.stats().lanes === 4, 10_000);
    t.host.close('test');
    await t.clock.run(200, 10);
    expect(t.viewer.stats().state).toBe('closed');
    await t.clock.run(60_000, 1000);
    expect(t.world.wires.size).toBe(4); // and makes no new ones
  });

  it('refuses malformed lane messages', () => {
    const parse = (m: object) => parseControl(JSON.stringify({ v: 1, ...m })).kind;
    expect(parse({ t: 'lane', k: 'offer', n: 1, sdp: 'x' })).toBe('core');
    expect(parse({ t: 'lane', k: 'gone', n: 1 })).toBe('core');
    expect(parse({ t: 'lane', k: 'offer', n: 1 })).toBe('drop');
    expect(parse({ t: 'lane', k: 'offer', n: 0, sdp: 'x' })).toBe('drop');
    expect(parse({ t: 'lane', k: 'other', n: 1, sdp: 'x' })).toBe('drop');
    expect(parse({ t: 'progress', bytes: 5, lanes: [[1, 5], [2, 7]] })).toBe('core');
    expect(parse({ t: 'progress', bytes: 5, lanes: [[1, -5]] })).toBe('drop');
    expect(parse({ t: 'progress', bytes: 5, lanes: [[0, 5]] })).toBe('drop');
    expect(parse({ t: 'progress', bytes: 5, lanes: Array.from({ length: 65 }, (_, i) => [i + 1, 1]) })).toBe('drop');
  });
});
