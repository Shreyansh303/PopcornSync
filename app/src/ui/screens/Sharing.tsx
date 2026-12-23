// Sharing a screen, for the one who shares: the way in from the lobby, what is asked before Chrome's own
// window opens, and the lobby while the screen is on.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Reading, ScreenView } from '../../screen/session.ts';
import { RATES, scaleFor, SIZES, type Quality } from '../../screen/quality.ts';
import { Icon } from '../icons.tsx';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { Big, TicketName } from '../parts.tsx';
import { t } from '../strings.ts';
import { linesOf, pictureWords, useReading } from '../watch/live.ts';

export function QualityPick({ value, onChange, id }: { value: Quality; onChange: (q: Quality) => void; id: string }) {
  const row = <K extends keyof Quality>(key: K, label: string, options: readonly Quality[K][], word: (o: Quality[K]) => string) => (
    <div>
      <span className="quality__of" id={`${id}-${key}`}>{label}</span>
      <div className="segmented" role="radiogroup" aria-labelledby={`${id}-${key}`}>
        {options.map((o) => (
          <label key={o}>
            <input type="radio" name={`${id}-${key}`} value={o} checked={value[key] === o} onChange={() => onChange({ ...value, [key]: o })} />
            <span>{word(o)}</span>
          </label>
        ))}
      </div>
    </div>
  );
  return (
    <div className="quality">
      {row('size', t('share.size'), SIZES, (n) => t('share.lines', { n }))}
      {row('fps', t('share.fps'), RATES, (n) => t('share.rate', { n }))}
    </div>
  );
}

/** More than this screen has is no use: said, with what it has. */
function TooMuch({ q }: { q: Quality }) {
  const width = Math.round(screen.width * devicePixelRatio);
  const height = Math.round(screen.height * devicePixelRatio);
  const smaller = SIZES.filter((size) => size < q.size).at(-1);
  // Everything of it fits one step lower.
  if (!smaller || scaleFor({ ...q, size: smaller }, width, height) > 1.01) return null;
  return <p>{t('share.tooMuch', { width, height, size: smaller, asked: q.size })}</p>;
}

function ShareDialog({ night, view, name, onClose }: { night: Night; view: ScreenView; name: string; onClose: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const [quality, setQuality] = useState(view.quality);
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    d.querySelector<HTMLElement>('.btn--ink')!.focus();
    return () => d.close();
  }, []);
  const go = () => void night.screen?.start(quality).then((on) => on && onClose());
  return (
    <dialog ref={dialog} className="dialog dialog--share" aria-labelledby="share-h"
      onCancel={(e) => { e.preventDefault(); onClose(); }} onKeyDown={(e) => e.stopPropagation()}>
      <h2 id="share-h" className="dialog__title mq">{t('share.title')}</h2>
      <QualityPick id="ask" value={quality} onChange={setQuality} />
      <div className="dialog__hints">
        <p>{t('share.fpsHint')}</p>
        <TooMuch q={quality} />
      </div>
      <dl className="know">
        <div><dt>{t('share.soundAsk')}</dt><dd>{t('share.sound')}</dd></div>
        <div><dt>{t('share.blackAsk')}</dt><dd>{t('share.black', { name })}</dd></div>
      </dl>
      {view.problem && <p className="field__error" role="alert">{t(`share.${view.problem}`)}</p>}
      <div className="dialog__actions">
        <button type="button" className="btn btn--ink-outline" onClick={onClose}>{t('share.cancel')}</button>
        <button type="button" className="btn btn--ink" disabled={view.picking} onClick={go}><Big>{t('share.choose')}</Big></button>
      </div>
    </dialog>
  );
}

/** In the lobby, under the movie file. small: a movie is chosen already. */
export function ShareRow({ night, snapshot: s, name, small }: { night: Night | null; snapshot: NightSnapshot; name: string; small?: boolean }) {
  const [asking, setAsking] = useState(false);
  const view = s.screen;
  if (!night || !view) return null;
  const open = () => {
    night.screen!.clear();
    setAsking(true);
  };
  const ended = view.endedByThem && <span role="status">{t('share.endedByThem', { name })} </span>;
  return (
    <>
      {small ? (
        <p className="marquee__meta">{ended || t('share.instead')}
          <button type="button" className="link-btn" disabled={!s.synced} onClick={open}>{t('share.button')}</button>
        </p>
      ) : (
        <div className="or-share">
          <Icon name="screen" />
          <p><strong>{t('share.ask', { name })}</strong>{ended}{t('share.askBody')}</p>
          <button type="button" className="btn btn--secondary" disabled={!s.synced} onClick={open}>{t('share.button')}</button>
        </div>
      )}
      {asking && <ShareDialog night={night} view={view} name={name} onClose={() => setAsking(false)} />}
    </>
  );
}

