// The lobby: tonight's movie on the marquee, one ticket for the two with Start between them, chat; and the states
// in which it can't do its job (offline, no route).
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { isTextField } from '../../chat/keys.ts';
import { formatTime } from '../../sync/notes.ts';
import { Icon } from '../icons.tsx';
import { parsePasted, type InviteLink } from '../link.ts';
import type { Night, NightSnapshot } from '../night/engine.ts';
import type { Seat } from '../night/messages.ts';
import { mbps } from '../night/movie.ts';
import { Big, FieldError, Owner, LongTicket, TicketEnd, useCopy } from '../parts.tsx';
import { firstNight } from '../firstNight.ts';
import type { RoomRecord } from '../record.ts';
import type { SessionState } from '../session.ts';
import { t } from '../strings.ts';
import { keyErrorText } from './FirstRun.tsx';
import { LobbyChat } from './LobbyChat.tsx';
import { Marquee, type Choose } from './Marquee.tsx';
import { SharingScreen } from './Sharing.tsx';
import { PanelIcon } from '../panels/icons.tsx';
import { RoomsButton, usePanels } from './Panels.tsx';
import { TopBar, pressMic, type Line } from './TopBar.tsx';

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
  onNewLink: (link: InviteLink) => void;
  /** S, H and ?. */
  onPanel?: (panel: PanelName) => void;
  /** Try again (C9, F3): leave and join. */
  onRetry: () => void;
  /** This person's answer about someone at the door. */
  onDoor: (laptop: string, letIn: boolean) => void;
  /** Gone from the door, back to the rooms. */
  onLeave: () => void;
}

