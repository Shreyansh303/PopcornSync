import { useEffect, useRef, useState } from 'react';
import type { Room } from '../net/index.ts';
import type { PlayerStateInfo } from '../stream/player.ts';
import { ViewerSession, type ViewerStats } from '../viewer/session.ts';
import { type StorageReport, listAppStorage } from '../viewer/storageCheck.ts';
import { installSyncHook } from '../watch/hook.ts';
import { MediaPort } from '../watch/mediaPort.ts';
import { WatchTogether } from '../watch/together.ts';
import { SyncPanel } from './SyncPanel.tsx';

// Plain viewer dev UI (no design work): plays the host's movie through the room and the viewer cache,
// in sync with the host (SyncPanel: the shared controls). Join the room with WATCH_EXTENSIONS.

const MiB = 1024 * 1024;

const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

interface Watching {
  session: ViewerSession;
  together: WatchTogether;
  port: MediaPort;
  unhook: () => void;
  stopped?: Promise<void>;
}

/** Ends watching (once): tells the host, stops sync, then stops the player and purges the cache. */
function stopWatching(w: Watching): Promise<void> {
  w.stopped ??= (async () => {
    w.unhook();
    w.together.dispose();
    w.port.dispose();
    await w.session.leave();
  })();
  return w.stopped;
}

