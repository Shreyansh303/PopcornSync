import { describe, expect, it } from 'vitest';
import type { ChannelLike } from './channel.ts';
import { FakeClock } from './fakeClock.ts';
import { createFakeLink, type FakeChannel } from './fakeChannel.ts';
import { Link, type LinkOptions } from './link.ts';
import { CHUNK_PAYLOAD_BYTES, chunkCountFor, encodeControl, encodeFrame, sha256Hex } from './protocol.ts';
import type { WindowFailed, WindowReceived } from './reassembler.ts';

const MiB = 1024 * 1024;

function randomBytes(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}

function pair(wireOpts: { bandwidthBytesPerSec?: number; latencyMs?: number } = {}, extra: Partial<LinkOptions> = {}) {
  const clock = new FakeClock();
  const fl = createFakeLink({ ...wireOpts, clock });
  const a = new Link({ control: fl.a.control, bulk: fl.a.bulk, self: { client: 'aaaaaaaaaaaaaaaa', name: 'Viewer', role: 'viewer' }, clock, ...extra });
  const b = new Link({ control: fl.b.control, bulk: fl.b.bulk, self: { client: 'bbbbbbbbbbbbbbbb', name: 'Host', role: 'host' }, clock, ...extra });
  const got: WindowReceived[] = [];
  const failed: WindowFailed[] = [];
  a.events.on('window', (w) => got.push(w));
  a.events.on('window-failed', (f) => failed.push(f));
  return { clock, fl, a, b, got, failed };
}

/** Host side: answers every request with the bytes from `windows`. */
function serve(host: Link, windows: Map<number, Uint8Array<ArrayBuffer>>) {
  host.events.on('request', ({ id, index }) => {
    const w = windows.get(index);
    if (w) host.supply(id, w);
    else host.failRequest(id, 'not-found', `no window ${index}`);
  });
}

