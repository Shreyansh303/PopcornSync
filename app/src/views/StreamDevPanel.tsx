import { type FormEvent, useEffect, useRef, useState } from 'react';
import { joinRoom, type Role, type Room, type RoomPhase } from '../net/index.ts';
import { HostStreamer, type StreamerStats } from '../stream/hostStreamer.ts';
import type { LocalProvider } from '../stream/localProvider.ts';
import { StubFetcher, checkWindow } from '../stream/viewerStub.ts';

// Plain dev panel for streaming (no design work). Host: join as host; the movie played below (file
// or ?movie=/__movie) is served to the viewer from the same queue and cache. Viewer: join as viewer,
// fetch the header, then fetch windows by number (no playback yet).

const MiB = 1024 * 1024;

interface FetchRow {
  at: string;
  what: string;
  bytes: number | null;
  ms: number | null;
  result: string;
}

export function StreamDevPanel({ provider }: { provider: LocalProvider | null }) {
  const [roomName, setRoomName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('host');
  const [room, setRoom] = useState<Room | null>(null);
  const [phase, setPhase] = useState<RoomPhase | null>(null);
  const [stats, setStats] = useState<StreamerStats | null>(null);
  const [rows, setRows] = useState<FetchRow[]>([]);
  const [indexText, setIndexText] = useState('100');
  const fetcherRef = useRef<StubFetcher | null>(null);
  const [windowCount, setWindowCount] = useState<number | null>(null);

  const addRow = (r: Omit<FetchRow, 'at'>) => setRows((x) => [{ at: new Date().toLocaleTimeString(), ...r }, ...x].slice(0, 30));

  useEffect(() => {
    if (!room) return;
    setPhase(room.phase);
    return room.events.on('status', setPhase);
  }, [room]);

  // Host: serve from the player's provider while both exist.
  useEffect(() => {
    if (!room || role !== 'host' || !provider) return;
    const streamer = new HostStreamer(room, provider);
    (window as unknown as { popcornStreamer?: HostStreamer }).popcornStreamer = streamer;
    const tick = setInterval(() => setStats(streamer.stats()), 1000);
    setStats(streamer.stats());
    return () => {
      clearInterval(tick);
      streamer.stop();
    };
  }, [room, role, provider]);

  // Viewer: the stub fetcher.
  useEffect(() => {
    if (!room || role !== 'viewer') return;
    const f = new StubFetcher(room);
    fetcherRef.current = f;
    return () => {
      f.dispose();
      fetcherRef.current = null;
    };
  }, [room, role]);

  const join = (e: FormEvent) => {
    e.preventDefault();
    // ?tabs=0 turns off the one-tab-per-room rule (host and viewer in two tabs of one browser).
    const tabs = new URLSearchParams(location.search).get('tabs') === '0' ? null : undefined;
    setRoom(joinRoom(roomName, passphrase, name, { role, tabs }));
  };

  const leave = () => {
    void room?.leave();
    setRoom(null);
    setPhase(null);
    setStats(null);
  };

  const fetchHeader = async () => {
    const f = fetcherRef.current;
    if (!f) return;
    try {
      const got = await f.fetchHeader();
      const h = got.value.header;
      setWindowCount(h.windows.length);
      addRow({ what: 'header', bytes: got.bytes, ms: got.ms, result: `stream ${got.value.streamId} · ${h.windows.length} windows · ${(h.durationSec / 60).toFixed(1)} min · ${h.videoCodec} ${h.width}x${h.height} · ${h.audioCodec}` });
    } catch (e) {
      addRow({ what: 'header', bytes: null, ms: null, result: `failed: ${(e as Error).message}` });
    }
  };

  const fetchWindow = async (index: number) => {
    const f = fetcherRef.current;
    if (!f) return;
    if (!f.header) return addRow({ what: `window ${index}`, bytes: null, ms: null, result: 'fetch the header first' });
    try {
      const got = await f.fetchWindow(index);
      const problems = checkWindow(f.header.header, got.value);
      const w = got.value.window;
      addRow({
        what: `window ${index}`,
        bytes: got.bytes,
        ms: got.ms,
        result: `${problems.length ? `PROBLEMS: ${problems.join('; ')}` : 'decodes, times match the header'} · ${(w.start - f.header.header.offsetSec).toFixed(3)}–${(w.end - f.header.header.offsetSec).toFixed(3)} s · ${w.audioChunks.length} audio chunks`,
      });
    } catch (e) {
      addRow({ what: `window ${index}`, bytes: null, ms: null, result: `failed: ${(e as Error).message}` });
    }
  };

  const p = stats?.provider;
  return (
    <section className="net-dev stream-dev">
      <h2>Streaming (dev panel)</h2>
      {!room ? (
        <form className="controls" onSubmit={join} autoComplete="off">
          <label>Room <input value={roomName} onChange={(e) => setRoomName(e.target.value)} required /></label>
          <label>Passphrase <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} required /></label>
          <label>Name <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required /></label>
          <label>Role <select value={role} onChange={(e) => setRole(e.target.value as Role)}><option value="host">host</option><option value="viewer">viewer (stub)</option></select></label>
          <button type="submit">Join</button>
        </form>
      ) : (
        <div className="controls">
          <button onClick={leave}>Leave</button>
          {phase === 'elsewhere' && <button onClick={() => void room.useThisTab()}>Use this tab</button>}
          <span>Status: {phase ?? '…'} · {role}</span>
          {role === 'viewer' && (
            <>
              <button onClick={() => void fetchHeader()} disabled={phase !== 'connected'}>Fetch header</button>
              <label>Window <input value={indexText} onChange={(e) => setIndexText(e.target.value)} size={6} aria-label="Window number" /></label>
              <button onClick={() => void fetchWindow(Number(indexText))} disabled={phase !== 'connected'}>Fetch window</button>
              {windowCount !== null && <button onClick={() => void fetchWindow(windowCount - 1)} disabled={phase !== 'connected'}>Fetch the last window ({windowCount - 1})</button>}
            </>
          )}
        </div>
      )}
      {room && role === 'host' && !provider && <p className="muted">Play a movie below (file or test movie): the viewer is served from it.</p>}
      {stats && (
        <table className="net-stats">
          <tbody>
            <tr><th>Served</th><td>{stats.windowsServed} windows · {stats.headersServed} headers · {(stats.bytesServed / MiB).toFixed(1)} MiB · {stats.answering} being answered · {stats.cancelled} cancelled</td></tr>
            <tr><th>Errors</th><td>{stats.requestErrors}{stats.lastError ? ` (last: ${stats.lastError})` : ''}</td></tr>
            {p && <tr><th>Production</th><td>{p.produced} produced · {p.realtime === null ? '…' : `${p.realtime.toFixed(1)}x realtime`} · queue {p.queueLength}{p.producing !== null ? ` · producing ${p.producing}` : ''} · {p.cancelled} dropped before production · {p.failures} failed</td></tr>}
            {p && <tr><th>Cache</th><td>{p.cacheHits} hits · {p.joined} joined · {p.cacheEntries} windows · {(p.cacheBytes / MiB).toFixed(0)} of {(p.cacheLimitBytes / MiB).toFixed(0)} MiB · {p.cacheEvictions} evicted · {p.prerollReads} jumps (previous window read again for audio)</td></tr>}
          </tbody>
        </table>
      )}
      {rows.length > 0 && (
        <table className="net-stats">
          <tbody>
            {rows.map((r, i) => (
              <tr key={i}><th>{r.at} {r.what}</th><td>{r.bytes === null ? '' : `${(r.bytes / MiB).toFixed(2)} MiB in ${Math.round(r.ms!)} ms · `}{r.result}</td></tr>
            ))}
          </tbody>
        </table>
      )}
    </section>
  );
}
