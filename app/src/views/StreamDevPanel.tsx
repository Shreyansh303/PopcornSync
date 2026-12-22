import { type FormEvent, useCallback, useEffect, useRef, useState } from 'react';
import { installChatHook, startBrowserChat, withChat, type ChatSession } from '../chat/index.ts';
import type { LocalPlayer } from '../media/localPlayer.ts';
import { joinRoom, type Role, type Room, type RoomPhase } from '../net/index.ts';
import { HostStreamer, type StreamerStats } from '../stream/hostStreamer.ts';
import type { LocalProvider } from '../stream/localProvider.ts';
import { installSyncHook } from '../watch/hook.ts';
import { MediaPort } from '../watch/mediaPort.ts';
import { WATCH_EXTENSIONS } from '../watch/messages.ts';
import { WatchTogether, stateFromPort } from '../watch/together.ts';
import type { StreamHeader } from '../media/streamHeader.ts';
import type { ViewerSession } from '../viewer/session.ts';
import { installVoiceHook, leadSec, startBrowserVoice, upcomingBps, withVoice, type VoiceSession } from '../voice/index.ts';
import { withSubs, type SubsSession } from '../subs/index.ts';
import { ChatPanel } from './ChatPanel.tsx';
import { SubsPanel } from './SubsPanel.tsx';
import { SyncPanel } from './SyncPanel.tsx';
import { ViewerDevPanel } from './ViewerDevPanel.tsx';
import { VoicePanel } from './VoicePanel.tsx';

// Plain dev panel for streaming and watching together (no design work). Host: join as host; the movie
// played below (file or ?movie=/__movie) is served to the viewer from the same queue and cache, and
// the host's player follows sync (SyncPanel: the shared controls). Viewer: join as viewer and watch
// the host's movie in sync (ViewerDevPanel). Both: voice (VoicePanel), from joining until leaving;
// ?voice=0 leaves it out. Both: chat (ChatPanel), from joining until leaving. Subtitles (SubsPanel)
// work with or without a room, and are shared while in one.

const MiB = 1024 * 1024;

interface StreamDevPanelProps {
  provider: LocalProvider | null;
  subs: SubsSession;
  /** The host's player (with its stream header), driven by sync while in a room. */
  player?: LocalPlayer | null;
  /** Hands out where the movie view's own seeks should go (sync), or null. */
  onSeekVia?: (fn: ((sec: number) => void) | null) => void;
}

