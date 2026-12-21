import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { BlobByteSource, HttpByteSource } from '../media/byteSource.ts';
import { LocalPlayer, type MovieSource, PlayerError } from '../media/localPlayer.ts';
import type { LocalProvider } from '../stream/localProvider.ts';
import { Diagnostics, type Report, fmtTime } from './Diagnostics.tsx';

/** ?movie=/__movie (test hook): play a file the dev/preview server exposes, see scripts/local-movie-plugin.mjs. */
const testMovieUrl = new URLSearchParams(location.search).get('movie');

interface Toast {
  id: number;
  text: string;
}

/** "1:02:03", "62:03" or "3723" -> seconds. */
const parseTime = (text: string): number | null => {
  const parts = text.trim().split(':').map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
};

let toastId = 0;

interface LocalMovieViewProps {
  /** The playing movie's provider (null when a new file starts), so the streaming panel can serve it. */
  onProvider?: (p: LocalProvider | null) => void;
  /** The player, once it has the stream header (null when a new file starts): the host's sync drives it. */
  onPlayer?: (p: LocalPlayer | null) => void;
  /** Set while watching together: seeks go here (through sync) and the element's own controls are off. */
  seekVia?: ((sec: number) => void) | null;
}

export function LocalMovieView({ onProvider, onPlayer, seekVia }: LocalMovieViewProps = {}) {
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<LocalPlayer | null>(null);
  const sourceRef = useRef<MovieSource | null>(null);
  const [status, setStatus] = useState('Pick an .mkv file to start.');
  const [error, setError] = useState<PlayerError | null>(null);
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [showDiag, setShowDiag] = useState(true);
  const [report, setReport] = useState<Report | null>(null);
  const [fullscreen, setFullscreen] = useState(false);
  const [seekText, setSeekText] = useState('0:30:00');
  const [copyNote, setCopyNote] = useState('');
  const [fallbackJson, setFallbackJson] = useState('');

  const showMessage = useCallback((text = 'Test message: this text sits over the video and fades after 5 seconds.') => {
    const id = ++toastId;
    setToasts((t) => [...t, { id, text }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 5600);
  }, []);

  const toggleFullscreen = useCallback(() => {
    const stage = stageRef.current;
    if (!stage) return;
    if (document.fullscreenElement) void document.exitFullscreen();
    else void stage.requestFullscreen().catch((e) => setStatus(`Fullscreen refused: ${e}`));
  }, []);

  const start = useCallback(async (source: MovieSource, ignoreHdr = false) => {
    playerRef.current?.dispose();
    onProvider?.(null);
    onPlayer?.(null);
    setError(null);
    setReport(null);
    const startedAt = performance.now();
    const player = new LocalPlayer(
      videoRef.current!,
      source,
      {
        onStatus: setStatus,
        onError: (e) => {
          setError(e);
          setStatus('Stopped.');
        },
        onProvider: (p) => {
          if (playerRef.current !== player) return;
          onProvider?.(p);
          onPlayer?.(player);
        },
      },
      startedAt,
    );
    playerRef.current = player;
    // Handle for automated checks from the console (read-only use: report(), seekTo()).
    (window as unknown as { popcornPlayer?: LocalPlayer }).popcornPlayer = player;
    try {
      await player.start({ ignoreHdr });
    } catch (e) {
      player.dispose();
      if (playerRef.current !== player) return; // another file was picked meanwhile
      setError(e instanceof PlayerError ? e : new PlayerError('playback', (e as Error)?.message ?? String(e)));
      setStatus('Stopped.');
    }
    setReport(player.report());
  }, [onProvider, onPlayer]);

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    sourceRef.current = { name: file.name, src: new BlobByteSource(file), via: 'file input' };
    void start(sourceRef.current);
  };

  const onTestMovie = async () => {
    try {
      const src = await HttpByteSource.open(testMovieUrl!);
      sourceRef.current = { name: testMovieUrl!, src, via: 'http range (test hook)' };
      void start(sourceRef.current);
    } catch (e) {
      setStatus(`Test movie not available: ${(e as Error).message}`);
    }
  };

  useEffect(() => {
    const timer = setInterval(() => {
      const p = playerRef.current;
      if (p) setReport(p.report());
    }, 1000);
    const onFs = () => setFullscreen(document.fullscreenElement === stageRef.current);
    const onKey = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
      if (e.key === 'm' || e.key === 'M') showMessage();
      if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    };
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('keydown', onKey);
    return () => {
      clearInterval(timer);
      document.removeEventListener('fullscreenchange', onFs);
      document.removeEventListener('keydown', onKey);
      playerRef.current?.dispose();
    };
  }, [showMessage, toggleFullscreen]);

  const seek = (sec: number | null) => {
    if (sec === null) return setStatus('Could not read that time; use h:mm:ss.');
    if (seekVia) seekVia(sec);
    else playerRef.current?.seekTo(sec);
  };

  const copyReport = async () => {
    const text = JSON.stringify(playerRef.current?.report() ?? { note: 'no file loaded' }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      setCopyNote('Report copied to the clipboard.');
      setFallbackJson('');
    } catch {
      setCopyNote('Clipboard blocked: select the text below and copy it.');
      setFallbackJson(text);
    }
    setTimeout(() => setCopyNote(''), 4000);
  };

  const r = report;
  const playback = r?.playback;
  const duration = r?.movie?.durationSec ?? 0;

  return (
    <section className="local-movie">
      <header>
        <h2>Play a local movie</h2>
        <p className="muted">
          Plays a local MKV (HEVC + E-AC-3) in the browser: video copied untouched into fragmented MP4, audio converted to AAC with
          ffmpeg.wasm, fed to Media Source Extensions a few seconds at a time. Nothing is uploaded.
        </p>
      </header>

      <section className="controls">
        <label className="file">
          Movie file <input type="file" accept=".mkv,video/x-matroska" onChange={onFile} />
        </label>
        {testMovieUrl && <button onClick={() => void onTestMovie()}>Play test movie ({testMovieUrl})</button>}
        <button onClick={() => showMessage()}>Show test message</button>
        <button onClick={toggleFullscreen}>Fullscreen</button>
        <button onClick={() => seek(1800)}>Seek 0:30:00</button>
        <button onClick={() => seek(7200)}>Seek 2:00:00</button>
        <span className="seek">
          <input value={seekText} onChange={(e) => setSeekText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && seek(parseTime(seekText))} aria-label="Seek to time" size={8} />
          <button onClick={() => seek(parseTime(seekText))}>Seek</button>
        </span>
        <button onClick={() => setShowDiag((s) => !s)}>{showDiag ? 'Hide' : 'Show'} diagnostics</button>
        <button onClick={copyReport}>Copy report</button>
        <span className="muted">Keys: M message, F fullscreen</span>
      </section>

      <p className="status" role="status">
        {status}
        {playback && ` · ${fmtTime(playback.movieTimeSec)} / ${fmtTime(duration)} · ahead ${playback.bufferedAheadSec.video}s video, ${playback.bufferedAheadSec.audio}s audio`}
        {copyNote && ` · ${copyNote}`}
      </p>

      {error && (
        <div className="error" role="alert">
          <strong>{error.message}</strong>
          {error.detail && <p>{error.detail}</p>}
          {error.kind === 'hdr' && sourceRef.current && (
            <button onClick={() => void start(sourceRef.current!, true)}>Try anyway</button>
          )}
        </div>
      )}

      <div className={`stage${fullscreen ? ' is-fullscreen' : ''}`} ref={stageRef} onDoubleClick={toggleFullscreen}>
        <video ref={videoRef} controls={!seekVia} controlsList="nofullscreen" playsInline disablePictureInPicture />
        <div className="overlay" aria-live="polite">
          {toasts.map((t) => (
            <div key={t.id} className="toast">
              {t.text}
            </div>
          ))}
        </div>
        <div className="stage-buttons">
          <button onClick={() => showMessage()}>Test message</button>
          <button onClick={toggleFullscreen}>{fullscreen ? 'Exit fullscreen' : 'Fullscreen'}</button>
        </div>
      </div>

      {fallbackJson && <textarea className="fallback" readOnly value={fallbackJson} rows={10} onFocus={(e) => e.currentTarget.select()} />}

      {showDiag && <Diagnostics report={r} onReset={() => playerRef.current?.resetCounters()} />}
    </section>
  );
}

