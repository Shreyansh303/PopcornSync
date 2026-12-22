import { type ChangeEvent, Fragment, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { realClock } from '../net/channel.ts';
import { languageName } from '../subs/files.ts';
import { cueText, installSubsHook } from '../subs/hook.ts';
import { Holder, STEP_MS, subsKeyAction } from '../subs/keys.ts';
import { NoteBoard, type ShownSubsNote } from '../subs/notes.ts';
import type { SubsSession } from '../subs/session.ts';
import { loadSettings, saveSettings, SIZE_FRACTION, SIZE_NAMES, type SubsSettings, type SubsSize } from '../subs/settings.ts';
import type { Cue } from '../subs/srt.ts';
import { useFullscreenHost } from './ChatPanel.tsx';
import { srtBytes } from './pickFiles.ts';

// Plain dev UI for subtitles (no design work), in the words of docs/design/microcopy.md: the layer over
// the picture, add / change / remove, on or off (C), timing ([ and ]), size, dark box and the notes.
// Every text is rendered as text.

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

/** The picture's rectangle in the window (letterboxed inside the video element). */
function usePicture(video: HTMLVideoElement | null, fullscreen: Element | null) {
  const [rect, setRect] = useState<{ left: number; top: number; width: number; height: number } | null>(null);
  useEffect(() => {
    if (!video) return setRect(null);
    const place = () => {
      const r = video.getBoundingClientRect();
      if (!r.height) return setRect(null);
      const shape = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : r.width / r.height;
      const width = Math.min(r.width, r.height * shape);
      const height = Math.min(r.height, r.width / shape);
      const left = r.left + (r.width - width) / 2;
      const top = r.top + (r.height - height) / 2;
      setRect((p) => (p && p.left === left && p.top === top && p.width === width && p.height === height ? p : { left, top, width, height }));
    };
    place();
    const tick = setInterval(place, 250);
    const events = ['scroll', 'resize'] as const;
    events.forEach((e) => window.addEventListener(e, place, { passive: true }));
    video.addEventListener('loadedmetadata', place);
    return () => {
      clearInterval(tick);
      events.forEach((e) => window.removeEventListener(e, place));
      video.removeEventListener('loadedmetadata', place);
    };
  }, [video, fullscreen]);
  return rect;
}

/** The cues at this side's movie position, checked every frame: right after seeks, pauses and retiming. */
function useCues(session: SubsSession, video: HTMLVideoElement | null, position: () => number | null, on: boolean): Cue[] {
  const [cues, setCues] = useState<Cue[]>([]);
  const at = useRef(position);
  at.current = position;
  useEffect(() => {
    let shown: Cue[] = [];
    let frame = 0;
    const update = () => {
      const t = video && on ? at.current() : null;
      const next = t === null ? [] : session.cuesAt(t);
      if (next.length !== shown.length || next.some((c, i) => c !== shown[i])) setCues((shown = next));
      frame = requestAnimationFrame(update);
    };
    setCues(shown);
    update();
    return () => cancelAnimationFrame(frame);
  }, [session, video, on]);
  return cues;
}

const seconds = (ms: number) => (Math.abs(ms) / 1000).toFixed(1);
const signed = (ms: number) => `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${seconds(ms)} s`;

interface SubsPanelProps {
  session: SubsSession;
  peerName: string;
  /** In a room: whether to say who else has the file and the timing. */
  shared: boolean;
  video: HTMLVideoElement | null;
  /** This side's movie position in seconds, or null while there is none. */
  position: () => number | null;
}

export function SubsPanel({ session, peerName, shared, video, position }: SubsPanelProps) {
  const [, setVersion] = useState(0);
  const [settings, setSettings] = useState<SubsSettings>(() => loadSettings(storage()));
  const [note, setNote] = useState<ShownSubsNote | null>(null);
  const [preview, setPreview] = useState<HTMLVideoElement | null>(null);
  const fullscreen = useFullscreenHost();
  const byPointer = useRef(false);
  const over = preview ?? video;
  const picture = usePicture(over, fullscreen);
  const cues = useCues(session, over, preview ? () => preview.currentTime : position, settings.on);
  const peer = useRef(peerName);
  peer.current = peerName;
  const onScreen = useRef<string[]>([]);
  onScreen.current = picture ? cues.map(cueText) : [];
  const settingsNow = useRef(settings);
  settingsNow.current = settings;

  const change = (patch: Partial<SubsSettings>) => {
    const next = { ...settingsNow.current, ...patch };
    settingsNow.current = next;
    saveSettings(storage(), next);
    setSettings(next);
  };

  useEffect(() => {
    const board = new NoteBoard(realClock, () => peer.current, setNote);
    const offs = [session.events.on('change', () => setVersion((v) => v + 1)), session.events.on('note', (n) => board.add(n))];
    setVersion((v) => v + 1);
    const unhook = installSubsHook(session, {
      onScreen: () => onScreen.current,
      settings: () => ({ ...settingsNow.current }),
      preview: (on) => setPreview(on ? document.querySelector('video') : null),
    });
    return () => {
      offs.forEach((off) => off());
      unhook();
      board.dispose();
    };
  }, [session]);

  useEffect(() => {
    const holder = new Holder(realClock, () => session.releaseTiming());
    const onDown = (e: KeyboardEvent) => {
      const action = subsKeyAction(e, document.querySelector('[role="alertdialog"]') !== null);
      // Any other key ends a hold: with Shift or Cmd down, the held key's own release can go missing.
      if (!e.repeat) holder.up();
      if (!action) return;
      e.preventDefault();
      if (action === 'toggle') change({ on: !settingsNow.current.on });
      else if (!e.repeat) {
        holder.down(e.key, () => {
          session.holdTiming(); // the first step, too
          session.nudge(action === 'later' ? STEP_MS : -STEP_MS);
        });
      }
    };
    const onUp = () => holder.up();
    window.addEventListener('keydown', onDown);
    window.addEventListener('keyup', onUp);
    window.addEventListener('blur', onUp);
    return () => {
      holder.up();
      window.removeEventListener('keydown', onDown);
      window.removeEventListener('keyup', onUp);
      window.removeEventListener('blur', onUp);
    };
  }, [session]);

  const view = session.view();
  const file = view.file;
  const language = languageName(file?.language ?? null);
  const label = !file
    ? 'No subtitles. Add a .srt file in Settings.'
    : `Subtitles${language ? `: ${language}` : ''} (.srt)${file.found && file.from === 'you' ? ', found next to the movie' : ''}`;
  const offset = view.offsetMs;

  // After a click on a size or the dark box, the focus goes back to the page: with it on an <input>, Space,
  // M and the arrows would not reach the movie. Someone using the keyboard keeps the focus.
  const giveBackKeys = () => {
    const el = document.activeElement;
    if (byPointer.current && el instanceof HTMLInputElement && (el.type === 'radio' || el.type === 'checkbox')) el.blur();
  };

  const onFile = async (e: ChangeEvent<HTMLInputElement>) => {
    const input = e.target;
    const picked = input.files?.[0];
    if (!picked) return;
    input.value = ''; // so the same file can be chosen again
    input.blur();
    await session.add(picked.name, await srtBytes(picked));
  };

  // In full screen only what is inside that element shows.
  const layer = (
    <>
      {picture && cues.length > 0 && (
        <div className="subs-layer" style={picture}>
          <div className="subs-lines" style={{ bottom: picture.height * 0.03, fontSize: picture.height * SIZE_FRACTION[settings.size] }}>
            {cues.map((c, i) => (
              <p key={`${c.start}-${c.end}-${i}`}>
                <span className={settings.box ? 'boxed' : undefined}>
                  {c.spans.map((s, j) => {
                    let el = <Fragment key={j}>{s.text}</Fragment>;
                    if (s.u) el = <u key={j}>{el}</u>;
                    if (s.b) el = <b key={j}>{el}</b>;
                    if (s.i) el = <i key={j}>{el}</i>;
                    return el;
                  })}
                </span>
              </p>
            ))}
          </div>
        </div>
      )}
      <div className="subs-note" role="status">{note && <span key={note.id}>{note.text}</span>}</div>
    </>
  );

  return (
    <div className="subs-panel" onPointerDown={() => (byPointer.current = true)} onKeyDown={() => (byPointer.current = false)} onClick={giveBackKeys}>
      <h3>Subtitles</h3>
      {fullscreen ? createPortal(layer, fullscreen) : layer}
      <div className="controls">
        <button onClick={() => change({ on: !settings.on })} aria-pressed={settings.on}>Subtitles (C)</button>
        <span className="subs-label">{label}</span>
      </div>
      {view.problem && <p role="alert">{view.problem}</p>}
      {file && !file.ready && !view.problem && <p className="muted">Getting the subtitles… {Math.floor((100 * file.received) / Math.max(1, file.size))}%</p>}
      <div className="controls">
        {shared && file && <span>Subtitles file, shared with {peerName}: <span className="subs-name">{file.name}</span></span>}
        <label className="subs-add">
          {file ? 'Change' : 'Add a subtitles file (.srt)'} <input type="file" accept=".srt" onChange={(e) => void onFile(e)} />
        </label>
        {file && <button onClick={() => session.remove()}>Remove</button>}
      </div>
      {shared && file?.ready && (
        <p className="muted subs-added">
          Added by {file.from === 'you' ? 'you' : peerName}. {file.from === 'you' ? `${peerName}’s` : 'Your'} laptop got a copy.
        </p>
      )}
      {file && (
        <>
          <div className="controls" role="group" aria-label={shared ? `Subtitle timing, shared with ${peerName}` : 'Subtitle timing'}>
            <span>{shared ? `Timing, shared with ${peerName}` : 'Subtitle timing'}</span>
            <button onClick={() => session.nudge(-STEP_MS)} aria-label="Show subtitles earlier, [">−0.1 s</button>
            <strong className="subs-offset">{signed(offset)}</strong>
            <button onClick={() => session.nudge(STEP_MS)} aria-label="Show subtitles later, ]">+0.1 s</button>
            <button onClick={() => session.resetTiming()} disabled={offset === 0}>Reset</button>
            <span className="muted">{offset === 0 ? 'As the file says' : `Showing ${seconds(offset)} s ${offset > 0 ? 'later' : 'earlier'}`}</span>
          </div>
          <p className="muted">{shared ? `${peerName} sees the same timing. ` : ''}Shortcut: [ and ]</p>
        </>
      )}
      <div className="controls" role="radiogroup" aria-label="Size, just for you">
        <span>Size, just for you</span>
        {(Object.keys(SIZE_NAMES) as SubsSize[]).map((s) => (
          <label key={s}><input type="radio" name="subs-size" checked={settings.size === s} onChange={() => change({ size: s })} /> {SIZE_NAMES[s]}</label>
        ))}
        <label><input type="checkbox" checked={settings.box} onChange={(e) => change({ box: e.target.checked })} /> Dark box behind subtitles</label>
        <span className="muted">Easier to read over bright scenes.</span>
      </div>
    </div>
  );
}