/** This laptop's screen as it goes out, small and without sound. */
function Preview({ night, version, label }: { night: Night; version: number; label: string }) {
  const video = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    const el = video.current!;
    el.srcObject = (night.screen?.picture() as MediaStream | null) ?? null;
    void el.play().catch(() => {});
    return () => {
      el.srcObject = null;
    };
  }, [night, version]);
  return <video ref={video} className="stage__preview" muted playsInline aria-label={label} />;
}

/** The line or the laptop holding the picture back, once it has for a while. */
const HELD_READINGS = 4;
function useHeldBack(reading: Reading | null): 'cpu' | 'bandwidth' | null {
  const [held, setHeld] = useState<{ by: string; times: number }>({ by: '', times: 0 });
  useEffect(() => {
    if (reading) setHeld((h) => (h.by === reading.limit ? { ...h, times: h.times + 1 } : { by: reading.limit ?? '', times: 1 }));
  }, [reading]);
  return held.times >= HELD_READINGS && (held.by === 'cpu' || held.by === 'bandwidth') ? held.by : null;
}

/** The lobby while this laptop's screen is on. */
export function SharingScreen({ night, snapshot: s, name }: { night: Night; snapshot: NightSnapshot; name: string }) {
  const view = s.screen!;
  const reading = useReading(night);
  const held = useHeldBack(view.live ? reading : null);
  const what = view.surface ?? 'any';
  const maker = s.seat === 'maker';
  const stop = useRef<HTMLButtonElement>(null);
  useEffect(() => stop.current?.focus({ preventScroll: true }), []);

  const you = (
    <li key="you" className={`person person--${maker ? 'a' : 'b'}`}>
      <span className="person__label">{t('lobby.admitOne')}</span>
      <TicketName name={t('lobby.you')} />
      <span className="person__sub">{t(view.sound ? 'share.withSound' : 'share.noSound')}</span>
      <div className="person__stamp-row"><span className={`stamp mq is-landing${maker ? '' : ' stamp--tilt-right'}`}>{t('share.showing')}</span></div>
    </li>
  );
  const them = (
    <li key="them" className={s.linked ? `person person--${maker ? 'b' : 'a'}` : 'person person--empty'}>
      <span className="person__label">{t('lobby.admitOne')}</span>
      <TicketName name={name} />
      <span className="person__sub">{!s.linked ? t('share.away') : view.live && reading && linesOf(reading) > 0 ? t('share.getting', { picture: pictureWords(reading) }) : t('share.connecting')}</span>
      {s.linked && (
        <div className="person__stamp-row">
          {view.live ? <span className={`stamp mq is-landing${maker ? ' stamp--tilt-right' : ''}`}>{t('share.watching')}</span> : <span className="stamp stamp--pending mq">{t('share.stampConnecting')}</span>}
        </div>
      )}
    </li>
  );
  return (
    <main className="screen__main lobby">
      <section className="marquee lobby-width" aria-labelledby="lobby-h">
        <div className="marquee__inner stage">
          <Preview night={night} version={view.version} label={t('share.preview', { name })} />
          <div className="stage__side">
            <h1 id="lobby-h" className="marquee__title mq">{t('share.on')}</h1>
            <p className="marquee__text">{t(`share.sees.${what}`, { name })} {t(view.sound ? 'share.hears' : 'share.silent')} {t('share.go')}</p>
            <QualityPick id="live" value={view.quality} onChange={(q) => night.screen?.setQuality(q)} />
            {held && <p className="marquee__text" role="status">{t(`share.held.${held}`, { name })}</p>}
            {view.problem && <p className="marquee__text" role="alert">{t(`share.${view.problem}`)}</p>}
            <button type="button" className="link-btn" disabled={view.picking} onClick={() => void night.screen?.start()}>{t('share.else')}</button>
          </div>
        </div>
      </section>
      <div className="lobby-row">
        <ul className="people" aria-label={t('lobby.who')}>{maker ? [you, them] : [them, you]}</ul>
        <div className="lobby-actions">
          <p className="why">{t('share.keepOpen', { name })}</p>
          <button ref={stop} type="button" className="btn btn--primary btn--lg" onClick={() => night.screen?.end()}><Big>{t('share.stop')}</Big></button>
          <p className="fine">{t('share.stopHint')}</p>
        </div>
      </div>
    </main>
  );
}
