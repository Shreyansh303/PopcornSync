// The viewer's rolling cache of received wire windows, keyed by stream id and window index.
//
// - Storage: OPFS (popcornsync-viewer/s-<session>/<stream id>-<index>.w) when the browser has it,
//   else memory. Default cap 1 GB on disk, 256 MiB in memory. The byte count is the sum of the stored
//   windows; reopening a session directory rescans it.
// - Eviction when a window does not fit: windows of another stream first, then windows that ended more
//   than `rewindMarginSec` (10 s) behind the playhead (farthest first), then the rewind margin, then
//   windows ahead (farthest first). Never the window at the playhead or one being appended (pins), and
//   only windows more evictable than the one coming in. A window that still does not fit is not stored
//   (the player gets it anyway).
// - Writes are atomic per window: a window is written through a writable stream that commits on
//   close (OPFS writes go to a swap file), and it is only known to the cache after that. Reopening
//   validates every file's structure (magic, chunk table, exact length) and deletes what fails, so a
//   write cut short never reads back as a window.
// - Disk full, a quota error or any other write failure switches the cache to memory for good, with
//   `degraded` set and a 'degraded' event. Playback never sees the error.
// - A full disk (a quota error) first gives up what has been watched and tries the write once more. Still
//   full: memory as above, and a 'full' event. probe() then measures what can be stored, and resume()
//   goes back to the disk. Nothing is written again until resume().
// - Sessions: each open cache holds a Web Lock (popcornsync.viewer-cache.<session>) for the page's life
//   (without Web Locks it answers a BroadcastChannel probe instead, like net/tabs.ts). Opening removes
//   every other session directory whose lock nobody holds: what a crashed or closed tab left behind.
//   A live tab's directory is never touched. purge() removes this session's windows (on leave and at
//   the end of the movie); close() purges and lets the lock go.
import type { StreamWindow } from '../media/streamHeader.ts';
import { Emitter, randomId } from '../net/channel.ts';
import type { BroadcastLike, LockManagerLike } from '../net/tabs.ts';
import { type DirLike, type FileLike, isQuotaError, keepMovieRoot, movieRoot, movieRoots } from './opfs.ts';

export const ROOT_DIR = 'popcornsync-viewer';
export const DEFAULT_DISK_CAP = 1_000_000_000;
export const DEFAULT_MEMORY_CAP = 256 * 1024 * 1024;
export const REWIND_MARGIN_SEC = 10;
const PROBE_MS = 150;
const PROBE_FILE = 'probe';
const PROBE_CHUNK = 1_000_000;
const FILE_RE = /^([0-9a-f]{32})-(\d+)\.w$/;
const SESSION_RE = /^s-([0-9a-f]{16})$/;

export const lockName = (session: string) => `popcornsync.viewer-cache.${session}`;

export interface ViewerCacheOptions {
  /** OPFS root; default the movie's bucket (opfs.ts). null: memory only. */
  root?: DirLike | null;
  /** Web Locks; default navigator.locks. */
  locks?: LockManagerLike | null;
  /** Used without Web Locks to tell live sessions; default a BroadcastChannel. */
  broadcast?: BroadcastLike | null;
  capBytes?: number;
  memoryCapBytes?: number;
  rewindMarginSec?: number;
  /** Reopen this session's directory (tests; a page normally makes a new one). */
  sessionId?: string;
  /** How long the BroadcastChannel probe waits (ms). */
  probeMs?: number;
}

export interface CacheStats {
  storage: 'opfs' | 'memory';
  bytes: number;
  windows: number;
  capBytes: number;
  evictions: number;
  /** put() that could not store the window (no room even after evicting). */
  skipped: number;
  hits: number;
  misses: number;
  writes: number;
  /** Why the cache fell back to memory, or null. */
  degraded: string | null;
  /** What opening cleaned up: other sessions' directories removed, left alone (live), or not decidable. */
  cleanup: { removed: number; live: number; unknown: number; invalidFiles: number };
}

