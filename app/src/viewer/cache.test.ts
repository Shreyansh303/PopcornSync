import { describe, expect, it } from 'vitest';
import { FakeBroadcastBus, FakeLocks } from '../net/fakeTabs.ts';
import { encodeWireWindow } from '../stream/wire.ts';
import { memoryOpfs } from '../test/memoryOpfs.ts';
import { ROOT_DIR, ViewerCache, type ViewerCacheOptions } from './cache.ts';
import { goodbye, sessionOf } from './goodbye.ts';
import { type DirLike, listTree } from './opfs.ts';

const ID = '00112233445566778899aabbccddeeff';
const OTHER = 'ffeeddccbbaa99887766554433221100';
/** 20 windows of 4 s. */
const TABLE = Array.from({ length: 20 }, (_, i) => ({ startSec: i * 4, durationSec: 4, sourceBytes: 1 }));
const SIZE = 1000;

/** A valid wire window of exactly `size` bytes. */
function wire(index: number, size = SIZE): Uint8Array<ArrayBuffer> {
  const video = new Uint8Array(size - 48).fill(index & 0xff);
  return encodeWireWindow(index, ID, { start: index * 4, end: index * 4 + 4, videoSegment: video, audioChunks: [] });
}

async function open(extra: ViewerCacheOptions = {}) {
  const { root, fs } = memoryOpfs();
  const locks = new FakeLocks();
  const c = await ViewerCache.open({ root, locks: locks.manager({}), ...extra });
  c.setStream(ID, TABLE);
  return { c, root, fs, locks };
}

