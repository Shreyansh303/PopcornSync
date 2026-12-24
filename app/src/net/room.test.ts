import { describe, expect, it } from 'vitest';
import { FakeClock } from './fakeClock.ts';
import { FakeSignalingHub } from './fakeSignaling.ts';
import type { Role } from './protocol.ts';
import type { WindowFailed, WindowReceived } from './reassembler.ts';
import { joinRoom, type Near, type Room, type RoomEvents, type RoomRequest } from './room.ts';
import type { Signaling, SignalingFactory } from './signaling.ts';
import { FakeBrowser, FakeStorage, type FakeTab } from './fakeTabs.ts';
import type { Tabs } from './tabs.ts';

const MiB = 1024 * 1024;
const PASS = 'correct horse battery staple 42';

function setup(hubOpts: ConstructorParameters<typeof FakeSignalingHub>[0] = {}) {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, ...hubOpts });
  const rooms: Room[] = [];
  const passphrasesSeen: string[] = [];
  /** Each room's first signaling object, by display name. */
  const sigOf = new Map<string, Signaling>();
  let joining = '';
  const signaling: SignalingFactory = (cfg) => {
    passphrasesSeen.push(cfg.passphrase);
    const sig = hub.factory(cfg);
    if (joining) sigOf.set(joining, sig);
    return sig;
  };
  const join = (name: string, role: Role, passphrase = PASS, roomName = 'movie-night', clientId?: string, tabs?: Tabs) => {
    joining = name;
    sigOf.delete(name);
    const room = joinRoom(roomName, passphrase, name, { role, signaling, clock, relayUrls: ['wss://relay.example'], clientId, tabs });
    joining = '';
    rooms.push(room);
    return room;
  };
  /** The page behind `name` is gone with no goodbye (crash, closed laptop): its links go silent for the others. */
  const vanish = (name: string, room: Room) => {
    void name;
    hub.vanish((room as unknown as { signaling: Signaling }).signaling);
    void room.leave();
  };
  return { clock, hub, join, rooms, passphrasesSeen, sigOf, vanish };
}

/** Every string reachable from `root` through properties, arrays, Maps and Sets. */
function stringsIn(root: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<unknown>();
  const stack: unknown[] = [root];
  while (stack.length) {
    const v = stack.pop();
    if (typeof v === 'string') out.push(v);
    if (typeof v !== 'object' || v === null || seen.has(v)) continue;
    seen.add(v);
    if (ArrayBuffer.isView(v) || v instanceof ArrayBuffer) continue;
    if (v instanceof Map) for (const [k, x] of v) stack.push(k, x);
    else if (v instanceof Set) for (const x of v) stack.push(x);
    else for (const k of Object.getOwnPropertyNames(v)) stack.push((v as Record<string, unknown>)[k]);
  }
  return out;
}

/** Records every event a room emits, by type. */
function record(room: Room) {
  const seen: { [K in keyof RoomEvents]?: RoomEvents[K][] } = {};
  const types: (keyof RoomEvents)[] = ['status', 'peer-arrived', 'peer-connected', 'peer-left', 'link-lost', 'link-restored', 'room-full', 'connection-kind', 'retrying', 'error', 'window', 'window-failed', 'request', 'cancelled', 'elsewhere', 'taken-over'];
  for (const t of types) room.events.on(t, (p) => ((seen[t] ??= []) as unknown[]).push(p));
  return seen;
}

function serve(room: Room, windows: Map<number, Uint8Array<ArrayBuffer>>) {
  room.events.on('request', (r) => {
    const w = windows.get(r.index);
    if (w) room.supply(r, w);
    else room.failRequest(r, 'not-found', 'no such window');
  });
}

const bytes = (n: number) => {
  const b = new Uint8Array(n);
  for (let i = 0; i < n; i++) b[i] = (i * 31 + 7) & 0xff;
  return b;
};