interface Entry {
  streamId: string;
  index: number;
  bytes: number;
  where: 'disk' | 'memory';
}

interface CacheEvents {
  degraded: { reason: string };
  /** A window could not be stored for want of space. */
  full: void;
}

const keyOf = (streamId: string, index: number) => `${streamId}:${index}`;

/** The structure of a stored wire window, checked from its first bytes: the length it must have, or null when it is not one. */
async function storedLength(file: Awaited<ReturnType<FileLike['getFile']>>): Promise<number | null> {
  if (file.size < 48) return null;
  const head = new Uint8Array(await file.slice(0, 48).arrayBuffer());
  if (head[0] !== 0x50 || head[1] !== 0x53 || head[2] !== 0x57 || head[3] !== 0x4e) return null;
  const dv = new DataView(head.buffer);
  const k = dv.getUint16(6, true);
  const tableEnd = 48 + k * 20;
  if (tableEnd > file.size) return null;
  const table = new DataView(await file.slice(48, tableEnd).arrayBuffer());
  let total = tableEnd + dv.getUint32(44, true);
  for (let i = 0; i < k; i++) total += table.getUint32(i * 20 + 16, true);
  return total;
}

export class ViewerCache {
  readonly sessionId: string;
  readonly events = new Emitter<CacheEvents>();
  private readonly root: DirLike | null;
  private dir: DirLike | null = null;
  private storage: 'opfs' | 'memory';
  private readonly diskCap: number;
  private readonly memoryCap: number;
  private readonly margin: number;
  private readonly entries = new Map<string, Entry>();
  private readonly memory = new Map<string, Uint8Array<ArrayBuffer>>();
  private readonly pins = new Map<string, number>();
  private windows: readonly StreamWindow[] = [];
  private streamId: string | null = null;
  private playhead = 0;
  private total = 0;
  private chain: Promise<unknown> = Promise.resolve();
  private releaseLock: (() => void) | null = null;
  private stopKeeping: (() => void) | null = null;
  private closed = false;
  private degraded: string | null = null;
  private isFull = false;
  /** The last failure to make the session directory was for want of space. */
  private dirFull = false;
  private n = { evictions: 0, skipped: 0, hits: 0, misses: 0, writes: 0 };
  private cleanupResult = { removed: 0, live: 0, unknown: 0, invalidFiles: 0 };

  private constructor(root: DirLike | null, sessionId: string, opts: ViewerCacheOptions) {
    this.root = root;
    this.sessionId = sessionId;
    this.storage = root ? 'opfs' : 'memory';
    this.diskCap = opts.capBytes ?? DEFAULT_DISK_CAP;
    this.memoryCap = opts.memoryCapBytes ?? Math.min(DEFAULT_MEMORY_CAP, this.diskCap);
    this.margin = opts.rewindMarginSec ?? REWIND_MARGIN_SEC;
  }

  /** Opens a cache for this page: claims a session, cleans up dead sessions' leftovers, and (for a reopened session) rescans its files. */
  static async open(opts: ViewerCacheOptions = {}): Promise<ViewerCache> {
    const { root, locks, broadcast } = await environment(opts);
    const session = opts.sessionId ?? randomId(8);
    const c = new ViewerCache(root, session, opts);
    await c.claim(locks, broadcast);
    if (opts.root === undefined) c.stopKeeping = keepMovieRoot();
    if (root) {
      try {
        Object.assign(c.cleanupResult, await cleanOthers(root, session, locks, broadcast, opts.probeMs ?? PROBE_MS));
        await c.scanOwn(root);
      } catch (e) {
        c.degrade(`OPFS could not be read (${(e as Error)?.message ?? String(e)})`);
      }
    }
    return c;
  }

