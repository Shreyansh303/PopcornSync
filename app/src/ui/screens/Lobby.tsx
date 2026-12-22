// The lobby, as far as T20 goes: who is here, the connection, the invite link, a new room (E7) and the
// old-link hint (F5). T21 puts the movie, readiness and Start in.
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { Icon } from '../icons.tsx';
import { parsePasted, type InviteLink } from '../link.ts';
import { Brand, FieldError, useCopy } from '../parts.tsx';
import type { RoomRecord } from '../record.ts';
import type { SessionState } from '../session.ts';
import { t } from '../strings.ts';
import { keyErrorText } from './FirstRun.tsx';

/** Alone this long, the one who came by a link is told the link may be old (F5). */
export const OLD_LINK_AFTER_MS = 10 * 60_000;

function useOnline(): boolean {
  const [online, setOnline] = useState(navigator.onLine);
  useEffect(() => {
    const update = () => setOnline(navigator.onLine);
    window.addEventListener('online', update);
    window.addEventListener('offline', update);
    return () => {
      window.removeEventListener('online', update);
      window.removeEventListener('offline', update);
    };
  }, []);
  return online;
}

/** Whole minutes alone once that reaches OLD_LINK_AFTER_MS, else null. */
function useLongWait(alone: boolean, since: number): number | null {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!alone) return;
    setNow(Date.now());
    const timer = window.setInterval(() => setNow(Date.now()), 5000);
    return () => window.clearInterval(timer);
  }, [alone, since]);
  return alone && now - since >= OLD_LINK_AFTER_MS ? Math.floor((now - since) / 60_000) : null;
}

export interface LobbyProps {
  record: RoomRecord;
  session: SessionState;
  inviteLink: string;
  /** This laptop can't play the movie (the viewer's side only). */
  noVideo: boolean;
  onNewRoom: () => void;
  onNewLink: (link: InviteLink) => void;
}

export function LobbyScreen({ record, session, inviteLink, noVideo, onNewRoom, onNewLink }: LobbyProps) {
  const online = useOnline();
  const [confirming, setConfirming] = useState(false);
  const { copied, failed, copy } = useCopy();
  const maker = record.role === 'maker';
  const name = session.peerName || record.them;
  const present = session.present;
  const full = session.phase === 'room-full';
  const waited = useLongWait(!maker && !present && !full && session.phase !== 'idle', session.aloneSince);

  const [state, status] = !online ? ['offline', t('status.offline')]
    : present ? ['connected', t('status.connected', { name })]
    : session.phase === 'connecting' ? ['connecting', t('status.connecting', { name })]
    : session.phase === 'reconnecting' ? ['reconnecting', t('status.reconnecting', { name })]
    : ['connecting', t(maker ? 'status.away' : 'status.offlineThem', { name })];

  return (
    <div className="screen">
      <header className="topbar">
        <Brand />
        <span className="topbar__spacer" />
        {!full && (
          <span className="status" data-state={state} role="status">
            <span className={present ? 'dot' : 'dot dot--hollow'} />{status}
          </span>
        )}
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirming(true)}>{t('settings.newRoomBtn')}</button>
      </header>
      <main className="screen__main lobby">
        {full && <div className="banner lobby-width" role="alert"><Icon name="warning" /><p className="banner__text">{t('lobby.roomFull')}</p></div>}
        {noVideo && <div className="banner lobby-width" role="status"><Icon name="warning" /><p className="banner__text">{t('lobby.noVideo', { name })}</p></div>}
        {waited !== null && <OldLink name={name} current={record.key} onNewLink={onNewLink} />}
        <section className="marquee marquee--dim lobby-width" aria-labelledby="lobby-h">
          <div className="marquee__inner">
            <p className="marquee__eyebrow mq">{waited === null ? t('lobby.tonight') : t('themOffline.eyebrow', { name })}</p>
            <h1 id="lobby-h" className="marquee__title marquee__title--quiet mq">{waited === null ? t('lobby.notChosen') : t('themOffline.title', { name })}</h1>
            {waited !== null && <p className="marquee__text">{t('themOffline.waited', { minutes: waited, name })}</p>}
          </div>
        </section>
        <div className="lobby-row">
          <ul className="people" aria-label={t('lobby.who')}>
            <li className={`person person--${maker ? 'a' : 'b'}`}>
              <span className="person__label">{t('lobby.admitOne')}</span>
              <span className="person__name mq">{t('lobby.you')}</span>
              <span className="person__sub">{record.me}. {t(maker ? 'lobby.hosting' : 'lobby.hereYou')}</span>
            </li>
            <li className={present ? `person person--${maker ? 'b' : 'a'}` : 'person person--empty'}>
              <span className="person__label">{t('lobby.admitOne')}</span>
              <span className="person__name mq">{name || t('invite.stubTitle')}</span>
              <span className="person__sub">
                {present ? t(maker ? 'lobby.here' : 'lobby.hostingThem') : maker ? t('lobby.notHere', { name }) : t('themOffline.ticket')}
              </span>
              {!present && !full && (
                <div className="person__stamp-row">
                  <button type="button" className="btn btn--secondary btn--sm" onClick={() => copy(inviteLink)}>
                    <Icon name={copied ? 'check' : 'copy'} small />
                    <span aria-live="polite">{copied ? t('created.copied') : t('lobby.copyInvite')}</span>
                  </button>
                </div>
              )}
              {failed && <input className="input" readOnly aria-label={t('created.linkLabel')} value={inviteLink} onFocus={(e) => e.target.select()} />}
            </li>
          </ul>
        </div>
      </main>
      {confirming && <NewRoomDialog name={name} onKeep={() => setConfirming(false)} onNew={() => { setConfirming(false); onNewRoom(); }} />}
    </div>
  );
}