describe('Room', () => {
  it('two people join, link up and see each other', async () => {
    const t = setup();
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    const hs = record(host);
    const vs = record(viewer);
    expect(await t.clock.until(() => host.linked && viewer.linked, 10_000)).toBe(true);
    expect(host.phase).toBe('connected');
    expect(vs['peer-connected']).toEqual([{ name: 'Ann', role: 'host', restored: false }]);
    expect(hs['peer-connected']).toEqual([{ name: 'Bo', role: 'viewer', restored: false }]);
    await t.clock.run(3000, 50);
    expect(viewer.stats().connection?.relayed).toBe(false);
    expect(vs['connection-kind']?.[0].words).toBe('direct (peer to peer)');
    expect(viewer.stats().link?.rttMs).not.toBeNull();
  });

  it('retries automatically when the first connect attempt fails', async () => {
    const t = setup();
    t.hub.failNextConnects = 1;
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    const hs = record(host);
    await t.clock.run(100);
    expect(host.phase).toBe('connecting');
    expect(await t.clock.until(() => host.linked && viewer.linked, 30_000, 50)).toBe(true);
    expect(hs.retrying?.length).toBeGreaterThanOrEqual(1);
    expect(host.stats().attempt).toBeGreaterThanOrEqual(2);
  });

  it('retries when a peer was seen but never linked (connect timeout)', async () => {
    const t = setup();
    const host = t.join('Ann', 'host');
    const hs = record(host);
    // A "viewer" whose channels never carry anything: its signaling shows up, nothing answers hello.
    const ghost = t.hub.factory({ appId: 'popcornsync-app-v1', roomName: 'movie-night', passphrase: PASS, relayUrls: [], controlPriority: false });
    ghost.onPeerJoin(() => {});
    await t.clock.run(25_000, 100);
    expect(hs.retrying?.[0]).toMatchObject({ reason: 'connect timeout' });
    await ghost.leave();
    const viewer = t.join('Bo', 'viewer');
    expect(await t.clock.until(() => host.linked && viewer.linked, 60_000, 50)).toBe(true);
  });

  it('turns away a third person: they see room full, the two inside carry on', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    serve(host, new Map([[0, bytes(2 * MiB)]]));
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    const vs = record(viewer);
    const third = t.join('Cy', 'viewer');
    const cs = record(third);
    // Turned away, tries once more a few seconds later (the one it would replace might be gone), then stops.
    expect(await t.clock.until(() => third.phase === 'room-full', 30_000, 50)).toBe(true);
    expect(cs.retrying).toHaveLength(1);
    expect(cs['room-full']?.[0].side).toBe('rejected-us');
    expect(cs['peer-connected']).toBeUndefined();
    expect(hs['room-full']).toEqual([{ side: 'rejected-other', name: 'Cy' }]);
    expect(vs['room-full']).toEqual([{ side: 'rejected-other', name: 'Cy' }]);
    expect(host.phase).toBe('connected');
    expect(viewer.phase).toBe('connected');
    expect(hs['link-lost']).toBeUndefined();
    // The pair still works.
    viewer.request([0]);
    expect(await t.clock.until(() => (vs.window?.length ?? 0) === 1, 10_000)).toBe(true);
    expect(t.hub.memberCount).toBe(2);
  });

  it('reconnects after the link drops: link-lost, then link-restored on new session ids', async () => {
    const t = setup({ bandwidthBytesPerSec: 4e6, latencyMs: 10 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    const big = bytes(8 * MiB);
    serve(host, new Map([[0, big]]));
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    const vs = record(viewer);
    const oldSession = viewer.link!.sessionId;
    const [id] = viewer.request([0])!;
    await t.clock.run(700, 10);
    expect(viewer.stats().link!.assemblingBytes).toBe(8 * MiB);
    t.hub.cutAll();
    await t.clock.run(50);
    expect(viewer.phase).toBe('reconnecting');
    expect(host.phase).toBe('reconnecting');
    expect(vs['link-lost']).toHaveLength(1);
    expect(hs['link-lost']).toHaveLength(1);
    // The partial window of the old session is dropped.
    expect(vs['window-failed']).toEqual([{ id, index: 0, reason: 'link-lost' } satisfies WindowFailed]);
    expect(await t.clock.until(() => host.linked && viewer.linked, 60_000, 50)).toBe(true);
    expect(vs['link-restored']).toEqual([{ name: 'Ann', role: 'host' }]);
    expect(hs['link-restored']).toEqual([{ name: 'Bo', role: 'viewer' }]);
    expect(vs['peer-connected']).toEqual([{ name: 'Ann', role: 'host', restored: true }]);
    expect(vs['peer-left']).toBeUndefined();
    expect(viewer.link!.sessionId).not.toBe(oldSession);
    // Ask again; it arrives intact on the new link.
    viewer.request([0]);
    expect(await t.clock.until(() => (vs.window?.length ?? 0) === 1, 30_000)).toBe(true);
    const w = vs.window![0] as WindowReceived;
    expect(w.bytes).toEqual(big);
  });

  it('a bye means the peer left: no reconnecting', async () => {
    const t = setup();
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    const leaving = viewer.leave(); // waits on the (fake) clock for the bye to go out
    await t.clock.run(1000);
    await leaving;
    expect(hs['peer-left']).toEqual([{ name: 'Bo', role: 'viewer', reason: 'bye' }]);
    expect(host.phase).toBe('waiting');
    expect(viewer.phase).toBe('left');
    // Someone new can join now.
    const other = t.join('Cy', 'viewer');
    expect(await t.clock.until(() => host.linked && other.linked, 10_000)).toBe(true);
  });

  it('a peer that never comes back is reported gone after the give-up time', async () => {
    const t = setup();
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    // The viewer's tab vanishes without a bye.
    (viewer as unknown as { main: { link: { sendBye: () => void } } | null }).main!.link.sendBye = () => {};
    const leaving = viewer.leave();
    await t.clock.run(65_000, 200);
    await leaving;
    expect(hs['peer-left']).toEqual([{ name: 'Bo', role: 'viewer', reason: 'lost' }]);
    expect(host.phase).toBe('waiting');
  });

  it('says so when someone in the room has another passphrase', async () => {
    const t = setup();
    const host = t.join('Ann', 'host');
    const hs = record(host);
    t.join('Bo', 'viewer', 'wrong passphrase');
    await t.clock.run(500);
    expect(hs.error?.[0].code).toBe('decrypt-failed');
    expect(host.linked).toBe(false);
  });

  it('never puts the passphrase in logs, stats or the room object', async () => {
    const t = setup({ bandwidthBytesPerSec: 4e6 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    serve(host, new Map([[0, bytes(2 * MiB)]]));
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    viewer.request([0]);
    await t.clock.run(300);
    t.hub.cutAll();
    await t.clock.until(() => host.linked && viewer.linked, 60_000, 50);
    t.join('Cy', 'viewer');
    await t.clock.run(3000, 50);
    // It did reach the signaling layer (that is its one job there).
    expect(t.passphrasesSeen.length).toBeGreaterThan(3);
    expect(t.passphrasesSeen.every((p) => p === PASS)).toBe(true);
    for (const room of t.rooms) {
      for (const text of [JSON.stringify(room.log.entries()), JSON.stringify(room.stats())]) {
        expect(text.includes(PASS)).toBe(false);
        expect(text.includes('horse battery')).toBe(false);
      }
      // Nothing reachable from the room object holds it either (closures and #private fields aside).
      expect(stringsIn(room).filter((s) => s.includes('horse battery'))).toEqual([]);
    }
  });
});

describe('Room: reconnects never mix up requests', () => {
  it('an answer or a cancel that races a reconnect can never reach a different request', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    const vs = record(viewer);
    // The host app produces windows slowly; it keeps the requests it was given.
    const asked: RoomRequest[] = [];
    host.events.on('request', (r) => asked.push(r));
    const [oldId] = viewer.request([100])!;
    await t.clock.run(100);
    expect(asked).toHaveLength(1);
    const old = asked[0];
    t.hub.cutAll();
    await t.clock.run(50);
    // During the gap: nothing to answer on.
    expect(host.supply(old, bytes(1000))).toBe(false);
    expect(await t.clock.until(() => host.linked && viewer.linked, 60_000, 50)).toBe(true);
    // Everything asked on the old link is void, and the host was told.
    expect(hs.cancelled).toContainEqual({ ids: [], all: true, link: old.link });
    const [newId] = viewer.request([104])!;
    expect(newId).not.toBe(oldId);
    await t.clock.run(100);
    const fresh = asked[1];
    expect(fresh).toMatchObject({ id: newId, index: 104 });
    expect(fresh.link).not.toBe(old.link);
    // The late answer for window 100 finds nothing, whichever id it carries.
    expect(host.supply(old, bytes(1000))).toBe(false);
    expect(host.supply({ id: newId, link: old.link }, bytes(1000))).toBe(false);
    expect(host.failRequest(old, 'late', 'too late')).toBe(false);
    // A late cancel of the old id leaves the new request alone.
    viewer.cancel([oldId]);
    await t.clock.run(100);
    const w104 = bytes(300_000);
    expect(host.supply(fresh, w104)).toBe(true);
    expect(await t.clock.until(() => (vs.window?.length ?? 0) === 1, 10_000)).toBe(true);
    const w = vs.window![0] as WindowReceived;
    expect(w).toMatchObject({ id: newId, index: 104 });
    expect(w.bytes).toEqual(w104);
  });

  it('a room that is left stays left, whatever the other side is doing at that moment', async () => {
    // The viewer lost the link and comes back on a new one while the host, who has not noticed, leaves.
    for (let after = 1900; after <= 2200; after += 20) {
      const t = setup({ latencyMs: 40 });
      const host = t.join('Ann', 'host', PASS, 'movie-night', 'aaaaaaaaaaaaaaaa');
      const viewer = t.join('Bo', 'viewer', PASS, 'movie-night', 'bbbbbbbbbbbbbbbb');
      await t.clock.until(() => host.linked && viewer.linked, 10_000);
      t.hub.cutOneSide(t.sigOf.get('Bo')!);
      await t.clock.run(after);
      void host.leave();
      const again = t.join('Ann', 'host', PASS, 'movie-night', 'aaaaaaaaaaaaaaaa');
      await t.clock.run(30_000);
      expect([after, host.phase, t.hub.memberCount]).toEqual([after, 'left', 2]);
      const s = record(viewer);
      await t.clock.run(20_000);
      expect([again.phase, viewer.phase, s['link-lost']]).toEqual(['connected', 'connected', undefined]);
    }
  });

  it('a cut only one side notices: the other gets link-lost before link-restored, and its queue is dropped', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    const order: string[] = [];
    for (const type of ['link-lost', 'link-restored', 'cancelled', 'peer-left'] as const) host.events.on(type, () => order.push(type));
    const asked: RoomRequest[] = [];
    host.events.on('request', (r) => asked.push(r));
    viewer.request([7, 8]);
    await t.clock.run(100);
    expect(asked).toHaveLength(2);
    t.hub.cutOneSide(t.sigOf.get('Bo')!);
    await t.clock.run(50);
    expect(viewer.phase).toBe('reconnecting');
    expect(host.phase).toBe('connected'); // the host has not noticed anything
    expect(await t.clock.until(() => (hs['link-restored']?.length ?? 0) === 1, 30_000, 50)).toBe(true);
    expect(order).toEqual(['cancelled', 'link-lost', 'link-restored']);
    expect(hs['link-lost']).toEqual([{ reason: 'replaced by a newer link' }]);
    expect(hs.cancelled).toEqual([{ ids: [], all: true, link: asked[0].link }]);
    expect(hs['peer-connected']).toEqual([{ name: 'Bo', role: 'viewer', restored: true }]);
    expect(host.supply(asked[0], bytes(10))).toBe(false);
    // The new link works.
    serve(host, new Map([[7, bytes(MiB)]]));
    const vs = record(viewer);
    viewer.request([7]);
    expect(await t.clock.until(() => (vs.window?.length ?? 0) === 1, 10_000)).toBe(true);
  });
});

describe('Room: who stays when people arrive together', () => {
  it('the person already waiting is not pushed out by two newcomers who found each other first', async () => {
    const clock = new FakeClock();
    const hub = new FakeSignalingHub({ clock, bandwidthBytesPerSec: 20e6, latencyMs: 5, discoveryMs: 10 });
    const names = new Map<string, string>(); // signaling id -> name
    // How long each side takes to see the other (B and C see each other at once; A sees them later).
    const delay: Record<string, number> = { 'B>C': 0, 'C>B': 0, 'A>B': 100, 'B>A': 300, 'A>C': 700, 'C>A': 700 };
    const factory = (name: string): SignalingFactory => (cfg) => {
      const sig = hub.factory(cfg) as Signaling & { id: string };
      names.set(sig.id, name);
      const orig = sig.onPeerJoin.bind(sig);
      sig.onPeerJoin = (fn) => orig((peerId) => clock.setTimeout(() => fn(peerId), delay[`${name}>${names.get(peerId)}`] ?? 0));
      return sig;
    };
    const join = (n: string, role: Role) => joinRoom('r', PASS, n, { role, signaling: factory(n), clock, relayUrls: ['wss://relay.example'] });
    const a = join('A', 'host');
    const as = record(a);
    await clock.run(5000, 20); // A waits alone
    const b = join('B', 'viewer');
    const c = join('C', 'viewer');
    // The one who loses its place asks again soon and hears for sure that the room is full.
    await clock.run(12_000, 20);
    expect(a.phase).toBe('connected');
    expect(as['peer-left']).toBeUndefined();
    const inside = [b, c].filter((r) => r.phase === 'connected');
    const outside = [b, c].filter((r) => r.phase !== 'connected');
    expect(inside).toHaveLength(1);
    expect(outside.map((r) => r.phase)).toEqual(['room-full']);
    expect(a.stats().peer?.name).toBe(inside[0].displayName);
  });

  it('a newcomer arriving during a network blip does not get the seat; the pair relinks and the newcomer soon hears the room is full', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    await t.clock.run(3000, 50);
    const hs = record(host);
    t.hub.cutAll();
    const extra = t.join('Cy', 'viewer'); // finds the host while the link is down
    const es = record(extra);
    await t.clock.run(10_000, 50);
    expect(host.phase).toBe('connected');
    expect(host.stats().peer?.name).toBe('Bo');
    expect(viewer.phase).toBe('connected');
    // The seat was kept for Bo while the link was down, and Bo, waiting for Ann, ignored Cy's room-full.
    expect(hs['link-restored']).toEqual([{ name: 'Bo', role: 'viewer' }]);
    expect(hs['peer-left']).toBeUndefined();
    expect(extra.phase).toBe('room-full');
    expect(es['room-full']?.at(-1)).toMatchObject({ side: 'rejected-us' });
  });

  it('three joining at the same moment: two link, the third is told the room is full', async () => {
    for (let trial = 0; trial < 5; trial++) {
      const clock = new FakeClock();
      const hub = new FakeSignalingHub({ clock, bandwidthBytesPerSec: 20e6, latencyMs: 2 + trial * 7, discoveryMs: 5 + trial * 13 });
      const rooms = ['A', 'B', 'C'].map((n, i) => joinRoom('r', PASS, n, { role: i === 0 ? 'host' : 'viewer', signaling: hub.factory, clock, relayUrls: ['wss://relay.example'] }));
      await clock.run(20_000, 20);
      const phases = rooms.map((r) => r.phase).sort();
      expect(phases, `trial ${trial}`).toEqual(['connected', 'connected', 'room-full']);
      const [x, y] = rooms.filter((r) => r.phase === 'connected');
      expect(x.stats().peer?.name).toBe(y.displayName);
      for (const r of rooms) void r.leave();
      await clock.run(1000, 20);
    }
  });
});