  /**
   * Removes what dead sessions (closed or crashed tabs) left, without opening a cache: run at every app
   * load. Live sessions in other tabs are left alone (their lock is held, or they answer the probe).
   */
  static async sweep(opts: Pick<ViewerCacheOptions, 'root' | 'locks' | 'broadcast' | 'probeMs'> = {}): Promise<SweepResult> {
    const roots = opts.root !== undefined ? [opts.root] : await movieRoots();
    const { locks, broadcast } = await environment({ ...opts, root: null });
    const out: SweepResult = { removed: 0, live: 0, unknown: 0 };
    try {
      for (const root of roots) {
        if (!root) continue;
        const r = await cleanOthers(root, null, locks, broadcast, opts.probeMs ?? PROBE_MS);
        out.removed += r.removed;
        out.live += r.live;
        out.unknown += r.unknown;
      }
      return out;
    } finally {
      if (opts.broadcast === undefined) (broadcast as ProbeChannel | null)?.close?.();
    }
  }

  /**
   * For cleaner.ts: `session`'s page is closing. Waits until it is gone (its lock is free), then sweeps, more
   * than once if need be: a file the page was writing stays locked a moment longer. A page that is still there
   * after `waitMs` keeps its windows. True when nothing of that session is left.
   */
  static async sweepAfter(session: string, opts: Pick<ViewerCacheOptions, 'root' | 'locks' | 'broadcast' | 'probeMs'> & { waitMs?: number; retryMs?: number } = {}): Promise<boolean> {
    const env = await environment(opts);
    if (!env.root) return true;
    if (env.locks) await env.locks.request(lockName(session), { signal: AbortSignal.timeout(opts.waitMs ?? 20_000) }, () => undefined).catch(() => undefined);
    for (let tries = 0; ; tries++) {
      // '': no session is spared, but the top directory stays, for a page that is just opening its own in it.
      await cleanOthers(env.root, '', env.locks, env.broadcast, opts.probeMs ?? PROBE_MS);
      const left = await env.root.getDirectoryHandle(ROOT_DIR).then((top) => top.getDirectoryHandle(`s-${session}`)).then(() => true, () => false);
      if (!left || tries === 20) {
        if (opts.broadcast === undefined) (env.broadcast as ProbeChannel | null)?.close?.();
        return !left;
      }
      await new Promise((r) => setTimeout(r, opts.retryMs ?? 250));
    }
  }

  // ---- sessions --------------------------------------------------------------------------

  private claim(locks: LockManagerLike | null, broadcast: BroadcastLike | null): Promise<void> {
    if (broadcast) {
      broadcast.addEventListener('message', (e) => {
        const m = e.data as { t?: string; id?: string };
        if (m?.t === 'cache?' && m.id === this.sessionId && !this.closed) broadcast.postMessage({ t: 'cache!', id: this.sessionId });
      });
    }
    if (!locks) return Promise.resolve();
    return new Promise((resolve) => {
      locks
        .request(lockName(this.sessionId), { ifAvailable: true }, (lock) => {
          resolve();
          if (lock === null) return undefined;
          return new Promise<void>((release) => (this.releaseLock = release));
        })
        .catch(() => resolve());
    });
  }

  private async sessionDir(create: boolean): Promise<DirLike | null> {
    if (this.dir) return this.dir;
    if (!this.root) return null;
    try {
      const top = await this.root.getDirectoryHandle(ROOT_DIR, { create });
      this.dir = await top.getDirectoryHandle(`s-${this.sessionId}`, { create });
    } catch (e) {
      this.dirFull = isQuotaError(e);
      return null;
    }
    return this.dir;
  }

  /** A reopened session: count what is there (checked), delete what is not a whole window. */
  private async scanOwn(root: DirLike): Promise<void> {
    void root;
    const dir = await this.sessionDir(false);
    if (!dir) return;
    const bad: string[] = [];
    for await (const [name, h] of dir.entries()) {
      const m = FILE_RE.exec(name);
      if (h.kind !== 'file' || !m) {
        bad.push(name);
        continue;
      }
      const file = await h.getFile();
      const want = await storedLength(file).catch(() => null);
      if (want === null || want !== file.size) {
        bad.push(name);
        continue;
      }
      const e: Entry = { streamId: m[1], index: Number(m[2]), bytes: file.size, where: 'disk' };
      this.entries.set(keyOf(e.streamId, e.index), e);
      this.total += e.bytes;
    }
    for (const name of bad) await dir.removeEntry(name, { recursive: true }).catch(() => undefined);
    this.cleanupResult.invalidFiles += bad.length;
  }

