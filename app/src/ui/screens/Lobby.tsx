// The lobby: tonight's movie on the marquee, a ticket each, Start, the connection, chat; and the states
// in which it can't do its job (offline, no route).
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { isTextField } from '../../chat/keys.ts';
import { Icon } from '../icons.tsx';
import { parsePasted, type InviteLink } from '../link.ts';
import type { Night, NightSnapshot } from '../night/engine.ts';
import type { Seat } from '../night/messages.ts';
import { mbps } from '../night/movie.ts';
import { Brand, FieldError, useCopy } from '../parts.tsx';
import type { RoomRecord } from '../record.ts';
import type { SessionState } from '../session.ts';
import { t } from '../strings.ts';
import { keyErrorText } from './FirstRun.tsx';
import { LobbyChat } from './LobbyChat.tsx';
import { Marquee, type Choose } from './Marquee.tsx';

/** Alone this long, the one who came by a link is told the link may be old (F5). */
export const OLD_LINK_AFTER_MS = 10 * 60_000;
/** Seen but not linked this long (a first attempt may fail; a second follows after 20 s): C9. */
export const NO_ROUTE_AFTER_MS = 30_000;

/** What T22 and T23 open from the lobby's keys. */
export type PanelName = 'settings' | 'history' | 'shortcuts';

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