describe('Room: a reload never loses the seat, even with a third person trying to get in', () => {
  const pageHide = (room: Room) => (room as unknown as { onPageHide: () => void }).onPageHide();
  for (const who of ['host', 'viewer'] as const) {
    for (const kind of ['crash', 'reload'] as const) {
      for (const delay of [300, 1500, 3000]) {
        it(`the ${who} comes back (${kind}, ${delay} ms after a third viewer was turned away)`, async () => {
          const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
          // The one who comes back does so in the same browser tab: same sessionStorage, same Web Locks.
          const browser = new FakeBrowser(t.clock);
          let tab: FakeTab = browser.openTab();
          const host = t.join('Ann', 'host', PASS, 'movie-night', undefined, who === 'host' ? tab.tabs : undefined);
          const viewer = t.join('Bo', 'viewer', PASS, 'movie-night', undefined, who === 'viewer' ? tab.tabs : undefined);
          await t.clock.until(() => host.linked && viewer.linked, 10_000);
          await t.clock.run(10_000, 100);
          const third = t.join('Cy', 'viewer');
          await t.clock.run(delay, 50);
          const [gone, stays, name] = who === 'host' ? [host, viewer, 'Ann'] : [viewer, host, 'Bo'];
          const ss = record(stays);
          if (kind === 'reload') {
            pageHide(gone); // a real reload: the page says bye as it goes
            await t.clock.run(20, 5);
          }
          t.vanish(name, gone);
          tab = browser.reload(tab);
          await t.clock.run(300, 50);
          const again = t.join(name, who, PASS, 'movie-night', undefined, tab.tabs);
          await t.clock.run(20_000, 50);
          expect(again.phase).toBe('connected');
          expect(stays.stats().peer?.name).toBe(name);
          expect(ss['link-restored']).toEqual([{ name, role: who }]);
          expect(ss['peer-left']).toBeUndefined();
          expect(third.phase).toBe('room-full');
        });
      }
    }
  }

  it("a page's bye keeps the seat for a while; if they do not come back, peer-left (bye)", async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    pageHide(viewer);
    await t.clock.run(20, 5);
    t.vanish('Bo', viewer);
    await t.clock.run(1000, 50);
    expect(host.phase).toBe('reconnecting');
    expect(hs['link-lost']).toEqual([{ reason: 'their page was closed or reloaded' }]);
    expect(hs['peer-left']).toBeUndefined();
    await t.clock.run(10_000, 100);
    expect(hs['peer-left']).toEqual([{ name: 'Bo', role: 'viewer', reason: 'bye' }]);
    expect(host.phase).toBe('waiting');
  });

  it('Leave frees the seat at once', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    void viewer.leave();
    await t.clock.run(1000, 10);
    expect(hs['peer-left']).toEqual([{ name: 'Bo', role: 'viewer', reason: 'bye' }]);
    const other = t.join('Cy', 'viewer');
    expect(await t.clock.until(() => other.linked && host.linked, 3000, 50)).toBe(true);
  });

  it('a viewer never gives its host seat to another viewer, even once the host is silent; a new host gets it', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    t.vanish('Ann', host);
    await t.clock.run(5000, 50); // the seat is silent past the alive timeout
    const other = t.join('Cy', 'viewer');
    await t.clock.run(15_000, 50);
    expect(other.phase).toBe('room-full');
    expect(viewer.stats().peer?.name).not.toBe('Cy');
    const newHost = t.join('Dee', 'host');
    expect(await t.clock.until(() => newHost.linked && viewer.linked, 10_000, 50)).toBe(true);
    expect(viewer.stats().peer?.name).toBe('Dee');
  });
});