  // ---- what to keep ----------------------------------------------------------------------

  /** The stream being played and its window table (for eviction by time). */
  setStream(streamId: string, windows: readonly StreamWindow[]): void {
    this.streamId = streamId;
    this.windows = windows;
  }

  /** The playhead, in movie seconds. */
  setPlayhead(movieSec: number): void {
    this.playhead = movieSec;
  }

  /** Keeps a window from eviction until unpin (a window being appended). Counted. */
  pin(streamId: string, index: number): void {
    const k = keyOf(streamId, index);
    this.pins.set(k, (this.pins.get(k) ?? 0) + 1);
  }

  unpin(streamId: string, index: number): void {
    const k = keyOf(streamId, index);
    const n = (this.pins.get(k) ?? 0) - 1;
    if (n > 0) this.pins.set(k, n);
    else this.pins.delete(k);
  }

  get cap(): number {
    return this.storage === 'opfs' ? this.diskCap : this.memoryCap;
  }

  has(streamId: string, index: number): boolean {
    return this.entries.has(keyOf(streamId, index));
  }

  /** Its size here, or null when it is not in the cache. */
  bytesOf(streamId: string, index: number): number | null {
    return this.entries.get(keyOf(streamId, index))?.bytes ?? null;
  }

  /** Indexes of the current stream in the cache. */
  indexes(streamId = this.streamId): number[] {
    const out: number[] = [];
    for (const e of this.entries.values()) if (e.streamId === streamId) out.push(e.index);
    return out.sort((a, b) => a - b);
  }

  /** Eviction order: lower first; null = never. */
  private rank(e: Entry): [number, number] | null {
    const k = keyOf(e.streamId, e.index);
    if (this.pins.has(k)) return null;
    if (e.streamId !== this.streamId) return [0, 0];
    const w = this.windows[e.index];
    if (!w) return [0, 0];
    const start = w.startSec;
    const end = w.startSec + w.durationSec;
    const p = this.playhead;
    if (start <= p && p < end) return null; // being played
    if (end <= p - this.margin) return [1, end]; // well behind: farthest (smallest end) first
    if (start <= p) return [2, end]; // inside the rewind margin: farthest behind first
    return [3, -start]; // ahead: farthest first (what playback needs next goes last)
  }

  /**
   * Evicts until `incoming` fits; false when it cannot. Only windows more evictable than the incoming
   * one go (a window far ahead never pushes out one nearer the playhead).
   */
  private async makeRoom(incoming: Entry): Promise<boolean> {
    const need = incoming.bytes;
    if (this.total + need <= this.cap) return true;
    const before = (a: [number, number], b: [number, number]) => a[0] - b[0] || a[1] - b[1];
    const mine = this.rank(incoming);
    const ranked = [...this.entries.values()]
      .map((e) => ({ e, r: this.rank(e) }))
      .filter((x): x is { e: Entry; r: [number, number] } => x.r !== null && (mine === null || before(x.r, mine) < 0))
      .sort((a, b) => before(a.r, b.r));
    let free = this.cap - this.total;
    const victims: Entry[] = [];
    for (const { e } of ranked) {
      if (free >= need) break;
      victims.push(e);
      free += e.bytes;
    }
    if (free < need) return false;
    for (const e of victims) {
      await this.removeEntry(e);
      this.n.evictions++;
    }
    return true;
  }

  private async removeEntry(e: Entry): Promise<void> {
    const k = keyOf(e.streamId, e.index);
    if (this.entries.get(k) !== e) return; // already gone, or replaced by a newer copy
    this.entries.delete(k);
    this.total -= e.bytes;
    if (e.where === 'memory') this.memory.delete(k);
    else await this.dir?.removeEntry(`${e.streamId}-${e.index}.w`).catch(() => undefined);
  }

