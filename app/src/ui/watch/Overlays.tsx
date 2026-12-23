// What is drawn over the picture besides the controls: subtitles, the top bar with the two voice chips,
// the note, the microphone help (D12) and the shortcut list (D19). All of it is placed against the
// picture (--pic-top, --pic-h) and keeps out of its bottom 20%, the subtitles' own.
import { Fragment, useEffect, useRef, useState, type ReactNode } from 'react';
import type { SubsSession } from '../../subs/session.ts';
import type { SubsSettings } from '../../subs/settings.ts';
import type { Cue } from '../../subs/srt.ts';
import { Icon } from '../icons.tsx';
import { t, type StringKey } from '../strings.ts';
import type { ShownNote } from './timing.ts';

/** The cues at this side's movie position, looked up every frame: right after seeks, pauses and retiming. */
export function Subtitles({ subs, position, prefs }: { subs: SubsSession; position: () => number | null; prefs: SubsSettings }) {
  const [cues, setCues] = useState<Cue[]>([]);
  const at = useRef(position);
  at.current = position;
  useEffect(() => {
    let shown: Cue[] = [];
    let frame = 0;
    const update = () => {
      const now = prefs.on ? at.current() : null;
      const next = now === null ? [] : subs.cuesAt(now);
      if (next.length !== shown.length || next.some((c, i) => c !== shown[i])) setCues((shown = next));
      frame = requestAnimationFrame(update);
    };
    setCues(shown);
    update();
    return () => cancelAnimationFrame(frame);
  }, [subs, prefs.on]);
  if (!cues.length) return null;
  return (
    <div className={prefs.box ? 'subtitle subtitle--box' : 'subtitle'}>
      {cues.map((c, i) => (
        <p key={`${c.start}-${c.end}-${i}`} dir="auto">
          <span>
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
  );
}

export interface Chip {
  seat: 'a' | 'b';
  name: string;
  muted: boolean;
  deaf: boolean;
  speaking: boolean;
  blocked?: boolean;
  /** They are not here: said instead of the rest. */
  away?: 'reconnecting' | 'left';
}

export function TopBar({ title, chips, onExit }: { title: string; chips: Chip[]; onExit: () => void }) {
  return (
    <header className="player-top">
      <button type="button" className="icon-btn player-exit" aria-label={t('exit.button')} title={t('exit.button')} onClick={onExit}><Icon name="exit" /></button>
      <h1 id="lobby-h" className="player-top__title mq" title={title}>{title}</h1>
      <div className="topbar__spacer" />
      <ul className="presence" aria-label={t('ctl.presence')}>
        {[...chips].sort((x, y) => x.seat.localeCompare(y.seat)).map((c) => (c.away ? (
          <li key={c.seat} className="presence__chip is-away">{t(`presence.${c.away}`, { name: c.name })}</li>
        ) : (
          <li key={c.seat} className={`presence__chip presence__chip--${c.seat}${c.speaking && !c.muted ? ' is-speaking' : ''}`}>
            <span className="presence__name">{c.name}</span>
            {c.blocked ? <><Icon name="warning" /><span className="sr-only">{t('ctl.micBlocked')}</span></>
              : c.deaf ? <><Icon name="headphonesOff" /><span className="sr-only">{t('presence.deaf', { name: c.name })}</span></>
              : c.muted ? <><Icon name="micOff" /><span className="sr-only">{t('presence.muted', { name: c.name })}</span></>
              : c.speaking && <><Icon name="mic" /><span className="sr-only">{t('presence.talking', { name: c.name })}</span></>}
          </li>
        )))}
      </ul>
    </header>
  );
}

/** Top centre: the note, and below it what this laptop still waits a press for. */
export function Notes({ note, children }: { note: ShownNote | null; children?: ReactNode }) {
  return (
    <div className="layer-notes" role="status">
      {note && (
        <p key={note.key} className={note.fading ? 'note is-fading' : 'note'}>
          {note.who && <span className={`note__who note__who--${note.who.seat} mq`}>{note.who.name}</span>}
          <span className="note__what">
            {note.icon && <Icon name={note.icon} />}
            <span>{note.what}{note.aside && <span className="note__aside"> {note.aside}</span>}</span>
          </span>
        </p>
      )}
      {children}
    </div>
  );
}

export function MicHelp({ kind, full, onLater, onRetry }: { kind: 'blocked' | 'none' | 'failed'; full: boolean; onLater: () => void; onRetry: () => void }) {
  const later = useRef<HTMLButtonElement>(null);
  useEffect(() => later.current?.focus(), []);
  return (
    <div className="popover mic-popover" role="dialog" aria-labelledby="mic-h">
      {kind === 'blocked' ? (
        <>
          <p id="mic-h" className="popover__title">{t('mic.blockedTitle')}</p>
          <div className="mic-popover__steps">
            {t(full ? 'mic.steps' : 'mic.stepsWindowed').split(/ (?=\d\. )/).map((step) => <p key={step}>{step}</p>)}
          </div>
          <p className="fine">{t('mic.reassure')}</p>
        </>
      ) : <p id="mic-h" className="popover__title">{t(kind === 'none' ? 'mic.none' : 'mic.failed')}</p>}
      <div className="mic-popover__actions">
        <button ref={later} type="button" className="btn btn--ghost btn--sm" onClick={onLater}>{t('mic.later')}</button>
        <button type="button" className="btn btn--secondary btn--sm" onClick={onRetry}><Icon name="refresh" />{t('mic.retry')}</button>
      </div>
    </div>
  );
}

const SHORTCUTS: [StringKey, string[]][] = [
  ['help.playPause', ['Space', 'K']], ['help.chat', ['T', 'Enter']],
  ['help.seek', ['←', '→']], ['help.history', ['H']],
  ['help.volume', ['↑', '↓']], ['help.fullscreen', ['F']],
  ['help.mute', ['M']], ['help.settings', ['S']],
  ['help.deafen', ['D']], ['help.list', ['?']],
  ['help.subs', ['C']], ['help.react', ['1', '–', '6']],
  ['help.timing', ['[', ']']], ['help.esc', ['Esc']],
];

/** What a live picture has not. */
const NOT_LIVE = new Set<StringKey>(['help.playPause', 'help.seek', 'help.subs', 'help.timing']);

/** live: someone's screen, not a movie. */
export function Help({ onClose, live }: { onClose: () => void; live?: boolean }) {
  const close = useRef<HTMLButtonElement>(null);
  useEffect(() => close.current?.focus(), []);
  return (
    <div className="backdrop help-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      {/* One control: Tab stays on it. */}
      <section className="help" role="dialog" aria-modal="true" aria-labelledby="help-h"
        onKeyDown={(e) => { if (e.key === 'Tab') { e.preventDefault(); close.current?.focus(); } }}>
        <div className="help__head">
          <h2 id="help-h" className="mq">{t('help.title')}</h2>
          <button ref={close} type="button" className="icon-btn" aria-label={t('help.close')} title={t('help.close')} onClick={onClose}><Icon name="close" /></button>
        </div>
        <dl className="help__grid">
          {SHORTCUTS.filter(([label]) => !live || !NOT_LIVE.has(label)).map(([label, keys]) => (
            <div key={label} className="help__item">
              <dt>{t(live && label === 'help.volume' ? 'help.volumeLive' : live && label === 'help.deafen' ? 'help.deafenLive' : label)}</dt>
              <dd className="help__keys">{keys.map((k) => (k === '–' ? <span key={k}>{k}</span> : <kbd key={k} className="kbd">{k}</kbd>))}</dd>
            </div>
          ))}
        </dl>
        <p className="fine">{t('help.footer')}</p>
      </section>
    </div>
  );
}
