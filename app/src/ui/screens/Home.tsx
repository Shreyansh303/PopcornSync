// The first screen on a laptop that has rooms: a corridor, every room a pair of doors under its sign. All
// are shut and dark. The one pointed at (or focused) lights up; a click swings it open, and that is the way in.
import { useEffect, useRef, useState } from 'react';
import { formatTime } from '../../sync/notes.ts';
import { Icon } from '../icons.tsx';
import { parsePasted, type InviteLink } from '../link.ts';
import { Confirm } from '../panels/Confirm.tsx';
import { dayOf } from '../panels/history.ts';
import { PanelIcon } from '../panels/icons.tsx';
import { NewRoomDialog } from '../panels/NewRoom.tsx';
import { Brand, FieldError, Owner, TicketName, useCopy } from '../parts.tsx';
import { pageStore, type RoomRecord } from '../record.ts';
import type { KnownRoom } from '../rooms.ts';
import { spotsOf } from '../spots.ts';
import { t } from '../strings.ts';
import { keyErrorText } from './FirstRun.tsx';
import type { NewRoom } from './Setup.tsx';

const NEW = 'new';
/** How long a door swings before the room comes (ui.css: the leaves take 520 ms). */
const SWING_MS = 600;

function Door({ room, on, opening, onOpen, onRemove, linkOf }: { room: KnownRoom; on: boolean; opening: boolean; onOpen: () => void; onRemove: () => void; linkOf: (room: RoomRecord) => string }) {
  const { copied, failed, copy } = useCopy();
  const name = t('rooms.name', { name: room.them });
  const spot = spotsOf(pageStore(), room.key)[0];
  return (
    <li className="door" data-room={room.key} data-on={on || undefined} data-opening={opening || undefined}>
      <button type="button" className="door__go" aria-label={t('home.enter', { name })} aria-describedby={`door-${room.key}`} onClick={onOpen}>
        <span className="door__sign" title={name}><TicketName name={name} className="door__name" smallest={17} /></span>
        <span className="door__pair" aria-hidden="true"><i className="leaf" /><i className="leaf" /></span>
        <span id={`door-${room.key}`} className="door__text">
          <span className="door__what">{spot ? <><span className="door__title">{spot.title}</span>{t('home.stopped', { time: formatTime(spot.sec) })}</> : t('home.nothing')}</span>
          <span className="door__when">{room.usedAt > 0 && t('rooms.last', { day: dayOf(room.usedAt, Date.now()) })}</span>
        </span>
      </button>
      <div className="door__tools">
        <button type="button" className="btn btn--ghost btn--sm" aria-label={copied ? undefined : t('rooms.copyLabel', { name })} title={t('rooms.copy')} onClick={() => copy(linkOf(room))}>
          <PanelIcon name={copied ? 'check' : 'copy'} size="sm" /><span aria-live="polite">{copied ? t('created.copied') : t('rooms.copy')}</span>
        </button>
        <button type="button" className="btn btn--ghost btn--sm" aria-label={t('rooms.removeLabel', { name })} title={t('rooms.remove')} onClick={onRemove}><PanelIcon name="trash" size="sm" /><span>{t('rooms.remove')}</span></button>
      </div>
      {failed && <p className="door__failed" role="alert">{t('rooms.copyFailed')}</p>}
    </li>
  );
}

function JoinDialog({ onClose, onLink }: { onClose: () => void; onLink: (link: InviteLink) => void }) {
  const [value, setValue] = useState('');
  const [error, setError] = useState('');
  const go = () => {
    const link = parsePasted(value);
    if (link.key) onLink(link);
    else setError(keyErrorText(link.error!, ''));
  };
  return (
    <Confirm title={t('home.join')} body={t('home.joinBody')} keep={t('confirm.newRoom.cancel')} ok={t('home.joinOk')} onKeep={onClose} onOk={go}>
      <div className="field">
        <label className="field__label" htmlFor="home-link">{t('oldLink.label')}</label>
        <input id="home-link" className="input input--ticket" value={value} autoComplete="off" spellCheck={false} aria-invalid={error !== ''}
          aria-describedby={error ? 'home-link-error' : undefined} onChange={(e) => { setValue(e.target.value); setError(''); }} />
        {error && <FieldError id="home-link-error">{error}</FieldError>}
      </div>
    </Confirm>
  );
}

