import { type ChangeEvent, useCallback, useEffect, useRef, useState } from 'react';
import { BlobByteSource, HttpByteSource } from './lib/byteSource.ts';
import { type MovieSource, MsePlayer, PATH_NAME, PlayerError } from './player/msePlayer.ts';

/** ?movie=/__movie (test hook): play a file the dev/preview server exposes, see scripts/local-movie-plugin.mjs. */
const testMovieUrl = new URLSearchParams(location.search).get('movie');

interface Toast {
  id: number;
  text: string;
}

// The report is plain JSON built by MsePlayer.report(); the panel only reads it.
type Report = Record<string, any>;

const fmtTime = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

/** "1:02:03", "62:03" or "3723" -> seconds. */
const parseTime = (text: string): number | null => {
  const parts = text.trim().split(':').map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
};

const mb = (n: number | null | undefined) => (typeof n === 'number' ? `${(n / 1e6).toFixed(1)} MB` : 'n/a');
const yesNo = (b: unknown) => (b === true ? 'yes' : b === false ? 'no' : 'n/a');

let toastId = 0;

export function App() {
  const stageRef = useRef<HTMLDivElement>(null);
  const videoRef = useRef<HTMLVideoElement>(null);
  const playerRef = useRef<MsePlayer | null>(null);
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
    setError(null);
    setReport(null);
    const startedAt = performance.now();
    const player = new MsePlayer(
      videoRef.current!,
      source,
      {
        onStatus: setStatus,
        onError: (e) => {
          setError(e);
          setStatus('Stopped.');
        },
      },
      startedAt,
    );
    playerRef.current = player;
    // Handle for automated checks from the console (read-only use: report(), seekTo()).
    (window as unknown as { popcornPlayer?: MsePlayer }).popcornPlayer = player;
    try {
      await player.start({ ignoreHdr });
    } catch (e) {
      player.dispose();
      if (playerRef.current !== player) return; // another file was picked meanwhile
      setError(e instanceof PlayerError ? e : new PlayerError('playback', (e as Error)?.message ?? String(e)));
      setStatus('Stopped.');
    }
    setReport(player.report());
  }, []);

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
    playerRef.current?.seekTo(sec);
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
    <main>
      <header>
        <h1>PopcornSync player spike</h1>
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
        <video ref={videoRef} controls controlsList="nofullscreen" playsInline disablePictureInPicture />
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
    </main>
  );
}