describe('Room: tabs of one browser', () => {
  it('a second tab of the same room waits (elsewhere) and starts by itself when the first leaves', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const browser = new FakeBrowser(t.clock);
    const host = t.join('Ann', 'host');
    const first = t.join('Bo', 'viewer', PASS, 'movie-night', undefined, browser.openTab().tabs);
    await t.clock.until(() => host.linked && first.linked, 10_000);
    const second = t.join('Bo', 'viewer', PASS, 'movie-night', undefined, browser.openTab().tabs);
    const ss = record(second);
    await t.clock.run(3000, 50);
    expect(second.phase).toBe('elsewhere');
    expect(ss.elsewhere).toHaveLength(1);
    expect(t.hub.memberCount).toBe(2); // the second tab did not join signaling
    expect(second.clientId).not.toBe(first.clientId);
    void first.leave();
    expect(await t.clock.until(() => second.linked && host.linked, 10_000, 50)).toBe(true);
  });

  it('the same room name with another passphrase is another room: no "elsewhere"', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const browser = new FakeBrowser(t.clock);
    const ours = t.join('Bo', 'viewer', PASS, 'movie-night', undefined, browser.openTab().tabs);
    const theirs = t.join('Bo', 'viewer', 'some other passphrase', 'movie-night', undefined, browser.openTab().tabs);
    const ts = record(theirs);
    await t.clock.run(3000, 50);
    expect(ours.phase).not.toBe('elsewhere');
    expect(theirs.phase).not.toBe('elsewhere');
    expect(ts.elsewhere).toBeUndefined();
    expect(browser.locks.heldNames().join(' ')).not.toContain('movie');
  });

  it('"use this tab" takes the room over; the other tab stops', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const browser = new FakeBrowser(t.clock);
    const host = t.join('Ann', 'host');
    const first = t.join('Bo', 'viewer', PASS, 'movie-night', undefined, browser.openTab().tabs);
    await t.clock.until(() => host.linked && first.linked, 10_000);
    const fs = record(first);
    const second = t.join('Bo', 'viewer', PASS, 'movie-night', undefined, browser.openTab().tabs);
    await t.clock.until(() => second.phase === 'elsewhere', 5000, 50);
    void second.useThisTab();
    void second.useThisTab(); // a double click must not take the room from this very tab
    expect(await t.clock.until(() => second.linked && host.linked && host.stats().peer !== null, 10_000, 50)).toBe(true);
    expect(fs['taken-over']).toHaveLength(1);
    expect(first.phase).toBe('left');
  });

  it('a duplicated tab never shares the client id, so nothing flaps (QA S3)', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const browser = new FakeBrowser(t.clock);
    const host = t.join('Ann', 'host');
    const tab = browser.openTab();
    const v1 = t.join('Bo', 'viewer', PASS, 'movie-night', undefined, tab.tabs);
    await t.clock.until(() => host.linked && v1.linked, 10_000);
    const hs = record(host);
    // The duplicate copies sessionStorage (the same stored id) and opens another room, so no tab waits.
    const v2 = t.join('Bo', 'viewer', PASS, 'other-room', undefined, browser.duplicate(tab).tabs);
    const host2 = t.join('Cy', 'host', PASS, 'other-room');
    await t.clock.run(30_000, 50);
    expect(v2.clientId).not.toBe(v1.clientId);
    expect(hs['link-lost']).toBeUndefined();
    expect(hs['link-restored']).toBeUndefined();
    expect(v1.linked && v2.linked && host2.linked).toBe(true);
  });
});