export function LobbyScreen(props: LobbyProps & { night: Night | null; snapshot: NightSnapshot; choose: Choose }) {
  const { record, session, inviteLink, noVideo, onNewLink, onPanel, onRetry, night, snapshot: s, choose } = props;
  const online = useOnline();
  const panel = usePanels().open;
  const [chatOpen, setChatOpen] = useState(false);
  const [micLater, setMicLater] = useState(false);
  const [first] = useState(firstNight);
  const [changing, setChanging] = useState(false);
  // Something was picked, or the evening went on without it.
  const over = s.checking || s.choices !== null || s.failure !== null || s.stage !== 'lobby' || s.screen?.role != null;
  useEffect(() => {
    if (over) setChanging(false);
  }, [over, s.role]);
  /** Asking again brings back the line that says what to do. */
  const onMic = () => {
    setMicLater(false);
    pressMic(night);
  };
  const mic = useRef(onMic);
  mic.current = onMic;
  const maker = record.role === 'maker';
  const name = session.peerName || record.them;
  const present = session.present;
  const full = session.phase === 'room-full';
  // They are online, and the two laptops are looking for a way to each other.
  const near = !present && !session.door && (session.phase === 'waiting' || session.phase === 'connecting') ? session.near ?? 'no' : 'no';
  const linking = near !== 'no' || (!present && !session.door && session.phase === 'connecting');
  const waited = useLongWait(!maker && !present && !full && !linking && session.phase !== 'idle', session.aloneSince);
  // Between two attempts the room says "waiting" for a moment: that is still the same struggle.
  const seen = useHeld(!present && session.phase === 'connecting' && !session.door, NO_ROUTE_AFTER_MS);
  const long = useAfter(!present && seen && !session.door, NO_ROUTE_AFTER_MS);
  const noRoute = long || near === 'blocked';
  const offline = !online && !present;
  // A link being repaired is not someone who isn't online.
  const here = present || session.phase === 'reconnecting';

  // M: mute or unmute. D: deafen or not. R: ready or not. Enter: Start once both are ready, else the chat box, like T. S, H, ?: the panels.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTextField(e.target)) return;
      if (document.querySelector('dialog[open]')) return;
      const key = e.key.length === 1 ? e.key.toLowerCase() : e.key;
      // Enter on a control is that control's.
      if (key === 'Enter' && (e.target as Element).closest?.('button, a, input, select')) return;
      if (key === 'Enter' && night?.getSnapshot().start.allowed) start(night); // as the line under Start says, wherever the focus is
      else if (key === 'm') mic.current();
      else if (key === 'd') night?.voice?.toggleDeaf();
      else if (key === 'r') setReady(night, !night?.getSnapshot().ready.you);
      else if (key === 't' || key === 'Enter') {
        // With the history open, its box is the chat box (T23).
        const history = document.querySelector<HTMLInputElement>('[data-history-input]');
        if (history) history.focus();
        else setChatOpen(true);
      }
      else if (key === 'Escape' && chatOpen) setChatOpen(false); // before the panel (T23)
      else if (key === 'Escape' && changing && !panel) setChanging(false);
      else if (key === 's') onPanel?.('settings');
      else if (key === 'h') onPanel?.('history');
      else if (key === '?') onPanel?.('shortcuts');
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [night, onPanel, chatOpen, changing, panel]);

  useEffect(() => {
    if (panel === 'history') setChatOpen(false);
  }, [panel]);

  const speed = s.speed.measured;
  const level = speed === null || s.speed.need === null ? 3 : speed >= 2 * s.speed.need ? 3 : s.speed.slow ? 1 : 2;
  const [mark, status]: [Line['mark'], string] = offline ? ['offline', t('status.offline')]
    : noRoute ? ['offline', t('status.noRoute', { name })]
    : present && s.speed.testing ? ['busy', t('status.testing')]
    : present && session.relay ? [level, t('status.relay')]
    : present ? [level, t('status.connected', { name })]
    : session.door?.side === 'in' ? ['away', t('status.atDoor', { name: session.door.name || name })]
    : linking ? ['busy', t('status.connecting', { name })]
    : session.phase === 'reconnecting' ? ['busy', t('status.reconnecting', { name })]
    : ['away', t(maker ? 'status.away' : 'status.offlineThem', { name })];
  const tip = session.relay ? t('status.relayTip')
    : present && speed !== null && s.speed.need !== null ? t('status.barsTip', { speed: mbps(speed), need: mbps(s.speed.need) })
    : undefined;

  // Always on the page, so that a screen reader says what changes in it.
  const news = s.stage === 'countdown' ? `${s.startedBy === 'them' ? `${t('lobby.startedBy', { name })}. ` : ''}${t('lobby.countdown', { n: s.countdown ?? 1 })}`
    : s.start.allowed ? t('lobby.startKey')
    : s.movie ? `${t('lobby.tonight')}: ${s.movie.title}` : '';

  return (
    <div className="screen">
      <p className="sr-only" role="status">{news}</p>
      <TopBar night={night} snapshot={s} name={name} here={present} line={full ? null : { text: status, tip, mark }}
        rooms={<RoomsButton />} chatOpen={chatOpen} onChat={() => setChatOpen(true)} onMic={onMic} />
      {night && s.screen?.role === 'sharing' ? (
        <SharingScreen night={night} snapshot={s} name={name || t('name.unknown')} />
      ) : offline && s.stage === 'lobby' ? (
        <Offline name={name} onRetry={onRetry} />
      ) : noRoute && s.stage === 'lobby' ? (
        <NoRoute name={name} onRetry={onRetry} />
      ) : (
        <main className="screen__main lobby">
          {full && <div className="banner lobby-width" role="alert"><Icon name="warning" /><p className="banner__text">{t('lobby.roomFull')}</p></div>}
          {session.oldPage && <div className="banner lobby-width" role="alert"><Icon name="refresh" /><p className="banner__text">{t('lobby.oldPage')}</p></div>}
          {(noVideo || (s.role === 'viewer' && s.canPlay.you === false)) && (
            <div className="banner lobby-width" role="status"><Icon name="warning" /><p className="banner__text">{t(noVideo ? 'lobby.noVideo' : 'lobby.cantPlay', { name })}</p></div>
          )}
          {!micLater && <Mic mic={s.mic} name={name} onAllow={() => night?.askMic()} onLater={() => setMicLater(true)} />}
          {waited !== null && <OldLink name={name} current={record.key} onNewLink={onNewLink} />}
          <Marquee night={s} engine={night} name={name} present={here} linking={linking} waited={waited} choose={choose}
            changing={changing && !over} onChanging={setChanging} onFromStart={() => start(night, true)} />
          {s.role === 'host' && s.movie && s.canPlay.them === false && (
            <section className="check-card lobby-width" role="alert">
              <div><h2 className="mq">{t('fail.why')}</h2><p>{t('fail.them.body', { name })}</p><p>{t('fail.them.fix', { name })}</p></div>
            </section>
          )}
          {s.speed.warn && s.movie ? (
            <Slow onStream={() => night?.streamAnyway()} onSmaller={choose.files} />
          ) : (
            !s.failure && (
              <Ticket night={night} record={record} session={session} snapshot={s} inviteLink={inviteLink} present={here} takeFocus={!changing} />
            )
          )}
          {first && s.stage === 'lobby' && <p className="fine headphones"><PanelIcon name="headphones" size="sm" />{t('lobby.headphonesTip')}</p>}
        </main>
      )}
      <Owner />
      {night?.chat && panel !== 'history' && <LobbyChat chat={night.chat} seat={s.seat} name={name} open={chatOpen} onClose={() => setChatOpen(false)} />}
    </div>
  );
}

