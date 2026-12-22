// The cache in front of the RemoteProvider, and the prefetch policy that keeps it filled ahead.
import type { SinkWindow } from '../media/mseSink.ts';
import { windowIndexAtSec } from '../media/streamHeader.ts';
import { type GetOptions, type StreamInfo, type WindowProvider, isAbort } from '../stream/provider.ts';
import { decodeWireWindow } from '../stream/wire.ts';
import type { ViewerCache } from './cache.ts';
import type { Fetched, RemoteProvider } from './remoteProvider.ts';

interface Loaded {
  window: SinkWindow;
  /** Whether the cache kept it (resolves once the write is done). */
  stored: Promise<boolean>;
}

/**
 * WindowProvider for the viewer's player: the cache first, else the host. A window from the host is
 * returned at once and written to the cache in the background; until the write is done it is held in
 * memory, so it counts as cached. Two askers for one window (the player and the prefetch) share one
 * request, one count and one write.
 */
export class CachedSource implements WindowProvider {
  readonly remote: RemoteProvider;
  readonly cache: ViewerCache;
  info: StreamInfo | null = null;
  private infoP: Promise<StreamInfo> | null = null;
  private n = { fromCache: 0, fromHost: 0 };
  /** Received from the host, being written to the cache. */
  private readonly holding = new Map<number, Loaded>();
  private readonly handled = new WeakMap<Fetched, Loaded>();

  constructor(remote: RemoteProvider, cache: ViewerCache) {
    this.remote = remote;
    this.cache = cache;
  }

  header(): Promise<StreamInfo> {
    this.infoP ??= this.remote.header().then(
      (info) => {
        this.info = info;
        this.cache.setStream(info.streamId, info.header.windows);
        return info;
      },
      (e: unknown) => {
        this.infoP = null;
        throw e;
      },
    );
    return this.infoP;
  }

  /** Whether window `index` of the current stream is in the cache (or being written to it). */
  cached(index: number): boolean {
    return this.info !== null && (this.holding.has(index) || this.cache.has(this.info.streamId, index));
  }

  /** What window `index` takes there; null when it is not there. Until it is written: its size in the file. */
  cachedBytes(index: number): number | null {
    if (!this.info) return null;
    return this.cache.bytesOf(this.info.streamId, index) ?? (this.holding.has(index) ? this.info.header.windows[index].sourceBytes : null);
  }

  async get(index: number, opts: GetOptions = {}): Promise<SinkWindow> {
    return (await this.load(index, opts)).window;
  }

  /** Fetches window `index` into the cache; true when the cache kept it (false: no room). */
  async prefetch(index: number, opts: GetOptions = {}): Promise<boolean> {
    return (await this.load(index, opts)).stored;
  }

  /** Resolves when every write in progress is done. */
  async settled(): Promise<void> {
    await Promise.all([...this.holding.values()].map((l) => l.stored));
  }

  private async load(index: number, opts: GetOptions): Promise<Loaded> {
    const info = await this.header();
    const held = this.holding.get(index);
    if (held) {
      this.n.fromCache++;
      return held;
    }
    const stored = await this.cache.get(info.streamId, index);
    if (stored) {
      try {
        const w = decodeWireWindow(stored, { streamId: info.streamId, index }).window;
        this.n.fromCache++;
        return { window: w, stored: Promise.resolve(true) };
      } catch {
        await this.cache.drop(info.streamId, index); // not a valid window: fetch it again
      }
    }
    const f = await this.remote.fetch(index, opts);
    let l = this.handled.get(f);
    if (!l) {
      this.n.fromHost++;
      const entry: Loaded = { window: f.window, stored: this.cache.put(info.streamId, index, f.bytes) };
      l = entry;
      this.handled.set(f, entry);
      this.holding.set(index, entry);
      void entry.stored.finally(() => {
        if (this.holding.get(index) === entry) this.holding.delete(index);
      });
    }
    return l;
  }

  stats() {
    return { ...this.n };
  }
}

export interface PrefetchOptions {
  /**
   * Seconds kept in the cache ahead of the playhead, as far as the cache has room. Default
   * PREFETCH_AHEAD_SEC: with a 4K movie the cache's size is the limit (1 GB is about seven minutes).
   */
  aheadSec?: number;
  /** Prefetch requests at once (default 8; the RemoteProvider and the net layer have their own limits). */
  maxInFlight?: number;
}

/** The longest lead the cache builds up: a bad stretch of the connection shorter than that is never seen. */
export const PREFETCH_AHEAD_SEC = 20 * 60;
/** Of the cache's room, for windows to come: the rest is for what was just watched, and for windows larger than expected. */
const ROOM_SHARE = 0.92;