export function ViewerDevPanel({ room, connected, onVideo, onSession }: { room: Room; connected: boolean; onVideo?: (video: HTMLVideoElement | null) => void; onSession?: (session: ViewerSession | null) => void }) {
  const videoRef = useRef<HTMLVideoElement>(null);

  // The movie's element, for voice's movie volume and output device.
  useEffect(() => {
    onVideo?.(videoRef.current);
    return () => onVideo?.(null);
  }, [onVideo]);
  const [watching, setWatching] = useState<Watching | null>(null);
  const session = watching?.session ?? null;
  const togetherRef = useRef<WatchTogether | null>(null);
  const [peerName, setPeerName] = useState(() => room.stats().peer?.name ?? 'the host');
  const [starting, setStarting] = useState(false);
  const [state, setState] = useState<PlayerStateInfo | null>(null);
  const [status, setStatus] = useState('');
  const [stats, setStats] = useState<ViewerStats | null>(null);
  const [storage, setStorage] = useState<StorageReport | null>(null);
  const [degraded, setDegraded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Kept in a ref: a new callback must not restart watching.
  const onSessionRef = useRef(onSession);
  onSessionRef.current = onSession;

  useEffect(() => {
    if (!watching) return;
    (window as unknown as { popcornViewer?: ViewerSession }).popcornViewer = watching.session;
    onSessionRef.current?.(watching.session);
    const tick = setInterval(() => {
      setStats(watching.session.stats());
      setPeerName(room.stats().peer?.name ?? 'the host');
    }, 500);
    return () => {
      clearInterval(tick);
      onSessionRef.current?.(null);
      void stopWatching(watching);
    };
  }, [watching, room]);

  const start = async () => {
    const video = videoRef.current;
    if (!video || session || starting) return;
    setStarting(true);
    setError(null);
    try {
      const ignoreHdr = new URLSearchParams(location.search).get('hdr') === 'ignore';
      const s = await ViewerSession.start(room, video, {
        ignoreHdr,
        autoplay: () => false, // sync starts it, together with the host
        onAppend: (i, phase) => togetherRef.current?.noteAppend(i, phase),
        onState: setState,
        onStatus: setStatus,
        onDegraded: setDegraded,
      });
      const port = new MediaPort(
        video,
        { offsetSec: () => s.player.offsetSec, durationSec: () => s.player.durationSec || null, seekTo: (sec) => s.seekTo(sec) },
        { onPlayRefused: () => setStatus('The browser blocked playback: click Play.') },
      );
      // Joins at the host's state: the session asks the host for it as soon as the link is up.
      const together = new WatchTogether({ role: 'viewer', room, port });
      togetherRef.current = together;
      const unhook = installSyncHook(together, () => room.stats().peer?.name ?? 'the host', room);
      setWatching({ session: s, together, port, unhook });
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const leave = async () => {
    const w = watching;
    setWatching(null);
    togetherRef.current = null;
    if (w) await stopWatching(w);
    setStats(null);
    setStorage(await listAppStorage());
  };

  const c = stats?.cache;
  const r = stats?.remote;
  return (
    <div className="viewer-dev">
      <video ref={videoRef} controls={false} playsInline style={{ width: '100%', maxHeight: '50vh', background: '#000' }} />
      <div className="controls">
        {!session ? (
          <button onClick={() => void start()} disabled={!connected || starting}>{starting ? 'Starting…' : 'Start watching'}</button>
        ) : (
          <>
            {/* Through sync like every control: a short rewind for both. */}
            <button onClick={() => watching?.together.session.seek(Math.max(0, watching.together.session.positionNow() - 5))}>Back 5 s</button>
            <button onClick={() => void leave()}>Stop watching (purges the cache)</button>
          </>
        )}
        <button onClick={() => void listAppStorage().then(setStorage)}>List storage</button>
      </div>
      {watching && <SyncPanel together={watching.together} peerName={peerName} durationSec={stats?.durationSec ?? 0} />}
      {error && <p className="error">{error}</p>}
      <table className="net-stats">
        <tbody>
          <tr><th>State</th><td>{state ? `${state.state}${state.reason ? ` (${state.reason})` : ''}` : '—'}{stats ? ` · ${clock(stats.movieTimeSec)} of ${clock(stats.durationSec)}` : ''}{status ? ` · ${status}` : ''}</td></tr>
          {c && <tr><th>Cache</th><td>{c.storage}{degraded ? ` (fell back: ${degraded})` : ''} · {(c.bytes / MiB).toFixed(1)} of {(c.capBytes / MiB).toFixed(0)} MiB · {c.windows} windows · {c.evictions} evicted · {c.hits} hits · {c.misses} misses · {c.skipped} skipped · opened: {c.cleanup.removed} crashed sessions removed, {c.cleanup.live} live left alone, {c.cleanup.invalidFiles} cut files dropped</td></tr>}
          {stats && <tr><th>Windows</th><td>{stats.source.fromCache} from the cache · {stats.source.fromHost} from the host · prefetch {stats.prefetch.started} started, {stats.prefetch.cancelled} cancelled, {stats.prefetch.failed} failed, {stats.prefetch.noRoom} no room, pending [{stats.prefetch.pending.join(', ')}]</td></tr>}
          {r && <tr><th>Link</th><td>{r.requested} asked · {r.received} received ({(r.bytesReceived / MiB).toFixed(1)} MiB) · {r.inFlight} on the link · {r.queued} queued · {r.resent} resent · {r.cancelled} cancelled · {r.errors} errors{r.lastError ? ` (last: ${r.lastError})` : ''}</td></tr>}
          {stats && stats.waits.length > 0 && (
            <tr><th>Recent waits</th><td>{stats.waits.slice(-8).reverse().map((w) => `${clock(w.atMovieSec)} ${Math.round(w.ms)} ms (${w.reason})`).join(' · ')}</td></tr>
          )}
          {storage && <tr><th>Storage</th><td>movie data entries: {storage.movieDataEntries} · OPFS [{storage.opfs?.join(', ') ?? 'n/a'}] · IndexedDB [{storage.indexedDB?.join(', ') ?? 'n/a'}] · caches [{storage.cacheStorage?.join(', ') ?? 'n/a'}] · localStorage [{storage.localStorage.join(', ')}] · sessionStorage [{storage.sessionStorage.join(', ')}]</td></tr>}
        </tbody>
      </table>
    </div>
  );
}
