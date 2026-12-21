import { type FormEvent, useEffect, useState } from 'react';
import type { LocalPlayer } from '../media/localPlayer.ts';
import { joinRoom, type Role, type Room, type RoomPhase } from '../net/index.ts';
import { HostStreamer, type StreamerStats } from '../stream/hostStreamer.ts';
import type { LocalProvider } from '../stream/localProvider.ts';
import { installSyncHook } from '../watch/hook.ts';
import { MediaPort } from '../watch/mediaPort.ts';
import { WATCH_EXTENSIONS } from '../watch/messages.ts';
import { WatchTogether, stateFromPort } from '../watch/together.ts';
import { SyncPanel } from './SyncPanel.tsx';
import { ViewerDevPanel } from './ViewerDevPanel.tsx';

// Plain dev panel for streaming and watching together (no design work). Host: join as host; the movie
// played below (file or ?movie=/__movie) is served to the viewer from the same queue and cache, and
// the host's player follows sync (SyncPanel: the shared controls). Viewer: join as viewer and watch
// the host's movie in sync (ViewerDevPanel).

const MiB = 1024 * 1024;

interface StreamDevPanelProps {
  provider: LocalProvider | null;
  /** The host's player (with its stream header), driven by sync while in a room. */
  player?: LocalPlayer | null;
  /** Hands out where the movie view's own seeks should go (sync), or null. */
  onSeekVia?: (fn: ((sec: number) => void) | null) => void;
}

export function StreamDevPanel({ provider, player = null, onSeekVia }: StreamDevPanelProps) {
  const [roomName, setRoomName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('host');
  const [room, setRoom] = useState<Room | null>(null);
  const [phase, setPhase] = useState<RoomPhase | null>(null);
  const [stats, setStats] = useState<StreamerStats | null>(null);
  const [together, setTogether] = useState<WatchTogether | null>(null);
  const [peerName, setPeerName] = useState('the viewer');
  const [syncNote, setSyncNote] = useState('');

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

  // Host: sync on the room drives the host's own player; its playback is the time base.
  useEffect(() => {
    if (!room || role !== 'host' || !player) return;
    const video = player.videoElement;
    player.autoplay = false; // sync decides when to play
    const port = new MediaPort(
      video,
      { offsetSec: () => player.offsetSec, durationSec: () => player.durationSec, seekTo: (sec) => player.seekTo(sec) },
      { onPlayRefused: () => setSyncNote('The browser blocked playback: click Play.') },
    );
    // Carry on with whatever the player is doing (it may already be playing alone).
    const t = new WatchTogether({ role: 'host', room, port, initial: stateFromPort(port, !video.paused, performance.now()) });
    const unhook = installSyncHook(t, () => room.stats().peer?.name ?? 'the viewer', room);
    setTogether(t);
    onSeekVia?.((sec) => t.session.seek(sec));
    const tick = setInterval(() => setPeerName(room.stats().peer?.name ?? 'the viewer'), 1000);
    return () => {
      clearInterval(tick);
      onSeekVia?.(null);
      unhook();
      t.dispose();
      port.dispose();
      player.autoplay = true; // without sync the player starts by itself again (if it has not started yet)
      setTogether(null);
    };
  }, [room, role, player, onSeekVia]);

  const join = (e: FormEvent) => {
    e.preventDefault();
    // ?tabs=0 turns off the one-tab-per-room rule (host and viewer in two tabs of one browser).
    const tabs = new URLSearchParams(location.search).get('tabs') === '0' ? null : undefined;
    setRoom(joinRoom(roomName, passphrase, name, { role, tabs, extensions: WATCH_EXTENSIONS }));
  };

  const leave = () => {
    void room?.leave();
    setRoom(null);
    setPhase(null);
    setStats(null);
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
          <label>Role <select value={role} onChange={(e) => setRole(e.target.value as Role)}><option value="host">host</option><option value="viewer">viewer</option></select></label>
          <button type="submit">Join</button>
        </form>
      ) : (
        <div className="controls">
          <button onClick={leave}>Leave</button>
          {phase === 'elsewhere' && <button onClick={() => void room.useThisTab()}>Use this tab</button>}
          <span>Status: {phase ?? '…'} · {role}</span>
        </div>
      )}
      {room && role === 'viewer' && <ViewerDevPanel room={room} connected={phase === 'connected'} />}
      {room && role === 'host' && !provider && <p className="muted">Play a movie below (file or test movie): the viewer is served from it.</p>}
      {together && (
        <>
          <SyncPanel together={together} peerName={peerName} durationSec={player?.durationSec ?? 0} />
          {syncNote && <p className="muted">{syncNote}</p>}
        </>
      )}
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
    </section>
  );
}