describe('Room: coming back after a reload or a crash', () => {
  it('a reload in the same tab (same client id) is let back in at once, as the same person', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer', PASS, 'movie-night', '0123456789abcdef');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    t.vanish('Bo', viewer); // the reload: the old page is gone, no bye
    await t.clock.run(1500, 50);
    const again = t.join('Bo', 'viewer', PASS, 'movie-night', '0123456789abcdef');
    const rs = record(again);
    expect(await t.clock.until(() => again.linked && host.linked, 5000, 50)).toBe(true);
    expect(rs['room-full']).toBeUndefined();
    expect(rs.retrying).toBeUndefined();
    expect(hs['link-restored']).toEqual([{ name: 'Bo', role: 'viewer' }]);
    expect(hs['peer-left']).toBeUndefined();
  });

  it('someone new after a crash with no bye is turned away at first, tries once more and gets in', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    const hs = record(host);
    t.vanish('Bo', viewer);
    await t.clock.run(1500, 50);
    const other = t.join('Bo', 'viewer'); // a new tab: another client id
    const os = record(other);
    // The old link still looks alive to the host for a few seconds, so the first try is turned away.
    expect(await t.clock.until(() => other.linked && host.linked, 20_000, 50)).toBe(true);
    expect(os.retrying).toHaveLength(1);
    expect(os['room-full']).toBeUndefined();
    expect(hs['peer-left']).toEqual([{ name: 'Bo', role: 'viewer', reason: 'replaced' }]);
  });

  it('stays findable while waiting for a lost peer: after its turns, no rejoining when nobody is there', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    await t.clock.until(() => host.linked && viewer.linked, 10_000);
    t.vanish('Bo', viewer);
    // The host notices after 20 s of silence, says link-lost and rejoins signaling, then in its three turns.
    expect(await t.clock.until(() => host.phase === 'reconnecting', 30_000, 100)).toBe(true);
    const first = record(host);
    await t.clock.run(35_000, 100);
    expect(first.retrying).toHaveLength(4);
    const hs = record(host);
    let gaps = 0;
    for (let i = 0; i < 600; i++) {
      await t.clock.run(100, 50);
      if (t.hub.memberCount !== 1) gaps++;
    }
    expect(hs.retrying).toBeUndefined();
    expect(gaps).toBe(0);
    // Whenever someone comes, the host is there.
    const back = t.join('Bo', 'viewer');
    expect(await t.clock.until(() => back.linked && host.linked, 3000, 50)).toBe(true);
  });
});

