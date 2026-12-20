// The slice of the Origin Private File System (OPFS) the viewer cache uses, so tests can pass an
// in-memory stand-in (src/test/memoryOpfs.ts) and the browser passes navigator.storage.getDirectory().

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