describe('ViewerCache', () => {
  it('stores windows in OPFS and reads them back, with an exact byte count', async () => {
    const { c, root } = await open();
    expect(await c.put(ID, 3, wire(3))).toBe(true);
    expect(await c.put(ID, 4, wire(4, 1500))).toBe(true);
    expect(await c.put(ID, 4, wire(4, 1500))).toBe(true); // already there
    expect(c.stats()).toMatchObject({ storage: 'opfs', bytes: 2500, windows: 2, writes: 2 });
    expect(await c.get(ID, 4)).toEqual(wire(4, 1500));
    expect(await c.get(ID, 5)).toBeNull();
    expect(c.indexes()).toEqual([3, 4]);
    expect((await listTree(root)).filter((p) => p.endsWith('.w'))).toEqual([`${ROOT_DIR}/s-${c.sessionId}/${ID}-3.w`, `${ROOT_DIR}/s-${c.sessionId}/${ID}-4.w`]);
  });

  it('holds the cap: evicts behind the playhead first, then the rewind margin; spares the playing and pinned windows', async () => {
    const cap = 5 * SIZE;
    const { c } = await open({ capBytes: cap });
    c.setPlayhead(30); // window 7 plays; windows ending by 20 s are well behind; 5 and 6 are the rewind margin
    for (const i of [3, 4, 5, 6, 7]) await c.put(ID, i, wire(i));
    await c.put(ID, 8, wire(8)); // evicts 3 (farthest behind)
    await c.put(ID, 9, wire(9)); // evicts 4
    expect(c.indexes()).toEqual([5, 6, 7, 8, 9]);
    await c.put(ID, 10, wire(10)); // then the margin, farthest first: 5
    await c.put(ID, 11, wire(11)); // 6
    expect(c.indexes()).toEqual([7, 8, 9, 10, 11]);
    // A window farther ahead never pushes out nearer ones or the playing window.
    expect(await c.put(ID, 12, wire(12))).toBe(false);
    expect(c.indexes()).toEqual([7, 8, 9, 10, 11]);
    // The playhead moves on to window 9; 7 and 8 are now in the margin, and 8 is being appended.
    c.setPlayhead(37);
    c.pin(ID, 8);
    expect(await c.put(ID, 12, wire(12))).toBe(true); // evicts 7
    expect(await c.put(ID, 13, wire(13))).toBe(false); // 8 is pinned, 9 plays, 10 to 12 are nearer
    c.unpin(ID, 8);
    expect(await c.put(ID, 13, wire(13))).toBe(true); // evicts 8
    expect(c.indexes()).toEqual([9, 10, 11, 12, 13]);
    expect(c.stats()).toMatchObject({ evictions: 6, bytes: cap, skipped: 2 });
  });

  it('evicts another stream first', async () => {
    const { c } = await open({ capBytes: 3 * SIZE });
    c.setPlayhead(0);
    const old = encodeWireWindow(1, OTHER, { start: 4, end: 8, videoSegment: new Uint8Array(SIZE - 48), audioChunks: [] });
    await c.put(OTHER, 1, old);
    await c.put(ID, 0, wire(0));
    await c.put(ID, 1, wire(1));
    await c.put(ID, 2, wire(2));
    expect(c.has(OTHER, 1)).toBe(false);
    expect(c.indexes()).toEqual([0, 1, 2]);
  });

  it('counts the bytes again exactly when a session directory is reopened', async () => {
    const { c, root } = await open();
    for (const i of [1, 2, 3]) await c.put(ID, i, wire(i, 700 + i));
    const again = await ViewerCache.open({ root, locks: null, broadcast: null, sessionId: c.sessionId });
    expect(again.stats()).toMatchObject({ bytes: 701 + 702 + 703, windows: 3 });
    again.setStream(ID, TABLE);
    expect(await again.get(ID, 2)).toEqual(wire(2, 702));
  });

  it('a write cut short never reads back as a window, now or after a reopen', async () => {
    for (const mode of ['interruptNextWrite', 'tearNextWrite'] as const) {
      const { c, root, fs } = await open();
      await c.put(ID, 1, wire(1));
      fs[mode] = true;
      void c.put(ID, 2, wire(2)); // the page dies during this write
      await new Promise((r) => setTimeout(r, 5));
      expect(c.has(ID, 2)).toBe(false);
      expect(await c.get(ID, 2)).toBeNull();
      // The next page reopens the directory: the cut file is found invalid and deleted.
      const next = await ViewerCache.open({ root, locks: null, broadcast: null, sessionId: c.sessionId });
      expect(next.stats()).toMatchObject({ windows: 1, bytes: SIZE });
      expect(next.stats().cleanup.invalidFiles).toBe(1);
      expect((await listTree(root)).some((p) => p.endsWith(`${ID}-2.w`))).toBe(false);
    }
  });

  it('falls back to memory on a quota error, with a signal, and keeps working', async () => {
    const { c, fs } = await open();
    const seen: string[] = [];
    c.events.on('degraded', (d) => seen.push(d.reason));
    fs.quota = 1500;
    expect(await c.put(ID, 1, wire(1))).toBe(true);
    expect(await c.put(ID, 2, wire(2))).toBe(true); // over the quota: stored in memory instead
    expect(seen).toHaveLength(1);
    expect(seen[0]).toMatch(/disk full/);
    expect(c.stats()).toMatchObject({ storage: 'memory', windows: 2, bytes: 2 * SIZE });
    expect(c.stats().degraded).toMatch(/disk full/);
    expect(await c.get(ID, 2)).toEqual(wire(2));
    expect(await c.get(ID, 1)).toEqual(wire(1)); // the window on disk still reads
  });

  it('works in memory when there is no OPFS', async () => {
    const c = await ViewerCache.open({ root: null, locks: null, broadcast: null });
    c.setStream(ID, TABLE);
    await c.put(ID, 0, wire(0));
    expect(c.stats()).toMatchObject({ storage: 'memory', windows: 1, degraded: null });
    expect(await c.get(ID, 0)).toEqual(wire(0));
  });

  it('purge (leave, the end of the movie) leaves nothing on disk; close also lets the session go', async () => {
    const { c, root, locks } = await open();
    for (const i of [0, 1, 2]) await c.put(ID, i, wire(i));
    await c.purge();
    expect(await listTree(root)).toEqual([]);
    expect(c.stats()).toMatchObject({ windows: 0, bytes: 0 });
    // Still usable after a purge (a rewind after the end).
    await c.put(ID, 5, wire(5));
    expect(c.has(ID, 5)).toBe(true);
    expect(locks.heldNames()).toContain(`popcornsync.viewer-cache.${c.sessionId}`);
    await c.close();
    expect(await listTree(root)).toEqual([]);
    expect(locks.heldNames()).toEqual([]);
  });

  it('cleans up what a crashed tab left, and never touches a live tab', async () => {
    const { root } = memoryOpfs();
    const locks = new FakeLocks();
    const tabA = {};
    const tabB = {};
    const a = await ViewerCache.open({ root, locks: locks.manager(tabA) });
    a.setStream(ID, TABLE);
    await a.put(ID, 1, wire(1));
    // Tab B opens while A is alive: A's files stay.
    const b = await ViewerCache.open({ root, locks: locks.manager(tabB) });
    b.setStream(ID, TABLE);
    await b.put(ID, 2, wire(2));
    expect(b.stats().cleanup).toMatchObject({ removed: 0, live: 1 });
    expect(await a.get(ID, 1)).toEqual(wire(1));
    // A crashes (its lock goes with the page, nothing purged). The next page cleans it up, leaving B alone.
    locks.closeOwner(tabA);
    const c = await ViewerCache.open({ root, locks: locks.manager({}) });
    expect(c.stats().cleanup).toMatchObject({ removed: 1, live: 1 });
    const paths = await listTree(root);
    expect(paths.some((p) => p.includes(`s-${a.sessionId}`))).toBe(false);
    expect(paths.some((p) => p.includes(`s-${b.sessionId}/`))).toBe(true);
    expect(await b.get(ID, 2)).toEqual(wire(2));
  });

  it('without Web Locks, asks the other tabs over a BroadcastChannel', async () => {
    const { root } = memoryOpfs();
    const bus = new FakeBroadcastBus();
    const live = await ViewerCache.open({ root, locks: null, broadcast: bus.endpoint(), probeMs: 20 });
    live.setStream(ID, TABLE);
    await live.put(ID, 1, wire(1));
    const deadEnd = bus.endpoint();
    const dead = await ViewerCache.open({ root, locks: null, broadcast: deadEnd, probeMs: 20 });
    dead.setStream(ID, TABLE);
    await dead.put(ID, 2, wire(2));
    deadEnd.close(); // that tab crashed
    const next = await ViewerCache.open({ root, locks: null, broadcast: bus.endpoint(), probeMs: 20 });
    expect(next.stats().cleanup).toMatchObject({ removed: 1, live: 1 });
    expect(await live.get(ID, 1)).toEqual(wire(1));
  });

  it("the sweep at app load removes a closed tab's cache without opening one, and leaves a live tab alone", async () => {
    const { root } = memoryOpfs();
    const locks = new FakeLocks();
    const closedTab = {};
    const liveTab = {};
    const gone = await ViewerCache.open({ root, locks: locks.manager(closedTab) });
    gone.setStream(ID, TABLE);
    await gone.put(ID, 1, wire(1));
    const live = await ViewerCache.open({ root, locks: locks.manager(liveTab) });
    live.setStream(ID, TABLE);
    await live.put(ID, 2, wire(2));
    locks.closeOwner(closedTab); // the tab was closed: no purge ran
    // A later page load (host, or a viewer that never starts watching) only sweeps.
    expect(await ViewerCache.sweep({ root, locks: locks.manager({}) })).toEqual({ removed: 1, live: 1, unknown: 0 });
    const paths = await listTree(root);
    expect(paths.some((p) => p.includes(`s-${gone.sessionId}`))).toBe(false);
    expect(await live.get(ID, 2)).toEqual(wire(2));
    expect(locks.heldNames()).not.toContain(`popcornsync.viewer-cache.${gone.sessionId}`);
    // When the live tab goes too, the next sweep leaves nothing at all.
    locks.closeOwner(liveTab);
    expect(await ViewerCache.sweep({ root, locks: locks.manager({}) })).toMatchObject({ removed: 1, live: 0 });
    expect(await listTree(root)).toEqual([]);
  });

  it('the sweep works over the BroadcastChannel too, and does nothing when there is no OPFS', async () => {
    const { root } = memoryOpfs();
    const bus = new FakeBroadcastBus();
    const live = await ViewerCache.open({ root, locks: null, broadcast: bus.endpoint(), probeMs: 20 });
    live.setStream(ID, TABLE);
    await live.put(ID, 1, wire(1));
    expect(await ViewerCache.sweep({ root, locks: null, broadcast: bus.endpoint(), probeMs: 20 })).toEqual({ removed: 0, live: 1, unknown: 0 });
    expect(await live.get(ID, 1)).toEqual(wire(1));
    expect(await ViewerCache.sweep({ root: null })).toEqual({ removed: 0, live: 0, unknown: 0 });
  });

  it('purgeNow (pagehide) deletes the session directory at once, even while a write hangs', async () => {
    const { c, root, fs } = await open();
    await c.put(ID, 1, wire(1));
    await c.put(ID, 2, wire(2));
    fs.interruptNextWrite = true;
    void c.put(ID, 3, wire(3)); // never finishes
    await new Promise((r) => setTimeout(r, 5));
    c.purgeNow();
    expect(c.stats()).toMatchObject({ windows: 0, bytes: 0 });
    await new Promise((r) => setTimeout(r, 5));
    expect((await listTree(root)).some((p) => p.includes(`s-${c.sessionId}`))).toBe(false);
  });

  describe('after a tab closed in the middle (cleaner.ts)', () => {
    /** Two tabs with a movie each, and the cleaner's own view of the locks. */
    async function tabs() {
      const { root } = memoryOpfs();
      const locks = new FakeLocks();
      const [closing, other] = [{}, {}];
      const a = await ViewerCache.open({ root, locks: locks.manager(closing) });
      const b = await ViewerCache.open({ root, locks: locks.manager(other) });
      for (const c of [a, b]) {
        c.setStream(ID, TABLE);
        await c.put(ID, 1, wire(1));
      }
      const left = async (c: ViewerCache) => (await listTree(root)).some((p) => p.includes(`s-${c.sessionId}`));
      return { root, locks, closing, a, b, left, cleaner: locks.manager({}) };
    }

    it('waits until the tab is gone, then deletes its windows and nobody else’s', async () => {
      const { root, locks, closing, a, b, left, cleaner } = await tabs();
      const done = ViewerCache.sweepAfter(a.sessionId, { root, locks: cleaner });
      await new Promise((r) => setTimeout(r, 20));
      expect(await left(a)).toBe(true);
      locks.closeOwner(closing);
      expect(await done).toBe(true);
      expect(await left(a)).toBe(false);
      expect(await b.get(ID, 1)).toEqual(wire(1));
    });

    it('leaves a tab alone that stays after all', async () => {
      const { root, a, cleaner } = await tabs();
      expect(await ViewerCache.sweepAfter(a.sessionId, { root, locks: cleaner, waitMs: 5, retryMs: 1 })).toBe(false);
      expect(await a.get(ID, 1)).toEqual(wire(1));
    });

    it('tries again while a file is still locked, and keeps the top directory', async () => {
      const { root, locks, closing, a, b, left, cleaner } = await tabs();
      locks.closeOwner(closing);
      let busy = 2;
      const held: DirLike = {
        ...root, kind: 'directory', name: '',
        getDirectoryHandle: async (name, o) => {
          const top = await root.getDirectoryHandle(name, o);
          return {
            kind: 'directory', name: top.name, entries: () => top.entries(), getFileHandle: (n, x) => top.getFileHandle(n, x), getDirectoryHandle: (n, x) => top.getDirectoryHandle(n, x),
            removeEntry: async (n, x) => {
              if (busy-- > 0) throw new DOMException('locked', 'NoModificationAllowedError');
              return top.removeEntry(n, x);
            },
          };
        },
      };
      await b.close();
      expect(await ViewerCache.sweepAfter(a.sessionId, { root: held, locks: cleaner, retryMs: 1 })).toBe(true);
      expect(busy).toBeLessThan(0);
      expect(await left(a)).toBe(false);
    });

    it('answers only to a goodbye', () => {
      expect(sessionOf(goodbye('0123456789abcdef'))).toBe('0123456789abcdef');
      for (const m of [null, 'x', {}, { t: 'popcornsync.left' }, goodbye('../../all'), { t: 'other', session: '0123456789abcdef' }]) expect(sessionOf(m)).toBeNull();
    });
  });
});
