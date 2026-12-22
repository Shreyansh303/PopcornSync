// The watching screen, as far as T21 goes: the bare picture in the one full-screen container, the
// press Chrome may ask for, and the states in which there is no picture. T22 draws the rest into
// `.player`, never onto the video.
import { useEffect, useRef, useState } from 'react';
import { formatTime } from '../../sync/notes.ts';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { t } from '../strings.ts';
import type { Choose } from './Marquee.tsx';

/** Keys that never stand for "go on". */
const NOT_A_PRESS = new Set(['Escape', 'Tab', 'Shift', 'Control', 'Alt', 'Meta', 'CapsLock']);

/** Out of a movie that can't go on, for both, from either laptop. */
const Leave = ({ night }: { night: Night }) => (
  <button type="button" className="btn btn--secondary" onClick={() => night.backToLobby()}>{t('watch.backToLobby')}</button>
);

export function WatchScreen({ night, snapshot: s, name, choose }: { night: Night; snapshot: NightSnapshot; name: string; choose: Choose }) {
  const player = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const video = night.parts().video as HTMLVideoElement | null;
  const [full, setFull] = useState(() => Boolean(document.fullscreenElement));
  /** Full screen is waiting for a press on this laptop. Never again once it has been there. */
  const [wanted, setWanted] = useState(false);

  useEffect(() => {
    const el = holder.current;
    if (!el || !video) return;
    el.append(video);
    return () => video.remove();
  }, [video]);

  // Full screen right away for the one who just pressed Start; the other's next press does it.
  useEffect(() => {
    const el = player.current!;
    if (!el.contains(document.activeElement)) el.focus();
    const go = () => el.requestFullscreen().then(() => setWanted(false), () => setWanted(true));
    if (night.getSnapshot().startedBy === 'you' && navigator.userActivation?.isActive) void go();
    else if (!document.fullscreenElement) setWanted(true);
    const onChange = () => {
      setFull(Boolean(document.fullscreenElement));
      if (document.fullscreenElement) setWanted(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement === el) void document.exitFullscreen().catch(() => {});
    };
  }, [night]);

  useEffect(() => {
    if (!wanted && !s.needPress) return;
    const press = (e: Event) => {
      if (e instanceof KeyboardEvent && (NOT_A_PRESS.has(e.key) || e.ctrlKey || e.metaKey || e.altKey)) return;
      night.pressed();
      // Asked for again on the next press if Chrome says no.
      if (wanted) void player.current?.requestFullscreen().then(() => setWanted(false), () => {});
    };
    document.addEventListener('keydown', press);
    document.addEventListener('pointerdown', press);
    return () => {
      document.removeEventListener('keydown', press);
      document.removeEventListener('pointerdown', press);
    };
  }, [night, wanted, s.needPress]);

  return (
    <div ref={player} className="player" tabIndex={-1}>
      <h1 id="lobby-h" className="sr-only">{s.movie?.title}</h1>
      <div ref={holder} className="player__video" />
      <div className="player__lines" role="status">
        {s.needPress ? <p className="player__line">{t('watch.pressToPlay')}</p>
          : wanted && !full && <p className="player__line">{t('watch.fullscreenHint')}</p>}
        {s.startedBy === 'them' && wanted && !full && <p className="player__line">{t('lobby.startedBy', { name })}</p>}
      </div>
      {s.needFile ? (
        <div className="state-card" role="alertdialog" aria-labelledby="file-h">
          <h2 id="file-h" className="mq">{t('file.title')}</h2>
          <p>{t('file.body', { time: formatTime(s.needFile.resumeSec) })}</p>
          {s.checking && <p>{t('lobby.checking')}</p>}
          {s.notice === 'wrongFile' && <p role="alert">{t('file.wrongFile', { filename: s.needFile.title })}</p>}
          {s.failure && <p role="alert">{t(`fail.${s.failure.reason}.body`)}</p>}
          {s.notice === 'noMovie' && <p role="alert">{t('lobby.noMovie')}</p>}
          <button type="button" className="btn btn--primary" autoFocus disabled={s.checking} onClick={choose.files}>{t('file.choose')}</button>
          <Leave night={night} />
        </div>
      ) : s.waitingForFile ? (
        <div className="state-card" role="status"><p>{t('file.viewer', { name, time: formatTime(s.waitingForFile.resumeSec) })}</p><Leave night={night} /></div>
      ) : s.stage === 'ended' ? (
        <div className="state-card">
          <button type="button" className="btn btn--primary" autoFocus onClick={() => night.backToLobby()}>{t('watch.backToLobby')}</button>
        </div>
      ) : s.playerError ? (
        <div className="state-card" role="alert"><p>{t('watch.playerError')}</p><Leave night={night} /></div>
      ) : !video && (
        <div className="state-card" role="status"><p>{t('watch.loading')}</p></div>
      )}
    </div>
  );
}