describe('Link', () => {
  it('says hello, links up, and moves windows intact (SHA-256 checked)', async () => {
    const t = pair({ bandwidthBytesPerSec: 50e6, latencyMs: 10 });
    const windows = new Map([
      [0, randomBytes(3 * MiB + 123)],
      [1, randomBytes(1)],
      [2, new Uint8Array(0)],
    ]);
    serve(t.b, windows);
    await t.clock.until(() => t.a.linked && t.b.linked, 5000);
    expect(t.a.peer).toMatchObject({ name: 'Host', role: 'host', sid: t.b.sessionId });
    expect(t.b.peer).toMatchObject({ name: 'Viewer', role: 'viewer', sid: t.a.sessionId });
    const ids = t.a.request([0, 1, 2])!;
    expect(ids).toHaveLength(3);
    expect(await t.clock.until(() => t.got.length === 3, 10_000)).toBe(true);
    for (const w of t.got) expect(await sha256Hex(w.bytes)).toBe(await sha256Hex(windows.get(w.index)!));
    // Small windows may be delivered first: each is handed over once its hash is checked.
    expect(t.got.map((w) => w.index).sort()).toEqual([0, 1, 2]);
    expect(t.failed).toEqual([]);
    const s = t.a.stats();
    expect(s.windowsReceived).toBe(3);
    expect(s.rttMs).not.toBeNull();
  });

  it('keeps hello going until a late peer creates its channels', async () => {
    const clock = new FakeClock();
    const fl = createFakeLink({ clock, openDelayMs: [0, 3000] });
    const a = new Link({ control: fl.a.control, bulk: fl.a.bulk, self: { client: 'aaaaaaaaaaaaaaaa', name: 'A', role: 'viewer' }, clock });
    await clock.run(2900, 50);
    expect(fl.b.control.droppedBeforeOpen).toBeGreaterThan(3);
    const b = new Link({ control: fl.b.control, bulk: fl.b.bulk, self: { client: 'bbbbbbbbbbbbbbbb', name: 'B', role: 'host' }, clock });
    expect(await clock.until(() => a.linked && b.linked, 5000)).toBe(true);
  });

  it('reports a failed request as window-failed with the peer error code', async () => {
    const t = pair();
    serve(t.b, new Map());
    await t.clock.until(() => t.a.linked && t.b.linked);
    const [id] = t.a.request([99])!;
    await t.clock.until(() => t.failed.length === 1);
    expect(t.failed[0]).toEqual({ id, index: 99, reason: 'peer-error: not-found' });
  });

  it('cancel discards queued frames on the sender and in-flight ones on the receiver', async () => {
    const t = pair({ bandwidthBytesPerSec: 4e6, latencyMs: 20 });
    const big = randomBytes(16 * MiB);
    const small = randomBytes(MiB);
    serve(t.b, new Map([[0, big], [1, small]]));
    let peerCancelled = 0;
    t.b.events.on('cancelled', () => peerCancelled++);
    await t.clock.until(() => t.a.linked && t.b.linked);
    const [bigId] = t.a.request([0])!;
    await t.clock.run(800, 10);
    expect(t.a.stats().assemblingBytes).toBe(16 * MiB);
    t.a.cancel([bigId]);
    expect(t.failed).toEqual([{ id: bigId, index: 0, reason: 'cancelled' }]);
    expect(t.a.stats().assemblingBytes).toBe(0);
    await t.clock.until(() => peerCancelled === 1);
    expect(t.b.stats().queueLength).toBe(0);
    // What was already in the channel arrives and is thrown away.
    await t.clock.run(1000, 10);
    const dropped = t.a.stats().framesDropped.unknownRequest;
    expect(dropped).toBeGreaterThan(0);
    expect(dropped).toBeLessThanOrEqual(MiB / CHUNK_PAYLOAD_BYTES + 2);
    // The link still works afterwards.
    t.a.request([1]);
    expect(await t.clock.until(() => t.got.length === 1, 10_000)).toBe(true);
    expect(t.got[0].index).toBe(1);
    expect(t.got[0].bytes.byteLength).toBe(MiB);
  });

  it('keeps control round trips short while a big window is moving (1 MiB cap)', async () => {
    const t = pair({ bandwidthBytesPerSec: 10e6, latencyMs: 20 });
    serve(t.b, new Map([[0, randomBytes(32 * MiB)]]));
    const rtts: number[] = [];
    t.a.events.on('rtt', (r) => rtts.push(r));
    await t.clock.until(() => t.a.linked && t.b.linked);
    t.a.request([0]);
    expect(await t.clock.until(() => t.got.length === 1, 20_000, 5)).toBe(true);
    expect(rtts.length).toBeGreaterThan(2);
    // 40 ms of latency plus at most ~1 MiB queued ahead at 10 MB/s (~105 ms) on the shared wire.
    expect(Math.max(...rtts)).toBeLessThan(40 + 110 + 20);
  });

  it('reports a version mismatch and does not link', async () => {
    const clock = new FakeClock();
    const fl = createFakeLink({ clock });
    const a = new Link({ control: fl.a.control, bulk: fl.a.bulk, self: { client: 'aaaaaaaaaaaaaaaa', name: 'A', role: 'viewer' }, clock });
    const mismatches: { ours: number; theirs: number }[] = [];
    a.events.on('version-mismatch', (m) => mismatches.push(m));
    const replies: string[] = [];
    fl.b.control.addEventListener('message', (e) => replies.push((e as MessageEvent).data));
    await clock.run(10);
    for (let i = 0; i < 3; i++) fl.b.control.send(JSON.stringify({ v: 2, t: 'hello', client: 'bbbbbbbbbbbbbbbb', name: 'B', role: 'host', sid: 5 }));
    await clock.run(100);
    expect(mismatches).toEqual([{ ours: 1, theirs: 2 }]);
    expect(a.linked).toBe(false);
    expect(replies.some((r) => r.includes('"version-mismatch"'))).toBe(true);
  });

  it('drops malformed control messages without throwing and still links', async () => {
    const clock = new FakeClock();
    const fl = createFakeLink({ clock });
    const logs: string[] = [];
    const a = new Link({ control: fl.a.control, bulk: fl.a.bulk, self: { client: 'aaaaaaaaaaaaaaaa', name: 'A', role: 'viewer' }, clock, log: (type) => logs.push(type) });
    await clock.run(10);
    const raw = fl.b.control;
    for (const junk of ['{', '[]', '{"v":1,"t":"req","items":"x","urgent":false}', '{"v":1,"t":"nope"}', 'x'.repeat(20_000)]) raw.send(junk);
    raw.send(new Uint8Array([1, 2, 3]));
    fl.b.bulk.send(new Uint8Array([9, 9, 9]));
    await clock.run(50);
    expect(a.stats().controlDropped).toBe(6);
    expect(logs.filter((l) => l === 'control-dropped')).toHaveLength(6);
    // A proper hello still works afterwards.
    raw.send(encodeControl({ t: 'hello', client: 'bbbbbbbbbbbbbbbb', name: 'B', role: 'host', sid: 5 }));
    await clock.run(50);
    expect(a.linked).toBe(true);
  });

  it('drops frames from another session (an old link) and frames for requests it never made', async () => {
    const t = pair();
    await t.clock.until(() => t.a.linked && t.b.linked);
    const bulkB = t.fl.b.bulk as FakeChannel;
    const [id] = t.a.request([0])!;
    const payload = new Uint8Array(10);
    const frame = (session: number, requestId: number) =>
      encodeFrame({ session, requestId, windowIndex: 0, chunkIndex: 0, chunkCount: chunkCountFor(10), totalLength: 10 }, payload);
    bulkB.send(frame(t.a.sessionId ^ 1, id)); // old session id
    bulkB.send(frame(t.a.sessionId, id + 100)); // unknown request
    await t.clock.run(50);
    expect(t.a.stats().framesDropped).toEqual({ malformed: 0, staleSession: 1, unknownRequest: 1 });
    expect(t.a.stats().assemblingBytes).toBe(0);
    expect(t.a.outstanding()).toEqual([{ id, index: 0 }]);
  });

  it('fails outstanding requests with link-lost when the channels close', async () => {
    const t = pair({ bandwidthBytesPerSec: 2e6 });
    serve(t.b, new Map([[0, randomBytes(8 * MiB)]]));
    const closed: string[] = [];
    t.a.events.on('closed', ({ reason }) => closed.push(reason));
    await t.clock.until(() => t.a.linked && t.b.linked);
    const [id] = t.a.request([0])!;
    await t.clock.run(500);
    t.fl.wire.disconnect();
    await t.clock.run(10);
    expect(closed).toEqual(['channel closed']);
    expect(t.failed).toEqual([{ id, index: 0, reason: 'link-lost' }]);
    expect(t.a.state).toBe('closed');
    expect(t.b.state).toBe('closed');
  });

  it('carries extension messages only for registered types', async () => {
    const extensions = new Map([['chat', (m: Record<string, unknown>) => typeof m.text === 'string']]);
    const t = pair({}, { extensions });
    const seen: unknown[] = [];
    t.b.events.on('message', (m) => seen.push(m));
    await t.clock.until(() => t.a.linked && t.b.linked);
    expect(t.a.send({ t: 'chat', text: 'hi' })).toBe(true);
    t.a.send({ t: 'chat', text: 5 });
    t.a.send({ t: 'sync', at: 1 });
    await t.clock.run(50);
    expect(seen).toEqual([{ v: 1, t: 'chat', text: 'hi' }]);
  });
});