export function HomeScreen({ rooms, linkOf, onOpen, onRemove, onNew, onLink }: {
  rooms: KnownRoom[];
  linkOf: (room: RoomRecord) => string;
  onOpen: (room: KnownRoom) => void;
  onRemove: (key: string) => void;
  onNew: (room: NewRoom) => void;
  onLink: (link: InviteLink) => void;
}) {
  const [asking, setAsking] = useState<KnownRoom | 'new' | 'join' | null>(null);
  /** Pointed at or focused, whichever came last: a mouse left lying on a door doesn't hold up the keyboard. */
  const [chosen, setChosen] = useState<string | null>(null);
  /** Clicked: its door is swinging open. */
  const [opening, setOpening] = useState<KnownRoom | null>(null);
  const list = useRef<HTMLUListElement>(null);
  const count = useRef(rooms.length);
  const enter = useRef(onOpen);
  enter.current = onOpen;
  const removing = asking !== null && typeof asking === 'object' ? asking : null;
  const on = opening?.key ?? removing?.key ?? chosen;

  useEffect(() => {
    if (!opening) return;
    const timer = window.setTimeout(() => enter.current(opening), matchMedia('(prefers-reduced-motion: reduce)').matches ? 0 : SWING_MS);
    return () => window.clearTimeout(timer);
  }, [opening]);

  // When the room that had the focus was removed. Not at the start: no door is chosen before anyone chose.
  useEffect(() => {
    if (count.current === rooms.length) return;
    count.current = rooms.length;
    if (document.activeElement === document.body) list.current?.querySelector<HTMLElement>('.door__go')?.focus();
  }, [rooms.length]);

  const doorOf = (target: EventTarget) => (target as HTMLElement).closest<HTMLElement>('.door')?.dataset.room ?? null;
  return (
    <div className="screen">
      <header className="topbar">
        <Brand />
        <span className="topbar__spacer" />
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => setAsking('join')}>{t('home.join')}</button>
      </header>
      <main className="screen__main hall">
        <h1 className="sr-only">{t('rooms.title')}</h1>
        <ul ref={list} className="hall__doors" data-many={rooms.length > 3 || undefined} data-opening={opening !== null || undefined}
          // Only a mouse that really moved: Chrome also sends these when something moves under a still one.
          onPointerMove={(e) => { if (e.movementX || e.movementY) setChosen(doorOf(e.target)); }} onPointerLeave={() => setChosen(doorOf(document.activeElement!))}
          onFocus={(e) => setChosen(doorOf(e.target))}>
          {rooms.map((r) => <Door key={r.key} room={r} on={r.key === on} opening={r === opening} linkOf={linkOf} onOpen={() => setOpening((now) => now ?? r)} onRemove={() => setAsking(r)} />)}
          <li className="door door--new" data-room={NEW} data-on={on === NEW || undefined}>
            <button type="button" className="door__go" aria-label={t('settings.newRoomBtn')} onClick={() => setAsking('new')}>
              <span className="door__sign"><TicketName name={t('home.new')} className="door__name" smallest={17} /></span>
              <span className="door__pair" aria-hidden="true"><Icon name="plus" /></span>
              <span className="door__text"><span className="door__what">{t('home.newHint')}</span></span>
            </button>
          </li>
        </ul>
      </main>
      <Owner />
      {asking === 'new' && <NewRoomDialog me={rooms[0]?.me ?? ''} onKeep={() => setAsking(null)} onMake={onNew} />}
      {asking === 'join' && <JoinDialog onClose={() => setAsking(null)} onLink={onLink} />}
      {removing && (
        <Confirm title={t('confirm.remove.title', { name: removing.them })} body={t('confirm.remove.body', { name: removing.them })}
          keep={t('confirm.remove.keep')} ok={t('confirm.remove.ok')} icon="trash" onKeep={() => setAsking(null)}
          onOk={() => { onRemove(removing.key); setAsking(null); }} />
      )}
    </div>
  );
}