  // ---- reads and writes ------------------------------------------------------------------

  /** Stores a received wire window. False when it was not stored (no room). Never throws. */
  put(streamId: string, index: number, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
    const run = this.chain.then(() => this.doPut(streamId, index, bytes));
    this.chain = run.catch(() => undefined);
    return run.catch(() => false);
  }

  private async doPut(streamId: string, index: number, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
    if (this.closed) return false;
    const k = keyOf(streamId, index);
    if (this.entries.has(k)) return true;
    const incoming: Entry = { streamId, index, bytes: bytes.length, where: 'disk' };
    if (bytes.length > this.cap || !(await this.makeRoom(incoming))) {
      this.n.skipped++;
      return false;
    }
    if (this.storage === 'opfs') {
      let wrote = await this.writeFile(streamId, index, bytes);
      if (wrote === 'full' && (await this.dropWatched())) wrote = await this.writeFile(streamId, index, bytes);
      if (wrote === 'full') this.outOfSpace();
      if (wrote === 'ok') {
        this.entries.set(k, { streamId, index, bytes: bytes.length, where: 'disk' });
        this.total += bytes.length;
        this.n.writes++;
        return true;
      }
      // Fell back to memory: the cap is now the memory cap.
      if (!(await this.makeRoom(incoming))) {
        this.n.skipped++;
        return false;
      }
    }
    this.memory.set(k, bytes);
    this.entries.set(k, { streamId, index, bytes: bytes.length, where: 'memory' });
    this.total += bytes.length;
    this.n.writes++;
    return true;
  }

  private async writeFile(streamId: string, index: number, bytes: Uint8Array<ArrayBuffer>): Promise<'ok' | 'full' | 'failed'> {
    this.dirFull = false;
    const dir = await this.sessionDir(true);
    if (!dir) {
      if (this.dirFull) return 'full';
      this.degrade('OPFS is not usable');
      return 'failed';
    }
    const name = `${streamId}-${index}.w`;
    let w: Awaited<ReturnType<FileLike['createWritable']>> | null = null;
    try {
      const fh = await dir.getFileHandle(name, { create: true });
      w = await fh.createWritable();
      await w.write(bytes);
      await w.close(); // commits the whole window at once
      return 'ok';
    } catch (e) {
      await w?.abort().catch(() => undefined);
      await dir.removeEntry(name).catch(() => undefined);
      if (isQuotaError(e)) return 'full';
      this.degrade(`write failed (${(e as Error)?.message ?? String(e)})`);
      return 'failed';
    }
  }

  /** Makes space on a full disk from what will not be asked for again: other streams and what was watched. */
  private async dropWatched(): Promise<boolean> {
    const old = [...this.entries.values()].filter((e) => e.where === 'disk' && (this.rank(e)?.[0] ?? 9) <= 1);
    for (const e of old) {
      await this.removeEntry(e);
      this.n.evictions++;
    }
    return old.length > 0;
  }

  private outOfSpace(): void {
    this.degrade('disk full');
    if (this.isFull) return;
    this.isFull = true;
    this.events.emit('full', undefined);
  }

  /** Whether a write failed for want of space and resume() has not been called since. */
  get full(): boolean {
    return this.isFull;
  }

  /**
   * How many of `need` bytes can be stored right now, found by storing them in a file that is removed
   * again. Less than `need` means the disk (or the browser's allowance) holds no more than about this.
   */
  probe(need: number): Promise<number> {
    const run = this.chain.then(() => this.doProbe(need));
    this.chain = run.catch(() => undefined);
    return run.catch(() => 0);
  }