describe('Link: nothing is reported sent and then dropped', () => {
  it('cuts an over-long error so the requester always hears back', async () => {
    const t = pair({ bandwidthBytesPerSec: 10e6, latencyMs: 5 });
    const answered: boolean[] = [];
    t.b.events.on('request', ({ id }) => answered.push(t.b.failRequest(id, 'remux-failed-' + 'c'.repeat(100), 'x'.repeat(600))));
    await t.clock.until(() => t.a.linked && t.b.linked);
    const [id] = t.a.request([3])!;
    expect(await t.clock.until(() => t.failed.length === 1, 5000)).toBe(true);
    expect(answered).toEqual([true]);
    expect(t.failed[0].id).toBe(id);
    expect(t.failed[0].reason).toBe(`peer-error: remux-failed-${'c'.repeat(64 - 'remux-failed-'.length)}`);
    expect(t.a.outstanding()).toEqual([]);
    expect(t.a.stats().controlDropped).toBe(0);
    // Answering again (or a request that is not queued) says so.
    expect(t.b.failRequest(id, 'x', 'y')).toBe(false);
  });

  it('refuses an extension message the other side would drop as too long', async () => {
    const ext = new Map([['chat', () => true]]);
    const logs: string[] = [];
    const t = pair({ latencyMs: 5 }, { extensions: ext, log: (type) => logs.push(type) });
    let got = 0;
    t.b.events.on('message', () => got++);
    await t.clock.until(() => t.a.linked && t.b.linked);
    expect(t.a.send({ t: 'chat', text: 'y'.repeat(17_000) })).toBe(false);
    expect(logs).toContain('control-too-long');
    expect(t.a.send({ t: 'chat', text: 'y'.repeat(1000) })).toBe(true);
    await t.clock.run(100);
    expect(got).toBe(1);
  });

  it('makes all of a request or none of it (no failure events for ids never handed out)', async () => {
    const t = pair({}, { limits: { maxOutstanding: 3 } });
    await t.clock.until(() => t.a.linked && t.b.linked);
    expect(t.a.request([1, 2])).toHaveLength(2);
    expect(t.a.request([3, 4])).toBeNull();
    await t.clock.run(50);
    expect(t.failed).toEqual([]);
    expect(t.a.outstanding().map((o) => o.index)).toEqual([1, 2]);
  });

  it('refuses window indexes the other side would drop, so no request can hang', async () => {
    const t = pair();
    await t.clock.until(() => t.a.linked && t.b.linked);
    for (const bad of [[-1], [1.5], [2 ** 31], [Number.NaN], [Infinity], ['3' as unknown as number], [4, -1]]) {
      expect(() => t.a.request(bad), JSON.stringify(bad)).toThrow(RangeError);
    }
    expect(t.a.outstanding()).toEqual([]);
    serve(t.b, new Map([[2 ** 31 - 1, randomBytes(1000)]]));
    t.a.request([2 ** 31 - 1]);
    expect(await t.clock.until(() => t.got.length === 1)).toBe(true);
    expect(t.failed).toEqual([]);
  });

  it('takes request ids from the given counter, so they need not restart per link', async () => {
    let next = 1000;
    const t = pair({}, { nextRequestId: () => next++ });
    await t.clock.until(() => t.a.linked && t.b.linked);
    expect(t.a.request([5, 6])).toEqual([1000, 1001]);
  });

  it('answers repeated hellos from someone it turns away with one room-full', async () => {
    const clock = new FakeClock();
    const fl = createFakeLink({ clock });
    new Link({ control: fl.a.control, bulk: fl.a.bulk, self: { client: 'aaaaaaaaaaaaaaaa', name: 'A', role: 'viewer' }, clock, active: false, decide: () => 'room-full' });
    const replies: string[] = [];
    fl.b.control.addEventListener('message', (e) => replies.push((e as MessageEvent).data));
    await clock.run(10);
    for (let i = 0; i < 4; i++) {
      fl.b.control.send(encodeControl({ t: 'hello', client: 'cccccccccccccccc', name: 'C', role: 'viewer', sid: 9 }));
      await clock.run(100);
    }
    expect(replies.filter((r) => r.includes('"room-full"'))).toHaveLength(1);
  });
});

