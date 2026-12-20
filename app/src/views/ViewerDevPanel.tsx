import { useEffect, useRef, useState } from 'react';
import type { Room } from '../net/index.ts';
import type { PlayerStateInfo } from '../stream/player.ts';
import { ViewerSession, type ViewerStats } from '../viewer/session.ts';
import { type StorageReport, listAppStorage } from '../viewer/storageCheck.ts';

// Plain viewer dev UI (no design work): plays the host's movie through the room and the viewer cache.

const MiB = 1024 * 1024;

const clock = (s: number) => {
  const t = Math.max(0, Math.floor(s));
  return `${Math.floor(t / 3600)}:${String(Math.floor(t / 60) % 60).padStart(2, '0')}:${String(t % 60).padStart(2, '0')}`;
};

/** "1:00:00", "60:00" or "3600" to seconds. */
const parseClock = (text: string) => text.split(':').reduce((acc, part) => acc * 60 + Number(part), 0);

export function ViewerDevPanel({ room, connected }: { room: Room; connected: boolean }) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const [session, setSession] = useState<ViewerSession | null>(null);
  const [starting, setStarting] = useState(false);
  const [state, setState] = useState<PlayerStateInfo | null>(null);
  const [status, setStatus] = useState('');
  const [stats, setStats] = useState<ViewerStats | null>(null);
  const [seekText, setSeekText] = useState('1:00:00');
  const [storage, setStorage] = useState<StorageReport | null>(null);
  const [degraded, setDegraded] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!session) return;
    (window as unknown as { popcornViewer?: ViewerSession }).popcornViewer = session;
    const tick = setInterval(() => setStats(session.stats()), 500);
    return () => {
      clearInterval(tick);
      void session.leave();
    };
  }, [session]);

  const start = async () => {
    if (!videoRef.current || session || starting) return;
    setStarting(true);
    setError(null);
    try {
      const ignoreHdr = new URLSearchParams(location.search).get('hdr') === 'ignore';
      setSession(await ViewerSession.start(room, videoRef.current, { ignoreHdr, onState: setState, onStatus: setStatus, onDegraded: setDegraded }));
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setStarting(false);
    }
  };

  const leave = async () => {
    const s = session;
    setSession(null);
    await s?.leave();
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
            <button onClick={() => session.play()}>Play</button>
            <button onClick={() => session.pause()}>Pause</button>
            <button onClick={() => session.seekTo(Math.max(0, (stats?.movieTimeSec ?? 0) - 5))}>Back 5 s</button>
            <label>Go to <input value={seekText} onChange={(e) => setSeekText(e.target.value)} size={8} aria-label="Go to time" /></label>
            <button onClick={() => session.seekTo(parseClock(seekText))}>Go</button>
            <button onClick={() => void leave()}>Stop watching (purges the cache)</button>
          </>
        )}
        <button onClick={() => void listAppStorage().then(setStorage)}>List storage</button>
      </div>
      {stats && stats.durationSec > 0 && (
        <input
          type="range"
          aria-label="Seek bar"
          min={0}
          max={Math.floor(stats.durationSec)}
          value={Math.floor(stats.movieTimeSec)}
          onChange={(e) => session?.seekTo(Number(e.target.value))}
          style={{ width: '100%' }}
        />
      )}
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