describe('Room: a reload', () => {
  // A page that reloads: its bye, a moment for the page to load, then a new page with the same client id.
  async function reload(who: 'host' | 'viewer', loadMs: number, hangs: number) {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 40 });
    const ids = { host: 'aaaaaaaaaaaaaaaa', viewer: 'bbbbbbbbbbbbbbbb' };
    const open = (role: Role) => t.join(role, role, PASS, 'movie-night', ids[role]);
    const stays = open(who === 'host' ? 'viewer' : 'host');
    const goes = open(who);
    expect(await t.clock.until(() => stays.linked && goes.linked, 10_000)).toBe(true);
    const seen = record(stays);
    t.hub.hangNextConnects = 0;
    (goes as unknown as { main: { link: { sendBye(page?: boolean): void } } }).main.link.sendBye(true);
    await t.clock.run(100);
    void goes.leave();
    t.hub.hangNextConnects = hangs;
    await t.clock.run(loadMs);
    const at = t.clock.now();
    const back = open(who);
    expect(await t.clock.until(() => stays.linked && back.linked, 60_000, 50)).toBe(true);
    return { ms: t.clock.now() - at, retries: seen.retrying?.length ?? 0 };
  }

  it('the one who stays does not rejoin while the other’s page loads and links', async () => {
    for (const loadMs of [300, 1000, 2000, 4000, 7000]) for (const who of ['host', 'viewer'] as const) {
      expect([who, loadMs, (await reload(who, loadMs, 0)).retries]).toEqual([who, loadMs, 0]);
    }
  });

  it('a handshake that hangs is given up after seconds, not when trystero does (23 s)', async () => {
    for (const loadMs of [300, 2000]) for (const who of ['host', 'viewer'] as const) {
      const { ms } = await reload(who, loadMs, 1);
      expect(ms, `${who} ${loadMs}`).toBeLessThan(10_000);
    }
  });
});