/**
 * Keeps the windows from the playhead to `aheadSec` ahead in the cache. On every playhead update it asks
 * for what is missing, nearest first. What it is fetching is always the nearest missing: after a seek,
 * prefetches for the old spot are cancelled even when they are still ahead, or the new spot would wait
 * behind them. The window at the new spot and the one after it are asked for urgently (the spot can be at
 * the very end of its window).
 */
export class Prefetcher {
  private readonly source: CachedSource;
  private readonly aheadSec: number;
  private readonly maxInFlight: number;
  private readonly inFlight = new Map<number, AbortController>();
  /** A window whose prefetch failed is not asked for again until then (Date.now()); the player still asks for it. */
  private readonly failedUntil = new Map<number, number>();
  private last: number | null = null;
  private lastFrom = 0;
  /** The nearest window the cache could not keep, and the playhead's window then: nothing from it on is prefetched until the playhead moves on. */
  private noRoom: { index: number; from: number } | null = null;
  private stopped = false;
  private paused = false;
  n = { started: 0, cancelled: 0, failed: 0, noRoom: 0 };

  constructor(source: CachedSource, opts: PrefetchOptions = {}) {
    this.source = source;
    this.aheadSec = opts.aheadSec ?? PREFETCH_AHEAD_SEC;
    this.maxInFlight = opts.maxInFlight ?? 8;
  }

  /** The playhead is at `movieSec` (seek: it just jumped there). */
  update(movieSec: number, seek = false): void {
    this.last = movieSec;
    const info = this.source.info;
    if (seek) this.paused = false;
    if (this.stopped || this.paused || !info) return;
    const windows = info.header.windows;
    const from = windowIndexAtSec(windows, movieSec);
    const to = windowIndexAtSec(windows, movieSec + this.aheadSec);
    this.lastFrom = from;
    if (this.noRoom && (seek || this.noRoom.from !== from)) this.noRoom = null; // the playhead moved: room may have freed
    const limit = this.noRoom ? Math.min(to, this.noRoom.index - 1) : to;
    const failed = (i: number) => (this.failedUntil.get(i) ?? 0) > Date.now();
    // The nearest `maxInFlight` that are missing, and only what the cache can keep: a window fetched and thrown
    // away is the line's time wasted. The room is counted from the playhead on. What lies beyond it (an old
    // spot, after a jump back) does not count: the cache gives it up as these come in.
    const wanted = new Set<number>();
    let room = ROOM_SHARE * this.source.cache.cap;
    for (let i = from; i <= limit && wanted.size < this.maxInFlight; i++) {
      const held = this.source.cachedBytes(i);
      room -= held ?? windows[i].sourceBytes;
      if (room < 0 && i > from + 1 && !this.inFlight.has(i)) break; // what is on its way may still finish
      if (this.inFlight.has(i) || (held === null && !failed(i))) wanted.add(i);
    }
    for (const [i, ac] of this.inFlight) {
      if (wanted.has(i)) continue;
      ac.abort();
      this.inFlight.delete(i);
      this.n.cancelled++;
    }
    for (const i of wanted) if (!this.inFlight.has(i)) this.start(i, seek && i <= from + 1);
  }

  /** Windows being prefetched now. */
  get pending(): number[] {
    return [...this.inFlight.keys()];
  }

  private start(index: number, urgent: boolean): void {
    const ac = new AbortController();
    this.inFlight.set(index, ac);
    this.n.started++;
    let ok = false;
    this.source
      .prefetch(index, { urgent, signal: ac.signal })
      .then((stored) => {
        ok = true;
        if (stored) return;
        this.n.noRoom++;
        if (!this.noRoom || index < this.noRoom.index) this.noRoom = { index, from: this.lastFrom };
      })
      .catch((e: unknown) => {
        if (isAbort(e)) return;
        this.n.failed++;
        this.failedUntil.set(index, Date.now() + 5000);
      })
      .finally(() => {
        if (this.inFlight.get(index) === ac) this.inFlight.delete(index);
        if (ok && this.last !== null) this.update(this.last);
      });
  }

  /** Stops prefetching until the next seek (the movie ended). */
  pause(): void {
    this.paused = true;
    for (const ac of this.inFlight.values()) ac.abort();
    this.n.cancelled += this.inFlight.size;
    this.inFlight.clear();
  }

  stop(): void {
    this.stopped = true;
    for (const ac of this.inFlight.values()) ac.abort();
    this.inFlight.clear();
  }
}