  private async doProbe(need: number): Promise<number> {
    if (this.closed) return 0;
    const dir = await this.sessionDir(true);
    if (!dir) return 0;
    let size = need;
    try {
      // The second and later rounds are for a browser that only says "full" when the file is committed.
      while (size >= 1) {
        let w: Awaited<ReturnType<FileLike['createWritable']>> | null = null;
        let written = 0;
        try {
          w = await (await dir.getFileHandle(PROBE_FILE, { create: true })).createWritable();
          const chunk = new Uint8Array(Math.min(PROBE_CHUNK, size));
          while (written < size) {
            const n = Math.min(chunk.length, size - written);
            try {
              await w.write(chunk.subarray(0, n));
            } catch {
              break; // a failed write ends the stream: what had gone in is what counts
            }
            written += n;
          }
          if (written >= size) {
            await w.close();
            return size;
          }
          await w.abort().catch(() => undefined);
          return written;
        } catch {
          await w?.abort().catch(() => undefined);
          size = Math.floor((written || size) / 2);
        }
      }
      return 0;
    } finally {
      await dir.removeEntry(PROBE_FILE).catch(() => undefined);
    }
  }

  /** After a full disk: store on it again. */
  resume(): void {
    if (this.closed || !this.root || !this.isFull) return;
    this.isFull = false;
    this.degraded = null;
    this.storage = 'opfs';
  }

  private degrade(reason: string): void {
    if (this.storage === 'memory' && this.degraded) return;
    this.storage = 'memory';
    this.degraded = reason;
    this.events.emit('degraded', { reason });
  }

  /** The stored wire window, or null (not cached, or unreadable: then it is dropped). */
  async get(streamId: string, index: number): Promise<Uint8Array<ArrayBuffer> | null> {
    const e = this.entries.get(keyOf(streamId, index));
    if (!e) {
      this.n.misses++;
      return null;
    }
    if (e.where === 'memory') {
      this.n.hits++;
      return this.memory.get(keyOf(streamId, index)) ?? null;
    }
    try {
      const fh = await this.dir!.getFileHandle(`${streamId}-${index}.w`);
      const b = new Uint8Array(await (await fh.getFile()).arrayBuffer());
      if (b.length !== e.bytes) throw new Error('size changed');
      this.n.hits++;
      return b;
    } catch {
      await this.removeEntry(e);
      this.n.misses++;
      return null;
    }
  }

  /** Drops one window (it failed to decode). */
  async drop(streamId: string, index: number): Promise<void> {
    const e = this.entries.get(keyOf(streamId, index));
    if (e) await this.removeEntry(e);
  }