describe('Room: both pages reload', () => {
  it('they rejoin at least 2 s apart, so neither cuts the other’s handshake in every turn', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 40 });
    const browsers = [new FakeBrowser(t.clock), new FakeBrowser(t.clock)];
    const tabs = browsers.map((b) => b.openTab());
    const open = (i: number, tab: FakeTab) => t.join(i ? 'Bo' : 'Ann', i ? 'viewer' : 'host', PASS, 'movie-night', undefined, tab.tabs);
    const old = tabs.map((tab, i) => open(i, tab));
    expect(await t.clock.until(() => old.every((r) => r.linked), 10_000)).toBe(true);
    t.hub.hangNextConnects = 1e9; // no handshake gets anywhere: only the turns are looked at
    const at: { who: number; ms: number }[] = [];
    const from = t.clock.now();
    tabs.forEach((tab, i) => {
      const storage = new FakeStorage(tab.storage.map); // as the old page leaves it: the seat is kept
      t.vanish('', old[i]!);
      tab.close();
      open(i, browsers[i]!.openTab(storage)).events.on('retrying', ({ reason }) => reason === 'not linked yet' && at.push({ who: i, ms: t.clock.now() - from }));
    });
    await t.clock.run(30_000, 50);
    expect(at.filter((x) => x.who === 0).length).toBeGreaterThan(1);
    expect(at.filter((x) => x.who === 1).length).toBeGreaterThan(1);
    for (let i = 1; i < at.length; i++) expect(at[i]!.ms - at[i - 1]!.ms, JSON.stringify(at)).toBeGreaterThan(2000);
  });
});

describe('Room: a slow handshake', () => {
  // The host's viewer is gone with a bye, so its first turn is due 9 s later. `age` says how long ago a handshake got further.
  async function firstTurn(age: (sinceBye: number) => number | null) {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    expect(await t.clock.until(() => host.linked && viewer.linked, 10_000)).toBe(true);
    (viewer as unknown as { main: { link: { sendBye(page?: boolean): void } } }).main.link.sendBye(true);
    await t.clock.run(100);
    void viewer.leave();
    const from = t.clock.now();
    t.sigOf.get('Ann')!.handshakeAgeMs = () => age(t.clock.now() - from);
    let at: number | null = null;
    host.events.on('retrying', () => (at ??= t.clock.now() - from));
    await t.clock.run(25_000, 50);
    return at!;
  }

  it('is not cut off by a turn, and one that stops is given up soon', async () => {
    const free = await firstTurn(() => null);
    expect(free).toBeLessThan(9500);
    // Its last step came 8.5 s after the bye.
    const slow = await firstTurn((ms) => (ms < 8500 ? 0 : ms - 8500));
    expect(slow).toBeGreaterThan(11_000);
    expect(slow).toBeLessThan(12_500);
  });

  it('that never ends is given up too', async () => {
    const ms = await firstTurn(() => 0);
    expect(ms).toBeGreaterThan(15_000);
    expect(ms).toBeLessThan(18_500);
  });
});

