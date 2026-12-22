// The viewer's cache on a disk that is full at each step of a write, and "Try again".
import { describe, expect, it } from 'vitest';
import { FakeLocks } from '../../net/fakeTabs.ts';
import { memoryOpfs, type MemoryFs } from '../../test/memoryOpfs.ts';
import { ViewerCache } from '../../viewer/cache.ts';
import { listTree, type DirLike } from '../../viewer/opfs.ts';
import { cacheDisk, needBytes, nothingStored, type DiskShort } from './disk.ts';
import { storageBody } from './StorageCard.tsx';

const ID = 'ab'.repeat(16);
const bytes = (n: number) => new Uint8Array(n) as Uint8Array<ArrayBuffer>;
const settle = () => new Promise((r) => setTimeout(r, 20));
const files = async (root: DirLike) => (await listTree(root)).filter((p) => !p.endsWith('/'));

async function open(quota = Infinity) {
  const { root, fs } = memoryOpfs();
  fs.quota = quota;
  const cache = await ViewerCache.open({ root, locks: new FakeLocks().manager({}) });
  cache.setStream(ID, Array.from({ length: 30 }, (_, i) => ({ startSec: i * 4, durationSec: 4 })) as never);
  let full = 0;
  cache.events.on('full', () => full++);
  return { root, fs, cache, told: () => full };
}

const STEPS: NonNullable<MemoryFs['failAt']>[] = ['dir', 'file', 'writable', 'write', 'close'];

describe('a full disk', () => {
  it.each(STEPS)('at "%s": said once, nothing half written, the window still there, nothing written again', async (step) => {
    const t = await open();
    t.fs.failAt = step;
    expect(await t.cache.put(ID, 0, bytes(5000))).toBe(true); // in memory: the player loses nothing
    expect([t.cache.full, t.told(), t.cache.stats().storage]).toEqual([true, 1, 'memory']);
    expect(await files(t.root)).toEqual([]);
    expect((await t.cache.get(ID, 0))!.length).toBe(5000);
    t.fs.failAt = null; // space again, but nobody has pressed "Try again"
    await t.cache.put(ID, 1, bytes(5000));
    expect([await files(t.root), t.told()]).toEqual([[], 1]);
    t.cache.resume();
    await t.cache.put(ID, 2, bytes(5000));
    expect([t.cache.full, t.cache.stats().storage, (await files(t.root)).length]).toEqual([false, 'opfs', 1]);
  });

  it.each(STEPS)('that stays full at "%s" is found full again after each "Try again", and leaves nothing', async (step) => {
    const t = await open();
    t.fs.failAt = step;
    for (let i = 0; i < 4; i++) {
      t.cache.resume();
      await t.cache.put(ID, i, bytes(5000));
    }
    expect([t.told(), await files(t.root)]).toEqual([4, []]);
    await t.cache.close();
    expect(await nothingStored(t.root)).toBe(true);
  });

  it('gives up what was watched first, and says nothing when that is enough', async () => {
    const t = await open(12_000);
    await t.cache.put(ID, 0, bytes(5000));
    await t.cache.put(ID, 8, bytes(5000));
    t.cache.setPlayhead(32); // window 0 is well behind
    expect(await t.cache.put(ID, 9, bytes(5000))).toBe(true);
    expect([t.cache.full, t.cache.has(ID, 0), t.cache.stats().storage]).toEqual([false, false, 'opfs']);
  });

  it.each([[0, 0], [3_500_000, 3_500_000], [2_000_000, 2_000_000], [50_000_000, 10_000_000]])('probe with %i bytes allowed finds %i of 10 MB, and leaves nothing', async (quota, found) => {
    const t = await open(quota);
    const got = await t.cache.probe(10_000_000);
    if (found === 3_500_000) expect([got >= 3_000_000, got <= 3_500_000]).toEqual([true, true]);
    else expect(got).toBe(found);
    expect(await files(t.root)).toEqual([]);
  });

  it('probe on a disk that only says full when the file is committed finds nothing, and ends', async () => {
    const t = await open();
    t.fs.failAt = 'close';
    expect(await t.cache.probe(10_000_000)).toBe(0);
    expect(await files(t.root)).toEqual([]);
  });

  it('"Try again" gives the numbers while short, and goes back to the disk when not', async () => {
    const t = await open(0);
    const disk = cacheDisk(t.cache, () => 4_000_000);
    const seen: DiskShort[] = [];
    disk.onFull((s) => seen.push(s));
    await t.cache.put(ID, 0, bytes(5000));
    await settle();
    expect(seen).toEqual([{ need: 4_000_000, free: 0 }]);
    t.fs.quota = 1_000_000;
    expect(await disk.retry()).toEqual({ need: 4_000_000, free: 1_000_000 });
    expect(t.cache.full).toBe(true);
    t.fs.quota = Infinity;
    expect(await disk.retry()).toBeNull();
    expect([t.cache.full, await files(t.root)]).toEqual([false, []]);
  });

  it('nothing is called stored or gone wrongly', async () => {
    const t = await open();
    expect(await nothingStored(t.root)).toBe(true);
    await t.cache.put(ID, 0, bytes(5000));
    expect(await nothingStored(t.root)).toBe(false);
    await t.cache.purge();
    expect(await nothingStored(t.root)).toBe(true);
    expect(await nothingStored(null)).toBe(true);
    const broken = { getDirectoryHandle: async () => { throw new DOMException('no', 'SecurityError'); } } as unknown as DirLike;
    expect(await nothingStored(broken)).toBe(false);
  });

  it('asks for the lead the movie needs, within what the cache may hold', () => {
    expect(needBytes(20e6, 1e9)).toBe(230e6);
    expect(needBytes(1e6, 1e9)).toBe(50e6);
    expect(needBytes(1e9, 1e9)).toBe(1e9);
  });

  it('the card says the numbers, and none that would contradict it', () => {
    expect(storageBody({ need: 2.1e9, free: 140e6 }, false)).toBe(
      'The movie needs about 2.1 GB free here to keep playing smoothly, and there’s 140 MB. Empty the Recycle Bin or delete a few large files, then try again. Paused for both of you.',
    );
    expect(storageBody({ need: 230e6, free: 0 }, true)).toContain('there’s 0 MB. Empty the Bin ');
    expect(storageBody({ need: 230e6, free: 230e6 }, false)).not.toMatch(/[0-9]/);
  });
});
