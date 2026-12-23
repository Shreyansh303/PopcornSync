// Sharing a screen, for the one who shares: the way in from the lobby, what is asked before Chrome's own
// window opens, and the lobby while the screen is on.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { Reading, ScreenView } from '../../screen/session.ts';
import { RATES, scaleFor, SIZES, type Quality } from '../../screen/quality.ts';
import { Icon } from '../icons.tsx';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { Big, LongTicket, Quieter, TicketEnd } from '../parts.tsx';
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

function ShareDialog({ night, view, onClose }: { night: Night; view: ScreenView; onClose: () => void }) {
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
        <TooMuch q={quality} />
        <p>{t('share.sound')}</p>
        <p>{t('share.black')}</p>
      </div>
      {view.problem && <p className="field__error" role="alert">{t(`share.${view.problem}`)}</p>}
      <div className="dialog__actions">
        <button type="button" className="btn btn--ink-outline" onClick={onClose}>{t('share.cancel')}</button>
        <button type="button" className="btn btn--ink" disabled={view.picking} onClick={go}><Big>{t('share.choose')}</Big></button>
      </div>
    </dialog>
  );
}

/** On the lobby's board, beside the movie and the folder. */
export function ShareTile({ night, snapshot: s, name }: { night: Night | null; snapshot: NightSnapshot; name: string }) {
  const [asking, setAsking] = useState(false);
  const view = s.screen;
  if (!night || !view) return null;
  return (
    <>
      <button type="button" className="tile mq" aria-label={t('share.button')} title={s.synced ? t('share.tip', { name }) : t('lobby.waitFor.them', { name })} disabled={!s.synced} onClick={() => {
        night.screen!.clear();
        setAsking(true);
      }}><Icon name="screen" /><span>{t('share.tile')}</span></button>
      {asking && <ShareDialog night={night} view={view} onClose={() => setAsking(false)} />}
    </>
  );
}

/** Its only screen, all of it: a small picture of that shows this page, with the picture in it, with the picture in it. */
const mirrors = (view: ScreenView) => view.surface === 'monitor' && (window.screen as Screen & { isExtended?: boolean }).isExtended === false;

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
  const maker = s.seat === 'maker';
  const stop = useRef<HTMLButtonElement>(null);
  useEffect(() => stop.current?.focus({ preventScroll: true }), []);

  const you = <TicketEnd key="you" seat={maker ? 'maker' : 'joiner'} name={t('lobby.you')} />;
  const them = (
    <TicketEnd key="them" seat={maker ? 'joiner' : 'maker'} name={name} here={s.linked}>
      <span className="long__sub">{!s.linked ? t('share.away') : view.live && reading && linesOf(reading) > 0 ? pictureWords(reading) : t('share.connecting')}</span>
    </TicketEnd>
  );
  return (
    <main className="screen__main lobby">
      <section className="marquee lobby-width" aria-labelledby="lobby-h">
        <div className="marquee__inner stage">
          {mirrors(view) ? <div className="stage__preview stage__preview--all"><Icon name="screen" /><span>{t('share.all')}</span></div>
            : <Preview night={night} version={view.version} label={t('share.preview', { name })} />}
          <div className="stage__side">
            <h1 id="lobby-h" className="marquee__title mq">{t('share.on')}</h1>
            <p className="sr-only">{t(`share.sees.${view.surface ?? 'any'}`, { name })}</p>
            <QualityPick id="live" value={view.quality} onChange={(q) => night.screen?.setQuality(q)} />
            {!view.sound && <p className="marquee__text">{t('share.silent')}</p>}
            {held && <p className="marquee__text" role="status">{t(`share.held.${held}`, { name })}</p>}
            {view.problem && <p className="marquee__text" role="alert">{t(`share.${view.problem}`)}</p>}
            <Quieter icon="screen" disabled={view.picking} onClick={() => void night.screen?.start()}>{t('share.else')}</Quieter>
          </div>
        </div>
      </section>
      <LongTicket ends={maker ? [you, them] : [them, you]}>
        <button ref={stop} type="button" className="btn btn--ink" onClick={() => night.screen?.end()}><Big>{t('share.stop')}</Big></button>
      </LongTicket>
      <p className="fine">{t('share.keepOpen', { name })}</p>
    </main>
  );
}
