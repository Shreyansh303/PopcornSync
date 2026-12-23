// The slice of the Origin Private File System (OPFS) the viewer cache uses, so tests can pass an
// in-memory stand-in (src/test/memoryOpfs.ts) and the browser passes navigator.storage.getDirectory().
//
// The movie goes into a storage bucket of its own where the browser has them (Chrome 122 on), because a
// bucket can expire: a few minutes into any browsing, Chrome deletes the expired ones by itself, whether this
// site is opened or not. So what a crash leaves is gone the next time Chrome runs a while, KEEP_MS later at
// the earliest. A page with a movie puts the end off every RENEW_MS. Without buckets: the usual OPFS, and
// only the next visit cleans up after a crash.

export interface WritableLike {
  write(data: Uint8Array<ArrayBuffer>): Promise<void>;
  /** Commits: until close() resolves, the file keeps its old contents (OPFS writes go to a swap file). */
  close(): Promise<void>;
  abort(): Promise<void>;
}

export interface BlobLike {
  readonly size: number;
  slice(start: number, end: number): { arrayBuffer(): Promise<ArrayBuffer> };
  arrayBuffer(): Promise<ArrayBuffer>;
}

export interface FileLike {
  readonly kind: 'file';
  readonly name: string;
  getFile(): Promise<BlobLike>;
  createWritable(): Promise<WritableLike>;
}

export interface DirLike {
  readonly kind: 'directory';
  readonly name: string;
  getDirectoryHandle(name: string, opts?: { create?: boolean }): Promise<DirLike>;
  getFileHandle(name: string, opts?: { create?: boolean }): Promise<FileLike>;
  removeEntry(name: string, opts?: { recursive?: boolean }): Promise<void>;
  entries(): AsyncIterable<[string, DirLike | FileLike]>;
}

/** The browser's OPFS root, or null when there is none (old browsers, some private modes, Node). */
export async function opfsRoot(): Promise<DirLike | null> {
  try {
    const storage = (globalThis as { navigator?: { storage?: { getDirectory?: () => Promise<unknown> } } }).navigator?.storage;
    if (!storage?.getDirectory) return null;
    return (await storage.getDirectory()) as DirLike;
  } catch {
    return null;
  }
}

interface Bucket {
  getDirectory(): Promise<unknown>;
  setExpires(at: number): Promise<void>;
}
interface Buckets {
  open(name: string, opts?: { expires?: number }): Promise<Bucket>;
  keys(): Promise<string[]>;
}
const BUCKET = 'popcornsync-movie';
/** Longer than a laptop sleeps in the middle of a movie; a bucket that goes under a page only means loading again. */
export const KEEP_MS = 6 * 3_600_000;
const RENEW_MS = 10 * 60_000;

const buckets = (): Buckets | null => (globalThis as { navigator?: { storageBuckets?: Buckets } }).navigator?.storageBuckets ?? null;

/** Where the movie is stored, made if need be. */
export async function movieRoot(): Promise<DirLike | null> {
  try {
    const bucket = await buckets()?.open(BUCKET, { expires: Date.now() + KEEP_MS });
    if (bucket) return (await bucket.getDirectory()) as DirLike;
  } catch {
    // The usual place, then.
  }
  return opfsRoot();
}

/** Everywhere a movie may be: the bucket, if there is one, and the usual place (from before there were buckets). */
export async function movieRoots(): Promise<DirLike[]> {
  const usual = await opfsRoot();
  let own: DirLike | null = null;
  try {
    const all = buckets();
    if (all && (await all.keys()).includes(BUCKET)) own = (await (await all.open(BUCKET)).getDirectory()) as DirLike;
  } catch {
    // None to be had.
  }
  return [own, usual].filter((r) => r !== null);
}

/** While a page has a movie: the bucket does not expire. Returns the stop. */
export function keepMovieRoot(): () => void {
  const renew = () => {
    void buckets()?.open(BUCKET).then((b) => b.setExpires(Date.now() + KEEP_MS)).catch(() => undefined);
  };
  if (!buckets()) return () => undefined;
  renew();
  const timer = setInterval(renew, RENEW_MS);
  return () => clearInterval(timer);
}

/** Every path under a directory, depth first ("dir/", "dir/file"). */
export async function listTree(dir: DirLike, prefix = ''): Promise<string[]> {
  const out: string[] = [];
  for await (const [name, h] of dir.entries()) {
    if (h.kind === 'directory') {
      out.push(`${prefix}${name}/`);
      out.push(...(await listTree(h, `${prefix}${name}/`)));
    } else out.push(`${prefix}${name}`);
  }
  return out;
}

export const isQuotaError = (e: unknown): boolean => {
  const name = (e as { name?: string })?.name;
  return name === 'QuotaExceededError' || name === 'NS_ERROR_DOM_QUOTA_REACHED';
};