/** True once `on` has held for `ms`. */
function useAfter(on: boolean, ms: number): boolean {
  const [done, setDone] = useState(false);
  useEffect(() => {
    if (!on) return setDone(false);
    const timer = window.setTimeout(() => setDone(true), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return on && done;
}

/** True from the moment `on` is, until it has been off for `ms`. */
function useHeld(on: boolean, ms: number): boolean {
  const [held, setHeld] = useState(on);
  useEffect(() => {
    if (on) return setHeld(true);
    const timer = window.setTimeout(() => setHeld(false), ms);
    return () => window.clearTimeout(timer);
  }, [on, ms]);
  return on || held;
}

export interface LobbyProps {
  record: RoomRecord;
  session: SessionState;
  inviteLink: string;
  /** This laptop can't play the movie (the viewer's side only). */
  noVideo: boolean;
  onNewRoom: () => void;
  onNewLink: (link: InviteLink) => void;
  /** S, H and ?. */
  onPanel?: (panel: PanelName) => void;
  /** Try again (C9, F3): leave and join. */
  onRetry: () => void;
}

export function LobbyScreen(props: LobbyProps & { night: Night | null; snapshot: NightSnapshot; choose: Choose }) {
  const { record, session, inviteLink, noVideo, onNewRoom, onNewLink, onPanel, onRetry, night, snapshot: s, choose } = props;
  const online = useOnline();
  const [confirming, setConfirming] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [micLater, setMicLater] = useState(false);
  const maker = record.role === 'maker';
  const name = session.peerName || record.them;
  const present = session.present;
  const full = session.phase === 'room-full';
  const waited = useLongWait(!maker && !present && !full && session.phase !== 'idle', session.aloneSince);
  // Between two attempts the room says "waiting" for a moment: that is still the same struggle.
  const seen = useHeld(!present && session.phase === 'connecting', NO_ROUTE_AFTER_MS);
  const noRoute = useAfter(!present && seen, NO_ROUTE_AFTER_MS);
  const offline = !online && !present;
  // A link being repaired is not someone who isn't online.
  const here = present || session.phase === 'reconnecting';

  // R: ready or not. Enter: Start once both are ready, else the chat box, like T. S, H, ?: the panels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTextField(e.target)) return;
      if (document.querySelector('dialog[open]')) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      // Enter on a control is that control's.
      if (key === 'Enter' && (e.target as Element).closest?.('button, a, input, select')) return;
      if (key === 'Enter' && night?.getSnapshot().start.allowed) night.start(); // as the line under Start says, wherever the focus is
      else if (key === 'r') night?.setReady(!night.getSnapshot().ready.you);
      else if (key === 't' || key === 'Enter') setChatOpen(true);
      else if (key === 's') onPanel?.('settings');
      else if (key === 'h') onPanel?.('history');
      else if (key === '?') onPanel?.('shortcuts');
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [night, onPanel]);

  const speed = s.speed.measured;
  const level = speed === null || s.speed.need === null ? 3 : speed >= 2 * s.speed.need ? 3 : s.speed.slow ? 1 : 2;
  const [state, status] = offline ? ['offline', t('status.offline')]
    : noRoute ? ['offline', t('status.noRoute', { name })]
    : present && s.speed.testing ? ['connecting', t('status.testing')]
    : present && session.relay ? ['relay', t('status.relay')]
    : present ? ['direct', t('status.connected', { name })]
    : session.phase === 'connecting' ? ['connecting', t('status.connecting', { name })]
    : session.phase === 'reconnecting' ? ['reconnecting', t('status.reconnecting', { name })]
    : ['connecting', t(maker ? 'status.away' : 'status.offlineThem', { name })];
  const tip = session.relay ? t('status.relayTip')
    : present && speed !== null && s.speed.need !== null ? t('status.barsTip', { speed: mbps(speed), need: mbps(s.speed.need) })
    : undefined;
  const busy = state === 'reconnecting' || (state === 'connecting' && (session.phase === 'connecting' || present));

  // Always on the page, so that a screen reader says what changes in it.
  const news = s.stage === 'countdown' ? `${s.startedBy === 'them' ? `${t('lobby.startedBy', { name })}. ` : ''}${t('lobby.countdown', { n: s.countdown ?? 1 })}`
    : s.start.allowed ? t('lobby.startKey')
    : s.movie ? `${t('lobby.tonight')}: ${s.movie.title}` : '';

  return (
    <div className="screen">
      <p className="sr-only" role="status">{news}</p>
      <header className="topbar">
        <Brand />
        <span className="topbar__spacer" />
        {!full && (
          <span className="status" data-state={state} role="status" title={tip}>
            {busy ? <span className="spinner spinner--sm" />
              : state === 'direct' || state === 'relay' ? <span className="signal" data-level={level}><i /><i /><i /></span>
              : state === 'offline' ? <Icon name="wifiOff" small />
              : <span className="dot dot--hollow" />}
            {status}
          </span>
        )}
        {night?.chat && <button type="button" className="btn btn--ghost btn--sm" aria-expanded={chatOpen} onClick={() => setChatOpen(true)}><Icon name="chat" small />{t('chat.open')}</button>}
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setConfirming(true)}>{t('settings.newRoomBtn')}</button>
      </header>
      {offline && s.stage === 'lobby' ? (
        <Offline name={name} onRetry={onRetry} />
      ) : noRoute && s.stage === 'lobby' ? (
        <NoRoute name={name} onRetry={onRetry} onChat={() => setChatOpen(true)} />
      ) : (
        <main className="screen__main lobby">
          {full && <div className="banner lobby-width" role="alert"><Icon name="warning" /><p className="banner__text">{t('lobby.roomFull')}</p></div>}
          {(noVideo || (s.role === 'viewer' && s.canPlay.you === false)) && (
            <div className="banner lobby-width" role="status"><Icon name="warning" /><p className="banner__text">{t('lobby.noVideo', { name })}</p></div>
          )}
          {!micLater && <Mic mic={s.mic} name={name} onAllow={() => night?.askMic()} onLater={() => setMicLater(true)} />}
          {waited !== null && <OldLink name={name} current={record.key} onNewLink={onNewLink} />}
          <Marquee night={s} name={name} present={here} waited={waited} choose={choose} />
          {s.role === 'host' && s.movie && s.canPlay.them === false && (
            <section className="check-card lobby-width" role="alert">
              <div><h2 className="mq">{t('fail.why')}</h2><p>{t('fail.them.body', { name })}</p><p>{t('fail.them.fix', { name })}</p></div>
            </section>
          )}
          {s.speed.warn && s.movie ? (
            <Slow onStream={() => night?.streamAnyway()} onSmaller={choose.files} />
          ) : (
            !s.failure && (
              <div className="lobby-row">
                <People record={record} session={session} snapshot={s} inviteLink={inviteLink} />
                <Actions night={night} snapshot={s} name={name} present={here} />
              </div>
            )
          )}
        </main>
      )}
      {night?.chat && <LobbyChat chat={night.chat} seat={s.seat} name={name} open={chatOpen} onClose={() => setChatOpen(false)} />}
      {confirming && <NewRoomDialog name={name} onKeep={() => setConfirming(false)} onNew={() => { setConfirming(false); onNewRoom(); }} />}
    </div>
  );
}

/** The two tickets: who made the room is always first and white, on both laptops. */
function People({ record, session, snapshot: s, inviteLink }: { record: RoomRecord; session: SessionState; snapshot: NightSnapshot; inviteLink: string }) {
  const { copied, failed, copy } = useCopy();
  const name = session.peerName || record.them;
  const present = session.present;
  // F4: the viewer waiting for the one who made the room.
  const offlineView = record.role === 'joiner' && !present && session.phase !== 'reconnecting' && s.role === 'viewer';
  const hostSeat: Seat = s.role === 'host' ? s.seat : s.seat === 'maker' ? 'joiner' : 'maker';

  const stamp = (seat: Seat) => {
    const mine = seat === s.seat;
    if (offlineView) return null;
    let text: string;
    let done = false;
    if (seat === hostSeat) {
      done = s.movie !== null && !s.checking && s.needFile === null;
      text = done ? t('stamp.ready') : t(mine && !s.checking ? 'stamp.pickMovie' : 'stamp.picking');
    } else {
      done = mine ? s.ready.you : s.ready.them;
      text = done ? t('stamp.ready') : t(mine ? 'stamp.notReady' : 'stamp.gettingReady');
    }
    // A new element when it becomes ready, so that the stamp lands.
    return <span key={text} className={done ? `stamp mq is-landing${seat === 'joiner' ? ' stamp--tilt-right' : ''}` : 'stamp stamp--pending mq'}>{text}</span>;
  };

  const ticket = (seat: Seat) => {
    const mine = seat === s.seat;
    const here = mine || present;
    const host = seat === hostSeat;
    const sub = mine
      ? host ? t('lobby.hosting') : offlineView ? t('lobby.waiting') : t('lobby.headphonesTip', { name })
      : present ? host ? t('lobby.hostingThem') : t(s.ready.them ? 'lobby.readyThem' : 'lobby.gettingReady')
      : record.role === 'maker' ? t('lobby.notHere', { name }) : t('themOffline.ticket');
    return (
      <li key={seat} className={here ? `person person--${seat === 'maker' ? 'a' : 'b'}` : 'person person--empty'}>
        <span className="person__label">{t('lobby.admitOne')}</span>
        <span className="person__name mq">{mine ? t('lobby.you') : name || t('invite.stubTitle')}</span>
        <span className="person__sub">{sub}</span>
        <div className="person__stamp-row">
          {here ? stamp(seat) : !offlineView && (
            <button type="button" className="btn btn--secondary btn--sm" onClick={() => copy(inviteLink)}>
              <Icon name={copied ? 'check' : 'copy'} small />
              <span aria-live="polite">{copied ? t('created.copied') : t('lobby.copyInvite')}</span>
            </button>
          )}
        </div>
        {!here && failed && <input className="input" readOnly aria-label={t('created.linkLabel')} value={inviteLink} onFocus={(e) => e.target.select()} />}
      </li>
    );
  };

  return <ul className="people" aria-label={t('lobby.who')}>{ticket('maker')}{ticket('joiner')}</ul>;
}

/** Why, the one button, and what it waits for. */
function Actions({ night, snapshot: s, name, present }: { night: Night | null; snapshot: NightSnapshot; name: string; present: boolean }) {
  const start = useRef<HTMLButtonElement>(null);
  const readyButton = useRef<HTMLButtonElement>(null);
  const allowed = s.start.allowed;
  const getReady = s.role === 'viewer' && !s.ready.you;

  // C3: both ready, Start has the focus.
  useLayoutEffect(() => {
    if (allowed && !isTextField(document.activeElement) && !document.querySelector('dialog[open]')) start.current?.focus();
  }, [allowed]);

  if (s.stage === 'countdown') return <div className="lobby-actions" />;
  // F4: nothing to press.
  if (s.seat === 'joiner' && s.role === 'viewer' && !present) {
    return <div className="lobby-actions lobby-actions--centred"><p className="why">{t('lobby.nothingToDo', { name })}</p></div>;
  }
  const waiting = s.start.waiting;
  const waitingText = waiting === null ? '' : t(`lobby.waitFor.${waiting}`, { name });
  if (getReady) {
    const can = s.synced && s.movie !== null && s.canPlay.you !== false;
    return (
      <div className="lobby-actions">
        <p className="why">{t('lobby.viewerHint')}</p>
        <button ref={readyButton} type="button" className="btn btn--primary btn--lg" disabled={!can} onClick={() => night?.setReady(true)}>
          <Icon name="check" />{t('lobby.ready')}
        </button>
        <p className="fine">{can ? t('lobby.readyKey') : waitingText}</p>
      </div>
    );
  }
  const why = allowed ? t('lobby.startHint', { name })
    : present && s.mic === 'on' && s.role === 'host' ? t('lobby.talkNow', { name })
    : s.role === 'viewer' ? t('lobby.viewerHint')
    : t('lobby.whyStart', { name });
  return (
    <div className="lobby-actions">
      <p className="why">{why}</p>
      <button ref={start} type="button" className="btn btn--primary btn--lg" disabled={!allowed} aria-describedby="start-why" onClick={() => night?.start()}>
        {t('lobby.start')}
      </button>
      <p id="start-why" className="fine">
        {allowed ? t('lobby.startKey') : waitingText}
        {s.role === 'viewer' && <> <button type="button" className="link-btn" onClick={() => night?.setReady(false)}>{t('lobby.notReadyBtn')}</button></>}
      </p>
    </div>
  );
}

/** The microphone: said before Chrome asks, and never in the way. */
function Mic({ mic, name, onAllow, onLater }: { mic: NightSnapshot['mic']; name: string; onAllow: () => void; onLater: () => void }) {
  if (mic === null || mic === 'on') return null;
  const text = mic === 'idle' || mic === 'asking' ? t('mic.ask', { name })
    : mic === 'blocked' ? `${t('mic.stepsWindowed')} ${t('mic.reassure')}`
    : mic === 'no-device' || mic === 'lost' ? t('mic.none')
    : t('mic.failed');
  return (
    <div className="banner banner--quiet lobby-width" role="status">
      <Icon name="info" />
      <p className="banner__text">{mic === 'blocked' && <strong>{t('mic.blockedTitle')}. </strong>}{text}</p>
      {mic !== 'asking' && <button type="button" className="btn btn--secondary btn--sm" onClick={onAllow}>{t(mic === 'idle' ? 'mic.allow' : 'mic.retry')}</button>}
      <button type="button" className="btn btn--ghost btn--sm" onClick={onLater}>{t('mic.later')}</button>
    </div>
  );
}

/** C6, without sending the movie ahead. The two speeds are on the marquee. */
function Slow({ onStream, onSmaller }: { onStream: () => void; onSmaller: () => void }) {
  return (
    <section className="check-card check-card--slow lobby-width" aria-labelledby="slow-h">
      <div>
        <h2 id="slow-h" className="mq">{t('slow.title')}</h2>
        <p>{t('slow.body')}</p>
      </div>
      <div className="check-card__actions">
        <button type="button" className="btn btn--primary" onClick={onStream}>{t('slow.streamAnyway')}</button>
        <button type="button" className="btn btn--secondary" onClick={onSmaller}>{t('slow.chooseSmaller')}</button>
        <p className="fine">{t('slow.smaller')}</p>
      </div>
    </section>
  );
}

/** F3. */
function Offline({ name, onRetry }: { name: string; onRetry: () => void }) {
  return (
    <main className="screen__main screen__main--middle">
      <div className="empty">
        <Icon name="wifiOff" />
        <h1 id="lobby-h" className="empty__title mq">{t('offline.title')}</h1>
        <p className="empty__body">{t('offline.body', { name })}</p>
        <div className="empty__actions"><button type="button" className="btn btn--primary" onClick={onRetry}><Icon name="refresh" />{t('noroute.retry')}</button></div>
      </div>
    </main>
  );
}

/** C9. */
function NoRoute({ name, onRetry, onChat }: { name: string; onRetry: () => void; onChat: () => void }) {
  return (
    <main className="screen__main screen__main--middle">
      <section className="ticket ticket--wide" aria-labelledby="lobby-h">
        <div className="ticket__main">
          <p className="ticket__eyebrow">{t('noroute.eyebrow', { name })}</p>
          <h1 id="lobby-h" className="ticket__title ticket__title--tabs mq">{t('noroute.title')}</h1>
          <p className="ticket__body">{t('noroute.body')}</p>
          <ol className="ticket__list ticket__list--steps"><li>{t('noroute.tip1')}</li><li>{t('noroute.tip2')}</li><li>{t('noroute.tip3')}</li></ol>
          <div className="actions">
            <button type="button" className="btn btn--ink" onClick={onRetry}><Icon name="refresh" />{t('noroute.retry')}</button>
            <button type="button" className="btn btn--ink-outline" onClick={onChat}>{t('noroute.chat')}</button>
          </div>
        </div>
        <aside className="ticket__stub" aria-label={t('noroute.stubTitle')}>
          <p className="ticket__stub-title mq">{t('noroute.stubTitle')}</p>
          <ul className="checks checks--ticket">
            <li><Icon name="check" />{t('noroute.you')}</li>
            <li><Icon name="check" />{t('noroute.them', { name })}</li>
            <li className="is-failed"><Icon name="close" />{t('noroute.direct')}</li>
          </ul>
          <p className="stub-fine">{t('noroute.auto')}</p>
        </aside>
      </section>
    </main>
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
    <div className="banner banner--stack lobby-width">
      <div className="banner__row" role="status">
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