describe('Reassembler edge cases (through a Link)', () => {
  async function linkedWithRawSender() {
    const clock = new FakeClock();
    const fl = createFakeLink({ clock });
    const a = new Link({ control: fl.a.control, bulk: fl.a.bulk, self: { client: 'aaaaaaaaaaaaaaaa', name: 'A', role: 'viewer' }, clock, limits: { maxAssemblingBytes: 4 * MiB } });
    const got: WindowReceived[] = [];
    const failed: WindowFailed[] = [];
    a.events.on('window', (w) => got.push(w));
    a.events.on('window-failed', (f) => failed.push(f));
    await clock.run(10);
    const ctl: ChannelLike = fl.b.control;
    ctl.send(encodeControl({ t: 'hello', client: 'bbbbbbbbbbbbbbbb', name: 'B', role: 'host', sid: 5 }));
    await clock.run(10);
    expect(a.linked).toBe(true);
    const sendWindow = async (id: number, index: number, bytes: Uint8Array<ArrayBuffer>, opts: { doneFirst?: boolean; sha?: string; doneBytes?: number; skipChunk?: number } = {}) => {
      const done = encodeControl({ t: 'window-done', id, index, bytes: opts.doneBytes ?? bytes.byteLength, sha256: opts.sha ?? (await sha256Hex(bytes)) });
      if (opts.doneFirst) ctl.send(done);
      const count = chunkCountFor(bytes.byteLength);
      for (let c = 0; c < count; c++) {
        if (c === opts.skipChunk) continue;
        const payload = bytes.subarray(c * CHUNK_PAYLOAD_BYTES, (c + 1) * CHUNK_PAYLOAD_BYTES);
        fl.b.bulk.send(encodeFrame({ session: a.sessionId, requestId: id, windowIndex: index, chunkIndex: c, chunkCount: count, totalLength: bytes.byteLength }, payload));
      }
      if (!opts.doneFirst) ctl.send(done);
    };
    return { clock, a, got, failed, sendWindow };
  }

  it('delivers when window-done arrives before the last frame', async () => {
    const t = await linkedWithRawSender();
    const [id] = t.a.request([3])!;
    const bytes = randomBytes(200_000);
    await t.sendWindow(id, 3, bytes, { doneFirst: true });
    await t.clock.until(() => t.got.length === 1);
    expect(t.got[0].bytes).toEqual(bytes);
  });

  it('rejects a hash mismatch, a length mismatch and a window over the memory cap; one with a piece missing just waits for it', async () => {
    const t = await linkedWithRawSender();
    const [a, b, c, d] = t.a.request([0, 1, 2, 3])!;
    await t.sendWindow(a, 0, randomBytes(100_000), { sha: 'f'.repeat(64) });
    await t.sendWindow(b, 1, randomBytes(100_000), { doneBytes: 99_999 });
    await t.sendWindow(c, 2, randomBytes(200_000), { skipChunk: 1 });
    await t.sendWindow(d, 3, randomBytes(5 * MiB));
    await t.clock.until(() => t.failed.length === 3);
    await t.clock.run(1000);
    expect(t.failed.map((f) => f.reason).sort()).toEqual(['hash-mismatch', 'length-mismatch', 'limit']);
    expect(t.got).toEqual([]);
    expect(t.a.stats().assemblingBytes).toBeGreaterThan(0); // c: the piece can still come, on another lane
    t.a.cancel([c]);
    expect(t.a.stats().assemblingBytes).toBe(0);
  });
});
