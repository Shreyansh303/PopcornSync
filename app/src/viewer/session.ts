// The viewer, put together: RemoteProvider (the host over the room) -> ViewerCache (OPFS or memory)
// -> CachedSource -> ProviderPlayer (MseSink), with the Prefetcher filling the cache ahead of the
// playhead as far as it has room.
// leave() stops everything and purges the cache; the end of the movie, a fatal error and the page going
// away (pagehide, best effort) purge it too.
import { ProviderPlayer, type PlayerStateInfo } from '../stream/player.ts';
import { type CacheStats, ViewerCache, type ViewerCacheOptions } from './cache.ts';
import { RemoteError, RemoteProvider, type RemoteProviderOptions, type RemoteStats, StreamChangedError, type ViewerRoom } from './remoteProvider.ts';
import { CachedSource, type PrefetchOptions, Prefetcher } from './source.ts';

export interface ViewerSessionOptions {
  cache?: ViewerCacheOptions;
  remote?: RemoteProviderOptions;
  prefetch?: PrefetchOptions;
  ignoreHdr?: boolean;
  /** Start playing by itself once the first window is in (default true; false under sync). */
  autoplay?: () => boolean;
  /** Where the movie will start, seconds: what loads first (default: the beginning). */
  startSec?: number;
  /** Window `index` is being appended ('start': it has arrived) or was appended ('end'). For seek timing. */
  onAppend?: (index: number, phase: 'start' | 'end') => void;
  onState?: (s: PlayerStateInfo) => void;
  onStatus?: (text: string) => void;
  /** The page is going away in the middle of it: whoever outlives it can clean up this cache session. */
  onPageGone?: (cacheSession: string) => void;
  /** The cache fell back to memory. */
  onDegraded?: (reason: string) => void;
}

export interface ViewerStats {
  state: PlayerStateInfo;
  movieTimeSec: number;
  durationSec: number;
  cache: CacheStats;
  remote: RemoteStats;
  source: { fromCache: number; fromHost: number };
  prefetch: { started: number; cancelled: number; failed: number; noRoom: number; pending: number[] };
  waits: ProviderPlayer['waits'];
}

/** Host errors that asking again cannot fix. Others (production-failed, closed, unreadable, bad deliveries) are retried. */
const PERMANENT_CODES = new Set(['bad-index']);

export const isRetryable = (e: unknown) => !(e instanceof StreamChangedError) && !(e instanceof RemoteError && PERMANENT_CODES.has(e.code));

export class ViewerSession {
  readonly remote: RemoteProvider;
  readonly cache: ViewerCache;
  readonly source: CachedSource;
  readonly prefetch: Prefetcher;
  readonly player: ProviderPlayer;
  private readonly room: ViewerRoom;
  private left = false;
  private readonly onPageHide: () => void;

  private constructor(room: ViewerRoom, video: HTMLVideoElement, cache: ViewerCache, opts: ViewerSessionOptions) {
    this.room = room;
    this.cache = cache;
    this.onPageHide = () => {
      cache.purgeNow();
      opts.onPageGone?.(cache.sessionId);
    };
    this.remote = new RemoteProvider(room, opts.remote);
    this.source = new CachedSource(this.remote, cache);
    this.prefetch = new Prefetcher(this.source, opts.prefetch);
    if (opts.onDegraded) cache.events.on('degraded', (d) => opts.onDegraded!(d.reason));
    this.player = new ProviderPlayer(video, this.source, {
      ignoreHdr: opts.ignoreHdr,
      autoplay: opts.autoplay,
      retryable: isRetryable,
      onState: (st) => {
        if (st.state === 'error') {
          // Playback is over for good: nothing in the cache is of use any more.
          this.prefetch.stop();
          void cache.purge();
        }
        opts.onState?.(st);
      },
      onStatus: opts.onStatus,
      waitReason: (i) => this.waitReason(i),
      onAppend: (i, phase) => {
        opts.onAppend?.(i, phase);
        const id = this.source.info?.streamId;
        if (!id) return;
        if (phase === 'start') cache.pin(id, i);
        else cache.unpin(id, i);
      },
      onTime: (sec, seeking) => {
        cache.setPlayhead(sec);
        this.prefetch.update(sec, seeking);
      },
      onEnded: () => {
        this.prefetch.pause(); // until a seek back
        void cache.purge();
      },
    });
    globalThis.addEventListener?.('pagehide', this.onPageHide);
  }

  /** Opens the cache (cleaning up what crashed tabs left), then starts the player. Throws PlayerError. */
  static async start(room: ViewerRoom, video: HTMLVideoElement, opts: ViewerSessionOptions = {}): Promise<ViewerSession> {
    const cache = await ViewerCache.open(opts.cache);
    const s = new ViewerSession(room, video, cache, opts);
    const at = opts.startSec ?? 0;
    try {
      if (at > 0) s.seekTo(at); // done as soon as the player can, before it asks for its first window
      await s.player.start();
      s.prefetch.update(at, true);
    } catch (e) {
      await s.leave();
      throw e;
    }
    return s;
  }

  private waitReason(index: number | null): string {
    if (!this.room.linked) return 'the link to the host is down (reconnecting)';
    if (index === null) return 'buffering';
    if (this.source.cached(index)) return `reading window ${index} from the cache`;
    const p = this.remote.pending(index);
    return p ? `window ${index} from the host (${p})` : `window ${index}`;
  }

  play(): void {
    this.player.play();
  }

  pause(): void {
    this.player.pause();
  }

  seekTo(movieSec: number): void {
    this.player.seekTo(movieSec);
  }

  stats(): ViewerStats {
    return {
      state: this.player.state,
      movieTimeSec: this.player.movieTime,
      durationSec: this.player.durationSec,
      cache: this.cache.stats(),
      remote: this.remote.stats(),
      source: this.source.stats(),
      prefetch: { ...this.prefetch.n, pending: this.prefetch.pending },
      waits: this.player.waits,
    };
  }

  /** Stops playing, cancels every request and purges the cache (nothing is left on disk). */
  async leave(): Promise<void> {
    if (this.left) return;
    this.left = true;
    globalThis.removeEventListener?.('pagehide', this.onPageHide);
    this.prefetch.stop();
    this.player.dispose();
    this.remote.close();
    await this.cache.close();
  }
}
