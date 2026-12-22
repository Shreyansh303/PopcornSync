// The viewer's disk when it fills up (D17): what the movie needs free to keep playing, and how much
// there is, both in bytes. Nothing is retried until someone presses "Try again".
import { ROOT_DIR, type ViewerCache } from '../../viewer/cache.ts';
import { type DirLike, listTree } from '../../viewer/opfs.ts';

/** Seconds of movie that must fit: the cache's lead and a little behind. */
export const KEEP_SEC = 90;
const MIN_NEED = 50e6;

export interface DiskShort {
  need: number;
  /** How much could be stored just now. `need` or more: space is not the trouble any more. */
  free: number;
}

export interface ViewerDisk {
  /** Calls fn each time the disk turns out full (at once when it already is). Returns the undo. */
  onFull(fn: (short: DiskShort) => void): () => void;
  /** "Try again": null when there is room again (the cache is back on the disk), else the numbers now. */
  retry(): Promise<DiskShort | null>;
}

/** `bitrate` in bits per second. */
export function needBytes(bitrate: number, capBytes: number): number {
  const want = Math.max(MIN_NEED, Math.ceil(((bitrate / 8) * KEEP_SEC) / 10e6) * 10e6);
  return Math.min(want, capBytes);
}

export function cacheDisk(cache: ViewerCache, need: () => number): ViewerDisk {
  const measure = async (): Promise<DiskShort> => {
    const bytes = need();
    return { need: bytes, free: await cache.probe(bytes) };
  };
  return {
    onFull(fn) {
      let off = false;
      const tell = () => void measure().then((short) => {
        if (!off && cache.full) fn(short);
      });
      const unsubscribe = cache.events.on('full', tell);
      if (cache.full) tell();
      return () => {
        off = true;
        unsubscribe();
      };
    },
    async retry() {
      const short = await measure();
      if (short.free < short.need) return short;
      cache.resume();
      return null;
    },
  };
}

/**
 * Whether nothing of any movie is left in this browser's storage. False when something is, or when it
 * cannot be told: then no screen says it was deleted.
 */
export async function nothingStored(root: DirLike | null): Promise<boolean> {
  if (!root) return true; // no storage: nothing was ever put there
  try {
    const top = await root.getDirectoryHandle(ROOT_DIR);
    return (await listTree(top)).every((path) => path.endsWith('/'));
  } catch (e) {
    return (e as { name?: string } | null)?.name === 'NotFoundError';
  }
}