  /** Removes everything this session stored (disk and memory). The cache stays usable. */
  purge(): Promise<void> {
    const run = this.chain.then(async () => {
      this.entries.clear();
      this.memory.clear();
      this.total = 0;
      const dir = this.dir;
      this.dir = null;
      if (dir && this.root) {
        try {
          const top = await this.root.getDirectoryHandle(ROOT_DIR);
          await top.removeEntry(`s-${this.sessionId}`, { recursive: true }).catch(() => undefined);
          let empty = true;
          for await (const _ of top.entries()) {
            void _;
            empty = false;
            break;
          }
          if (empty) await this.root.removeEntry(ROOT_DIR, { recursive: true }).catch(() => undefined);
        } catch {
          // already gone
        }
      }
    });
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * The page is going away (pagehide): forgets everything and starts deleting this session's directory
   * at once, without waiting for writes in progress. Best effort: the browser may stop the page before
   * the delete finishes; the next app load's sweep removes what is left (the lock dies with the page).
   */
  purgeNow(): void {
    this.entries.clear();
    this.memory.clear();
    this.total = 0;
    this.dir = null;
    const root = this.root;
    if (!root) return;
    void root
      .getDirectoryHandle(ROOT_DIR)
      .then((top) => top.removeEntry(`s-${this.sessionId}`, { recursive: true }))
      .catch(() => undefined);
  }

  /** Purges, then lets the session go (its lock is released). */
  async close(): Promise<void> {
    if (this.closed) return;
    await this.purge();
    this.closed = true;
    this.stopKeeping?.();
    this.releaseLock?.();
    this.releaseLock = null;
  }

  stats(): CacheStats {
    return {
      storage: this.storage,
      bytes: this.total,
      windows: this.entries.size,
      capBytes: this.cap,
      ...this.n,
      degraded: this.degraded,
      cleanup: { ...this.cleanupResult },
    };
  }
}

/** A BroadcastChannel has these too (the test doubles may not). */
type ProbeChannel = BroadcastLike & { removeEventListener?(type: 'message', fn: (e: MessageEvent) => void): void; close?(): void };

export interface SweepResult {
  /** Dead sessions' directories removed. */
  removed: number;
  /** Live sessions (another tab) left alone. */
  live: number;
  /** Sessions this browser cannot tell about (no Web Locks, no BroadcastChannel): left alone. */
  unknown: number;
}

async function environment(opts: Pick<ViewerCacheOptions, 'root' | 'locks' | 'broadcast'>) {
  const root = opts.root !== undefined ? opts.root : await movieRoot();
  const locks = opts.locks !== undefined ? opts.locks : ((globalThis as { navigator?: { locks?: LockManagerLike } }).navigator?.locks ?? null);
  const broadcast =
    opts.broadcast !== undefined ? opts.broadcast : locks ? null : typeof BroadcastChannel !== 'undefined' ? (new BroadcastChannel('popcornsync.viewer-cache') as unknown as BroadcastLike) : null;
  return { root, locks, broadcast };
}

/** Whether session `id` is alive: true, false (then `whileFree` ran), or null when this browser cannot tell. */
function alive(id: string, locks: LockManagerLike | null, broadcast: BroadcastLike | null, probeMs: number, whileFree: () => Promise<void>): Promise<boolean | null> {
  if (locks) {
    return new Promise((resolve) => {
      locks
        .request(lockName(id), { ifAvailable: true }, async (lock) => {
          if (lock === null) return resolve(true);
          await whileFree(); // remove it while holding its lock, so it cannot come back meanwhile
          resolve(false);
        })
        .catch(() => resolve(null));
    });
  }
  if (broadcast) {
    return new Promise((resolve) => {
      let seen = false;
      const fn = (e: MessageEvent) => {
        const m = e.data as { t?: string; id?: string };
        if (m?.t === 'cache!' && m.id === id) seen = true;
      };
      broadcast.addEventListener('message', fn);
      broadcast.postMessage({ t: 'cache?', id });
      setTimeout(async () => {
        (broadcast as ProbeChannel).removeEventListener?.('message', fn);
        if (!seen) await whileFree();
        resolve(seen);
      }, probeMs);
    });
  }
  return Promise.resolve(null);
}

/** Removes the directories of dead sessions other than `self`; leaves live ones alone. */
async function cleanOthers(root: DirLike, self: string | null, locks: LockManagerLike | null, broadcast: BroadcastLike | null, probeMs: number): Promise<SweepResult> {
  const out: SweepResult = { removed: 0, live: 0, unknown: 0 };
  let top: DirLike;
  try {
    top = await root.getDirectoryHandle(ROOT_DIR);
  } catch {
    return out; // nothing there yet
  }
  const others: string[] = [];
  for await (const [name, h] of top.entries()) {
    const m = SESSION_RE.exec(name);
    if (h.kind === 'directory' && m && m[1] !== self) others.push(m[1]);
    else if (!m) await top.removeEntry(name, { recursive: true }).catch(() => undefined); // not ours to keep
  }
  for (const id of others) {
    const live = await alive(id, locks, broadcast, probeMs, () => top.removeEntry(`s-${id}`, { recursive: true }).catch(() => undefined));
    if (live === true) out.live++;
    else if (live === false) out.removed++;
    else out.unknown++;
  }
  // Nothing left: remove the top directory too.
  let empty = true;
  for await (const _ of top.entries()) {
    void _;
    empty = false;
    break;
  }
  if (empty && self === null) await root.removeEntry(ROOT_DIR, { recursive: true }).catch(() => undefined);
  return out;
}
