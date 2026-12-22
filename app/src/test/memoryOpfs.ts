// An in-memory stand-in for the Origin Private File System, with OPFS semantics: a writable stream
// writes to a swap copy that replaces the file only on close(). Test hooks: a byte quota (writes past
// it throw QuotaExceededError), an interrupted write (the page "crashes" mid-window: the stream is
// never closed), and a torn write (a file system without the swap: half the bytes land in the file).
import type { BlobLike, DirLike, FileLike, WritableLike } from '../viewer/opfs.ts';

export interface MemoryFs {
  /** Total file bytes allowed (default unlimited). */
  quota: number;
  /** The next write never finishes and never closes (the page crashed mid-write). */
  interruptNextWrite: boolean;
  /** The next write puts half the bytes in the file and never finishes, as a non-atomic file system would in a crash. */
  tearNextWrite: boolean;
  /** This step of storing a file finds the disk full, every time until it is set back to null. */
  failAt: 'dir' | 'file' | 'writable' | 'write' | 'close' | null;
  used(): number;
}

class MemBlob implements BlobLike {
  private readonly data: Uint8Array;
  constructor(data: Uint8Array) {
    this.data = data;
  }
  get size() {
    return this.data.length;
  }
  slice(start: number, end: number) {
    const part = this.data.slice(start, end);
    return { arrayBuffer: async () => part.buffer as ArrayBuffer };
  }
  async arrayBuffer() {
    return this.data.slice().buffer as ArrayBuffer;
  }
}

class MemFile implements FileLike {
  readonly kind = 'file' as const;
  readonly name: string;
  data: Uint8Array = new Uint8Array(0);
  private readonly fs: MemFsImpl;
  constructor(name: string, fs: MemFsImpl) {
    this.name = name;
    this.fs = fs;
  }
  async getFile(): Promise<BlobLike> {
    return new MemBlob(this.data);
  }
  async createWritable(): Promise<WritableLike> {
    this.fs.check('writable');
    const parts: Uint8Array[] = [];
    let open = true;
    const interrupt = this.fs.interruptNextWrite;
    const tear = this.fs.tearNextWrite;
    this.fs.interruptNextWrite = false;
    this.fs.tearNextWrite = false;
    return {
      write: async (data) => {
        if (!open) throw new TypeError('closed');
        this.fs.check('write');
        if (interrupt) {
          open = false;
          return new Promise<void>(() => {}); // the page is gone: nothing more happens
        }
        const size = parts.reduce((s, p) => s + p.length, 0) + data.length;
        if (this.fs.used() - this.data.length + size > this.fs.quota) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
        if (tear) {
          this.data = data.slice(0, data.length >> 1); // lands in the file at once, half of it
          open = false;
          return new Promise<void>(() => {}); // and the page is gone
        }
        parts.push(data.slice());
      },
      close: async () => {
        if (!open) throw new TypeError('closed');
        open = false;
        this.fs.check('close');
        const size = parts.reduce((s, p) => s + p.length, 0);
        const out = new Uint8Array(size);
        let o = 0;
        for (const p of parts) {
          out.set(p, o);
          o += p.length;
        }
        this.data = out;
      },
      abort: async () => {
        open = false;
      },
    };
  }
}

class MemDir implements DirLike {
  readonly kind = 'directory' as const;
  readonly name: string;
  readonly children = new Map<string, MemDir | MemFile>();
  private readonly fs: MemFsImpl;
  constructor(name: string, fs: MemFsImpl) {
    this.name = name;
    this.fs = fs;
  }
  async getDirectoryHandle(name: string, opts: { create?: boolean } = {}): Promise<DirLike> {
    const c = this.children.get(name);
    if (c instanceof MemDir) return c;
    if (c) throw new DOMException('A file has this name.', 'TypeMismatchError');
    if (!opts.create) throw new DOMException(`${name} not found`, 'NotFoundError');
    this.fs.check('dir');
    const d = new MemDir(name, this.fs);
    this.children.set(name, d);
    return d;
  }
  async getFileHandle(name: string, opts: { create?: boolean } = {}): Promise<FileLike> {
    const c = this.children.get(name);
    if (c instanceof MemFile) return c;
    if (c) throw new DOMException('A directory has this name.', 'TypeMismatchError');
    if (!opts.create) throw new DOMException(`${name} not found`, 'NotFoundError');
    this.fs.check('file');
    const f = new MemFile(name, this.fs);
    this.children.set(name, f);
    return f;
  }
  async removeEntry(name: string, opts: { recursive?: boolean } = {}): Promise<void> {
    const c = this.children.get(name);
    if (!c) throw new DOMException(`${name} not found`, 'NotFoundError');
    if (c instanceof MemDir && c.children.size && !opts.recursive) throw new DOMException('Not empty.', 'InvalidModificationError');
    this.children.delete(name);
  }
  async *entries(): AsyncIterable<[string, DirLike | FileLike]> {
    for (const [k, v] of [...this.children]) yield [k, v];
  }
  bytes(): number {
    let n = 0;
    for (const c of this.children.values()) n += c instanceof MemDir ? c.bytes() : c.data.length;
    return n;
  }
}

class MemFsImpl implements MemoryFs {
  quota = Infinity;
  interruptNextWrite = false;
  tearNextWrite = false;
  failAt: MemoryFs['failAt'] = null;
  check(step: NonNullable<MemoryFs['failAt']>): void {
    if (this.failAt === step) throw new DOMException('The quota has been exceeded.', 'QuotaExceededError');
  }
  readonly root: MemDir;
  constructor() {
    this.root = new MemDir('', this);
  }
  used() {
    return this.root.bytes();
  }
}

/** A fresh in-memory OPFS: `root` goes where navigator.storage.getDirectory() would. */
export function memoryOpfs(): { root: DirLike; fs: MemoryFs } {
  const fs = new MemFsImpl();
  return { root: fs.root, fs };
}