function Diagnostics({ report: r, onReset }: { report: Report | null; onReset: () => void }) {
  if (!r) return <section className="diag"><h2>Diagnostics</h2><p className="muted">Load a file. Path: {PATH_NAME}.</p></section>;
  const s = r.support;
  const w = r.windows;
  const p = r.playback;
  const dec = (d: Report | null | undefined) => (d ? `supported ${yesNo(d.supported)}, smooth ${yesNo(d.smooth)}, power efficient ${yesNo(d.powerEfficient)}${d.error ? ` (${d.error})` : ''}` : 'n/a');
  return (
    <section className="diag">
      <h2>
        Diagnostics <button onClick={onReset}>Reset frame and stall counters</button>
      </h2>
      <table>
        <tbody>
          <tr><th>Path</th><td>{r.path}</td></tr>
          {r.codecs && <tr><th>Codec strings</th><td>{r.codecs.video} · {r.codecs.audio}</td></tr>}
          {s && (
            <>
              <tr><th>isTypeSupported</th><td>{Object.entries(s.isTypeSupported).map(([k, v]) => `${k} → ${yesNo(v)}`).join('  |  ')}</td></tr>
              <tr><th>decodingInfo, HDR10</th><td>{dec(s.decodingHdr)}</td></tr>
              <tr><th>decodingInfo, no HDR fields</th><td>{dec(s.decodingSdr)}</td></tr>
              <tr><th>Display</th><td>dynamic-range high {yesNo(s.display.dynamicRangeHigh)}, video-dynamic-range high {yesNo(s.display.videoDynamicRangeHigh)}, rec2020 {yesNo(s.display.gamutRec2020)}, p3 {yesNo(s.display.gamutP3)}</td></tr>
            </>
          )}
          {r.movie && <tr><th>Movie</th><td>{r.movie.video}; {r.movie.audioIn} → {r.movie.audioOut}; colour {JSON.stringify(r.movie.colour)}; mastering {r.movie.masteringDisplay ? `${r.movie.masteringDisplay.maxLuminance} / ${r.movie.masteringDisplay.minLuminance} cd/m²` : 'none'}; CLL {r.movie.contentLightLevel ? `${r.movie.contentLightLevel.maxCLL}/${r.movie.contentLightLevel.maxFALL}` : 'none'}</td></tr>}
          <tr><th>Startup</th><td>header+index {r.startup.headerAndIndexMs} ms · ffmpeg load {r.startup.ffmpegLoadMs.join(', ')} ms · first frame {r.startup.firstFrameMs ?? '…'} ms · playing {r.startup.selectToPlayingMs ?? '…'} ms after picking the file</td></tr>
          <tr><th>Windows</th><td>{w.produced} produced · avg {w.avgProduceMs ?? '…'} ms each · realtime factor {w.avgRealtimeFactor ?? '…'}x (audio alone {w.audioRealtimeFactor ?? '…'}x) · {w.ffmpegEncodes} ffmpeg runs, {w.ffmpegFailures} failures ({w.ffmpegTimeouts} timeouts), {w.ffmpegWorkersStarted} workers started ({w.ffmpegRecycles} planned recycles) · DTS delay raised {w.dtsDelayIncreases}x</td></tr>
          <tr><th>Playback quality</th><td>dropped {p.droppedFrames} / {p.totalFrames} frames ({p.droppedPct}%) · stalls {p.stalls.length}{p.stalls.length ? ` (${p.stalls.map((x: Report) => `${x.ms} ms at ${fmtTime(x.atSec)}`).join(', ')})` : ''} · stalls while seeking {p.stallsDuringSeeks}</td></tr>
          <tr><th>Buffered (movie s)</th><td>video {JSON.stringify(p.buffered.video)} · audio {JSON.stringify(p.buffered.audio)}</td></tr>
          <tr><th>Memory</th><td>peak movie data in JS {mb(r.memory.peakMovieBytesInJs)} · video ahead in SourceBuffer {mb(r.memory.videoBytesAheadInSourceBuffer)} · JS heap {mb(r.memory.jsHeapUsedBytes)} · quota errors {r.memory.quotaExceededErrors}</td></tr>
          {r.errors.length > 0 && <tr><th>Errors</th><td>{r.errors.join(' | ')}</td></tr>}
        </tbody>
      </table>

      <h3>Seeks</h3>
      {r.seeks.length ? (
        <table className="grid">
          <thead><tr><th>from</th><th>to</th><th>in buffer</th><th>seeked (ms)</th><th>first frame (ms)</th><th>playing (ms)</th></tr></thead>
          <tbody>
            {r.seeks.map((x: Report, i: number) => (
              <tr key={i}><td>{fmtTime(x.fromSec)}</td><td>{fmtTime(x.toSec)}</td><td>{yesNo(x.buffered)}</td><td>{x.seekedMs ?? '…'}</td><td>{x.firstFrameMs ?? '…'}</td><td>{x.playingMs ?? '-'}</td></tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted">none yet</p>}

      <h3>Recent windows</h3>
      <table className="grid">
        <thead><tr><th>#</th><th>start</th><th>media s</th><th>MB</th><th>read+parse ms</th><th>mux ms</th><th>audio ms</th><th>append ms</th><th>produce ms</th><th>realtime</th></tr></thead>
        <tbody>
          {w.recent.map((x: Report) => (
            <tr key={x.index}><td>{x.index}</td><td>{fmtTime(x.startSec)}</td><td>{x.mediaSec}</td><td>{(x.bytes / 1e6).toFixed(1)}</td><td>{x.readMs}</td><td>{x.muxMs}</td><td>{x.audioMs}</td><td>{x.appendMs}</td><td>{x.produceMs}</td><td>{x.realtime}x</td></tr>
          ))}
        </tbody>
      </table>

      <details>
        <summary>Full report JSON</summary>
        <pre>{JSON.stringify(r, null, 2)}</pre>
      </details>
    </section>
  );
}
