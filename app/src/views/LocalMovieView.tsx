import { type ChangeEvent, type DragEvent, useCallback, useEffect, useRef, useState } from 'react';
import { BlobByteSource, HttpByteSource } from '../media/byteSource.ts';
import { LocalPlayer, type MovieSource, PlayerError } from '../media/localPlayer.ts';
import type { LocalProvider } from '../stream/localProvider.ts';
import { findSubtitle, isSrtName, moviesIn, movieKey, type Picked } from '../subs/files.ts';
import type { SubsSession } from '../subs/session.ts';
import { isTextField } from '../chat/keys.ts';
import { canPickFolder, fromDrop, fromFileList, pickFolder, srtBytes } from './pickFiles.ts';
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
  /** Told which movie is open and given the .srt found beside it. */
  subs?: SubsSession;
  /** The playing movie's provider (null when a new file starts), so the streaming panel can serve it. */
  onProvider?: (p: LocalProvider | null) => void;
  /** The player, once it has the stream header (null when a new file starts): the host's sync drives it. */
  onPlayer?: (p: LocalPlayer | null) => void;
  /** Set while watching together: seeks go here (through sync) and the element's own controls are off. */
  seekVia?: ((sec: number) => void) | null;
}

export function LocalMovieView({ subs, onProvider, onPlayer, seekVia }: LocalMovieViewProps = {}) {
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
  /** Several movies were picked or dropped: the person chooses. */
  const [choice, setChoice] = useState<Picked[] | null>(null);
  const folderInput = useRef<HTMLInputElement>(null);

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
    subs?.setMovie(movieKey(source.name, source.src.size));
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
  }, [subs, onProvider, onPlayer]);

  const play = async (movie: Picked, files: Picked[]) => {
    setChoice(null);
    sourceRef.current = { name: movie.name, src: new BlobByteSource(movie.file), via: 'file input' };
    void start(sourceRef.current); // tells subs which movie, before anything else
    const srt = findSubtitle(movie, files, navigator.language);
    if (srt) await subs?.found(srt.name, await srtBytes(srt.file), movieKey(movie.name, movie.file.size));
  };

  /** What was picked or dropped: a movie and what is beside it, or subtitles alone. */
  const onFiles = async (files: Picked[]) => {
    setChoice(null);
    const movies = moviesIn(files);
    if (movies.length > 1) return setChoice(files);
    const srts = files.filter((f) => isSrtName(f.name));
    // Nothing else is tried as a movie: that would stop the one playing and drop its subtitles for both.
    if (movies[0]) return play(movies[0], files);
    if (srts.length === 1) await subs?.add(srts[0]!.name, await srtBytes(srts[0]!.file));
    else if (files.length) setStatus('No movie found there.');
  };

  const onFile = (e: ChangeEvent<HTMLInputElement>) => {
    const files = fromFileList(e.target.files ?? []);
    e.target.value = ''; // so the same choice can be made again
    e.target.blur(); // the keys go back to the movie
    if (files.length) void onFiles(files);
  };

  const onFolder = async () => {
    if (!canPickFolder()) return folderInput.current?.click();
    try {
      const files = await pickFolder();
      if (files) await onFiles(files);
    } catch (e) {
      setStatus(`That folder could not be read: ${(e as Error).message}`);
    }
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault();
    void fromDrop(e.dataTransfer).then(onFiles, (err: Error) => setStatus(`Those files could not be read: ${err.message}`));
  };

  const onTestMovie = async () => {
    try {
      const src = await HttpByteSource.open(testMovieUrl!);
      sourceRef.current = { name: testMovieUrl!, src, via: 'http range (test hook)' };
      void start(sourceRef.current);
      // The test hook's subtitles, if the server has any.
      const res = await fetch(new URL('/__subs', new URL(testMovieUrl!, location.href)));
      if (res.status === 200) await subs?.found('subtitles.srt', new Uint8Array(await res.arrayBuffer()), movieKey(testMovieUrl!, src.size));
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
      if (isTextField(e.target)) return;
      if (e.key === 'f' || e.key === 'F') toggleFullscreen();
    };
    // A file dropped beside the drop area would make Chrome open it and leave the page.
    const keepPage = (e: globalThis.DragEvent) => {
      const onInput = (e.target as HTMLInputElement | null)?.type === 'file';
      if (e.dataTransfer?.types.includes('Files') && !onInput) e.preventDefault();
    };
    window.addEventListener('dragover', keepPage);
    window.addEventListener('drop', keepPage);
    document.addEventListener('fullscreenchange', onFs);
    document.addEventListener('keydown', onKey);
    return () => {
      clearInterval(timer);
      window.removeEventListener('dragover', keepPage);
      window.removeEventListener('drop', keepPage);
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
    <section className="local-movie" onDragOver={(e) => e.preventDefault()} onDrop={onDrop}>
      <header>
        <h2>Play a local movie</h2>
        <p className="muted">
          Plays a local MKV (HEVC + E-AC-3) in the browser: video copied untouched into fragmented MP4, audio converted to AAC with
          ffmpeg.wasm, fed to Media Source Extensions a few seconds at a time. Nothing is uploaded.
        </p>
      </header>

      <section className="controls">
        <label className="file">
          Movie file <input type="file" accept=".mkv,video/x-matroska,.srt" multiple onChange={onFile} />
        </label>
        <button onClick={() => void onFolder()}>Choose a folder</button>
        <input
          ref={folderInput}
          className="folder-input"
          type="file"
          hidden
          {...{ webkitdirectory: '' }}
          onChange={onFile}
        />
        <span className="muted">Or drop it here. A folder works too: PopcornSync finds the movie and any subtitles (.srt) next to it.</span>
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

      {choice && (
        <div className="controls movie-choice">
          <span>Which movie?</span>
          {moviesIn(choice).map((m) => (
            <button key={`${m.dir}/${m.name}`} onClick={() => void play(m, choice)}>{m.name}</button>
          ))}
        </div>
      )}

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