/**
 * One ticket for the two of them, with the button between: who made the room is always at the left and
 * white, on both laptops. While the other one isn't here, their end is torn off.
 */
function Ticket({ night, record, session, snapshot: s, inviteLink, present, takeFocus }: {
  night: Night | null; record: RoomRecord; session: SessionState; snapshot: NightSnapshot; inviteLink: string;
  /** Linked, or the link is being repaired. */
  present: boolean;
  /** Start may take the focus when it unlocks. */
  takeFocus: boolean;
}) {
  const { copied, failed, copy } = useCopy();
  const name = session.peerName || record.them;
  // F4: the viewer waiting for the one who made the room.
  const offlineView = record.role === 'joiner' && !present && s.role === 'viewer';
  const hostSeat: Seat = s.role === 'host' ? s.seat : s.seat === 'maker' ? 'joiner' : 'maker';

  const end = (seat: Seat) => {
    const mine = seat === s.seat;
    const here = mine || session.present;
    const host = seat === hostSeat;
    const done = host ? s.movie !== null && !s.checking && s.needFile === null : mine ? s.ready.you : s.ready.them;
    const not = host ? (mine && !s.checking ? 'stamp.pickMovie' : 'stamp.picking') : mine ? 'stamp.notReady' : 'stamp.gettingReady';
    return (
      <TicketEnd key={seat} seat={seat} here={here} name={mine ? t('lobby.you') : name || t('name.unknown')}>
        {here ? (
          <div className="long__under">
            {!mine && s.theirDeaf && <span className="long__deaf" title={t('lobby.theirDeaf', { name })}><Icon name="headphonesOff" /><span className="sr-only">{t('lobby.theirDeaf', { name })}</span></span>}
            {/* A new element when it becomes ready, so that the stamp lands. */}
            {offlineView ? null : done ? <span key="ready" className={`stamp mq is-landing${seat === 'joiner' ? ' stamp--tilt-right' : ''}`}>{t('stamp.ready')}</span>
              : <span key="not" className="sr-only">{t(not)}</span>}
          </div>
        ) : !offlineView && (
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => copy(inviteLink)}>
            <Icon name={copied ? 'check' : 'copy'} small />
            <span aria-live="polite">{copied ? t('created.copied') : t('lobby.copyInvite')}</span>
          </button>
        )}
        {mine && !host && done && s.stage === 'lobby' && <button type="button" className="link-btn long__undo" title={t('lobby.readyKey')} onClick={() => setReady(night, false)}>{t('lobby.notReadyBtn')}</button>}
        {!here && failed && <input className="input" readOnly aria-label={t('created.linkLabel')} value={inviteLink} onFocus={(e) => e.target.select()} />}
      </TicketEnd>
    );
  };
  return (
    <LongTicket ends={[end('maker'), end('joiner')]}><Go night={night} snapshot={s} name={name} takeFocus={takeFocus} /></LongTicket>
  );
}

/** Not `player`, which is not there yet: the whole page, and the player fills it when it comes. */
const goFull = () => {
  if (!document.fullscreenElement) void document.documentElement.requestFullscreen().catch(() => {});
};

/** Whoever presses it, also when both press at once and the other one's counts. */
function start(night: Night | null, fromBeginning = false): void {
  if (!night?.getSnapshot().start.allowed) return;
  goFull();
  night.start(fromBeginning);
}