/** F5, with the field for the new link. */
function OldLink({ name, current, onNewLink }: { name: string; current: string; onNewLink: (link: InviteLink) => void }) {
  const [open, setOpen] = useState(false);
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const link = parsePasted(value);
    if (!link.key) setError(keyErrorText(link.error!, name));
    else if (link.key === current) setError(t('oldLink.same', { name }));
    else onNewLink(link);
  };
  return (
    <div className="banner banner--stack lobby-width" role="status">
      <div className="banner__row">
        <Icon name="info" />
        <p className="banner__text"><strong>{t('oldLink.title', { name })}</strong>{t('oldLink.body', { name })}</p>
        {!open && <button type="button" className="btn btn--secondary btn--sm" onClick={() => setOpen(true)}><Icon name="key" small />{t('oldLink.paste')}</button>}
      </div>
      {open && (
        <form className="field" onSubmit={submit} noValidate>
          <label className="field__label" htmlFor="old-link">{t('oldLink.label')}</label>
          <div className="input-row">
            <input id="old-link" className="input" value={value} autoFocus autoComplete="off" spellCheck={false} aria-invalid={error !== ''}
              aria-describedby={error ? 'old-link-error' : undefined} onChange={(e) => { setValue(e.target.value); setError(''); }} />
            <button className="btn btn--secondary">{t('key.submit')}</button>
          </div>
          {error && <FieldError id="old-link-error">{error}</FieldError>}
        </form>
      )}
    </div>
  );
}

/** E7. A modal dialog: focus stays in it, starts on the safe choice, and Esc is that choice. */
function NewRoomDialog({ name, onKeep, onNew }: { name: string; onKeep: () => void; onNew: () => void }) {
  const dialog = useRef<HTMLDialogElement>(null);
  const keep = useRef<HTMLButtonElement>(null);
  // A layout effect: it closes the dialog while it is still on the page, which is what gives the focus
  // back to the button that opened it.
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    keep.current!.focus();
    return () => d.close(); // gives the focus back to the button that opened it
  }, []);
  return (
    <dialog ref={dialog} className="dialog" role="alertdialog" aria-labelledby="new-room-h" aria-describedby="new-room-b" onCancel={(e) => { e.preventDefault(); onKeep(); }}>
      <h2 id="new-room-h" className="dialog__title mq">{t('confirm.newRoom.title')}</h2>
      <p id="new-room-b" className="dialog__body">{t('confirm.newRoom.body', { name })}</p>
      <div className="dialog__actions">
        <button ref={keep} type="button" className="btn btn--ink-outline" onClick={onKeep}>{t('confirm.newRoom.cancel')}</button>
        <button type="button" className="btn btn--ink" onClick={onNew}>{t('confirm.newRoom.ok')}</button>
      </div>
    </dialog>
  );
}