describe('Room: someone who is there but cannot be reached', () => {
  async function alone() {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const heard: (() => void)[] = [];
    const ann = t.join('Ann', 'host');
    const near: Near[] = [];
    ann.events.on('near', (n) => near.push(n));
    // Each attempt has a signaling of its own; this stands in for trystero's word on any of them.
    const room = ann as unknown as { onHeard(): void; onSignalingError(e: { code: string; message: string }): void };
    heard.push(() => room.onHeard());
    await t.clock.run(1000);
    return { t, ann, near, hear: heard[0]!, fail: () => room.onSignalingError({ code: 'peer-connect-failed', message: '' }) };
  }

  it('is there at once, and blocked once a handshake led nowhere and the next one came', async () => {
    const { t, ann, near, hear, fail } = await alone();
    expect(ann.near).toBe('no');
    hear();
    hear();
    expect(near).toEqual(['there']);
    await t.clock.run(25_000, 50);
    fail();
    expect(ann.near).toBe('there'); // they may have left while it was tried
    await t.clock.run(10_000, 50);
    hear();
    expect(near).toEqual(['there', 'blocked']);
    await t.clock.run(70_000, 50);
    expect(ann.near).toBe('blocked');
    await t.clock.run(15_000, 50);
    expect(ann.near).toBe('no'); // not heard for long: gone
    hear();
    expect(ann.near).toBe('there');
  });

  it('is blocked too when only the end of the first handshake was seen, but not because of one long ago', async () => {
    const { t, ann, hear, fail } = await alone();
    fail();
    await t.clock.run(8000, 50);
    hear();
    expect(ann.near).toBe('blocked');
    const later = await alone();
    later.fail();
    await later.t.clock.run(90_000, 50);
    later.hear();
    expect(later.ann.near).toBe('there');
  });

  it('does not start again itself when it hears them start again', async () => {
    const { t, ann, hear, fail } = await alone();
    const tries: number[] = [];
    const from = t.clock.now();
    ann.events.on('retrying', () => tries.push(t.clock.now() - from));
    const attempts = () => ann.stats().attempt;
    const first = attempts();
    hear();
    fail();
    await t.clock.until(() => tries.length === 1, 10_000);
    hear();
    await t.clock.run(15_000, 50);
    expect(attempts()).toBe(first); // held
    await t.clock.run(10_000, 50);
    expect(attempts()).toBe(first + 1); // nothing came of theirs either
  });

  it('tries again at once when asked, and says they are there meanwhile', async () => {
    const { t, ann, hear, fail } = await alone();
    hear();
    fail();
    hear();
    const first = ann.stats().attempt;
    expect(ann.tryAgain()).toBe(true);
    expect([ann.near, ann.phase]).toEqual(['there', 'waiting']);
    await t.clock.run(500);
    expect(ann.stats().attempt).toBe(first + 1);
    const bo = t.join('Bo', 'viewer');
    expect(await t.clock.until(() => ann.linked && bo.linked, 10_000)).toBe(true);
    expect(ann.tryAgain()).toBe(false);
  });

  it('is no longer said once they are linked, and not of what comes while they are', async () => {
    const { t, ann, near, hear, fail } = await alone();
    hear();
    fail();
    hear();
    const bo = t.join('Bo', 'viewer');
    expect(await t.clock.until(() => ann.linked && bo.linked, 10_000)).toBe(true);
    expect(near).toEqual(['there', 'blocked', 'no']);
    hear();
    expect(ann.near).toBe('no');
    void bo.leave();
    expect(await t.clock.until(() => !ann.linked, 10_000)).toBe(true);
    await t.clock.run(60_000, 50);
    hear(); // a relay still has what Bo said
    expect(ann.near).toBe('no');
    await t.clock.run(6000, 50);
    hear();
    expect(ann.near).toBe('there');
  });
});

describe('Room: a short network drop (T14)', () => {
  // Both sides lose the network for 10 s: the link and every relay connection drop. While it is gone,
  // trystero's relay sockets fail over and over and their retry delay grows (to a minute).
  async function dropFor10s(backoff: number, hangs = 0) {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5, relayBackoffMs: backoff });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    expect(await t.clock.until(() => host.linked && viewer.linked, 10_000)).toBe(true);
    const hs = record(host);
    t.hub.cutRelays();
    await t.clock.run(10_000, 50);
    expect([host.phase, viewer.phase]).toEqual(['reconnecting', 'reconnecting']);
    t.hub.hangNextConnects = hangs;
    t.hub.restoreRelays();
    const back = t.clock.now();
    expect(await t.clock.until(() => host.linked && viewer.linked, 60_000, 50)).toBe(true);
    expect(hs['link-restored']).toEqual([{ name: 'Bo', role: 'viewer' }]);
    expect(hs['peer-left']).toBeUndefined();
    return t.clock.now() - back;
  }

  for (const backoff of [15_000, 40_000]) {
    it(`linked again within 2 s of the network coming back (relay retry backed off to ${backoff / 1000} s)`, async () => {
      expect(await dropFor10s(backoff)).toBeLessThan(2000);
    });
  }

  it('a first handshake that hangs after the network is back: rejoined and linked within 8 s, not 23 s', async () => {
    expect(await dropFor10s(15_000, 1)).toBeLessThan(8000);
  });

  it('a relay that is down while the link is fine is left alone (no waking, no rejoining)', async () => {
    const t = setup({ bandwidthBytesPerSec: 20e6, latencyMs: 5 });
    const host = t.join('Ann', 'host');
    const viewer = t.join('Bo', 'viewer');
    expect(await t.clock.until(() => host.linked && viewer.linked, 10_000)).toBe(true);
    const hs = record(host);
    (t.sigOf.get('Ann') as unknown as { relayOpen: boolean }).relayOpen = false;
    await t.clock.run(30_000, 100);
    expect(t.hub.wakes).toBe(0);
    expect(hs.retrying).toBeUndefined();
    expect(host.linked && viewer.linked).toBe(true);
  });
});