/**
 * Ready is the last press Chrome is sure to get on this laptop before the movie starts, and it only goes
 * full screen on a press: so the page goes there now, and is there when the other person presses Start.
 */
function setReady(night: Night | null, ready: boolean): void {
  if (!night) return;
  night.setReady(ready);
  const now = night.getSnapshot();
  if (now.role !== 'viewer') return;
  if (now.ready.you) goFull();
  else if (!ready && !now.ready.you && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
}

/** The one button. What it waits for is said to a screen reader, and under the pointer. */
function Go({ night, snapshot: s, name, takeFocus }: { night: Night | null; snapshot: NightSnapshot; name: string; takeFocus: boolean }) {
  const button = useRef<HTMLButtonElement>(null);
  const counting = s.stage === 'countdown';
  const allowed = s.start.allowed && !counting;
  const getReady = s.role === 'viewer' && !s.ready.you && !counting;
  const can = getReady ? s.synced && s.movie !== null && s.canPlay.you !== false : allowed;

  // C3: both ready, Start has the focus.
  const may = useRef(takeFocus);
  may.current = takeFocus;
  useLayoutEffect(() => {
    if (allowed && may.current && !isTextField(document.activeElement) && !document.querySelector('dialog[open]') && !document.activeElement?.closest('.panel')) button.current?.focus();
  }, [allowed]);

  const waiting = s.start.waiting;
  const why = counting ? ''
    : getReady ? (can || waiting === null || waiting === 'ready' ? t('lobby.readyKey') : t(`lobby.waitFor.${waiting}`, { name }))
    : allowed ? (s.resume === null ? `${t('lobby.startHint', { name })} ${t('lobby.startKey')}` : `${t('lobby.carryHint', { name })} ${t('lobby.carryKey')}`)
    : waiting === null ? '' : t(`lobby.waitFor.${waiting}`, { name });
  return (
    <>
      <button ref={button} type="button" className="btn btn--ink" disabled={!can} title={why || undefined} aria-describedby="start-why" onClick={() => (getReady ? setReady(night, true) : start(night))}>
        <Big>{getReady ? t('lobby.ready') : s.resume === null ? t('lobby.start') : t('lobby.carryOn', { time: formatTime(s.resume) })}</Big>
      </button>
      <span id="start-why" className="sr-only">{why}</span>
    </>
  );
}

/** The microphone: said before Chrome asks, on one line under the ticket, and never in the way. */
function Mic({ mic, name, onAllow, onLater }: { mic: NightSnapshot['mic']; name: string; onAllow: () => void; onLater: () => void }) {
  if (mic === null || mic === 'on') return null;
  const text = mic === 'idle' || mic === 'asking' ? t('mic.ask', { name })
    : mic === 'blocked' ? t('mic.stepsLine')
    : mic === 'no-device' || mic === 'lost' ? t('mic.none')
    : t('mic.failed');
  return (
    <div className="ask lobby-width" role="status">
      <p>{mic === 'blocked' && <strong>{t('mic.blockedTitle')}. </strong>}{text}</p>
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
        <button type="button" className="btn btn--primary" onClick={onStream}><Big>{t('slow.streamAnyway')}</Big></button>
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
        <div className="empty__actions"><button type="button" className="btn btn--primary" onClick={onRetry}><Icon name="refresh" /><Big>{t('noroute.retry')}</Big></button></div>
      </div>
    </main>
  );
}

/** C9. */
function NoRoute({ name, onRetry }: { name: string; onRetry: () => void }) {
  return (
    <main className="screen__main screen__main--middle">
      <section className="ticket ticket--wide" aria-labelledby="lobby-h">
        <div className="ticket__main">
          <p className="ticket__eyebrow">{t('noroute.eyebrow', { name })}</p>
          <h1 id="lobby-h" className="ticket__title ticket__title--tabs mq">{t('noroute.title')}</h1>
          <p className="ticket__body">{t('noroute.body')}</p>
          <ol className="ticket__list ticket__list--steps"><li>{t('noroute.tip1')}</li><li>{t('noroute.tip2')}</li><li>{t('noroute.tip3')}</li></ol>
          <div className="actions">
            <button type="button" className="btn btn--ink" onClick={onRetry}><Icon name="refresh" /><Big>{t('noroute.retry')}</Big></button>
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