export function StreamDevPanel({ provider, subs, player = null, onSeekVia }: StreamDevPanelProps) {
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
  const [voice, setVoice] = useState<VoiceSession | null>(null);
  const [chat, setChat] = useState<ChatSession | null>(null);
  const [viewerVideo, setViewerVideo] = useState<HTMLVideoElement | null>(null);
  const onViewerVideo = useCallback((v: HTMLVideoElement | null) => setViewerVideo(v), []);
  /** Host: the movie's stream header and player, for what the movie needs (voice's floor on the movie's ceiling). */
  const movieHeader = useRef<StreamHeader | null>(null);
  const playerRef = useRef<LocalPlayer | null>(player);
  playerRef.current = player;
  /** Viewer: its session while watching, for its lead (sent to the host with voice's health report). */
  const viewerSession = useRef<ViewerSession | null>(null);
  const onViewerSession = useCallback((s: ViewerSession | null) => (viewerSession.current = s), []);

  useEffect(() => {
    if (!room) return;
    setPhase(room.phase);
    return room.events.on('status', setPhase);
  }, [room]);

  // Voice, from joining (a click: the browser may ask for the microphone) until leaving.
  useEffect(() => {
    if (!room || new URLSearchParams(location.search).get('voice') === '0') return;
    // Host: the larger of the file's average and the next minute's bit rate from where its player is.
    const movieNeedsBps = () => {
      const h = movieHeader.current;
      if (!h) return null;
      const p = playerRef.current;
      const pos = p ? Math.max(0, p.videoElement.currentTime - p.offsetSec) : 0;
      const need = Math.max(h.bitrate > 0 ? h.bitrate / 8 : 0, upcomingBps(h.windows, pos) ?? 0);
      return need > 0 ? need : null;
    };
    // Viewer: seconds of movie in its cache, in a row from its playhead.
    const viewerLead = () => {
      const s = viewerSession.current;
      const info = s?.source.info;
      if (!s || !info) return null;
      return leadSec(info.header.windows, s.stats().movieTimeSec, (i) => s.source.cached(i));
    };
    const v = startBrowserVoice({ room, movieNeedsBps, leadSec: viewerLead });
    if (!v) return;
    const unhook = installVoiceHook(v);
    void v.start();
    setVoice(v);
    return () => {
      unhook();
      v.dispose();
      setVoice(null);
    };
  }, [room]);

  // Subtitles are shared from joining until leaving.
  useEffect(() => (room ? subs.attach(room) : undefined), [room, subs]);

  /** This side's movie position, for the subtitles over its picture. */
  const subsPosition = () => {
    const p = room?.role === 'viewer' ? (viewerSession.current?.player ?? null) : playerRef.current;
    return p ? Math.max(0, p.videoElement.currentTime - p.offsetSec) : null;
  };

  // Chat, from joining until leaving. The passphrase only names (hashed) the history database.
  useEffect(() => {
    if (!room) return;
    const c = startBrowserChat({
      room,
      roomName: room.roomName,
      passphrase,
      // Both people in two tabs of one browser (?tabs=0): each needs a history of their own.
      apart: new URLSearchParams(location.search).get('tabs') === '0' ? room.role : undefined,
      position: () => {
        if (room.role === 'viewer') return viewerSession.current?.stats().movieTimeSec ?? null;
        const p = playerRef.current;
        return p ? Math.max(0, p.videoElement.currentTime - p.offsetSec) : null;
      },
    });
    const unhook = installChatHook(c);
    setChat(c);
    return () => {
      unhook();
      c.dispose();
      setChat(null);
    };
    // The passphrase field is gone while in a room.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [room]);

  // The other person's name (voice's labels), on both sides.
  useEffect(() => {
    if (!room) return;
    const tick = setInterval(() => {
      const n = room.stats().peer?.name;
      if (n) setPeerName(n);
    }, 1000);
    return () => clearInterval(tick);
  }, [room]);

  // Voice: the movie's element gets the movie volume and the output device.
  const movieVideo = (room?.role ?? 'host') === 'host' ? (player?.videoElement ?? null) : viewerVideo;
  useEffect(() => {
    voice?.setMovieElement(movieVideo);
  }, [voice, movieVideo]);

  // Host: the movie's stream header (its bit rate and window sizes: what the movie needs).
  useEffect(() => {
    movieHeader.current = null;
    if (!provider) return;
    let live = true;
    void provider.header().then(
      (info) => {
        if (live) movieHeader.current = info.header;
      },
      () => {},
    );
    return () => {
      live = false;
    };
  }, [provider]);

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
    setRoom(joinRoom(roomName, passphrase, name, { role, tabs, extensions: withSubs(withChat(withVoice(WATCH_EXTENSIONS))) }));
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
      {voice && <VoicePanel session={voice} peerName={peerName} />}
      <SubsPanel session={subs} peerName={peerName} shared={Boolean(room)} video={movieVideo} position={subsPosition} />
      {/* Not while another tab has the room: that tab has the chat. */}
      {chat && phase !== 'elsewhere' && phase !== 'left' && <ChatPanel session={chat} peerName={peerName} video={movieVideo} />}
      {room && role === 'viewer' && <ViewerDevPanel room={room} connected={phase === 'connected'} onVideo={onViewerVideo} onSession={onViewerSession} />}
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
