// Every room of this laptop: one press goes back into any of them, and each has its link at hand.
import { useState } from 'react';
import { formatTime } from '../../sync/notes.ts';
import { Icon } from '../icons.tsx';
import { useCopy } from '../parts.tsx';
import { pageStore } from '../record.ts';
import type { KnownRoom } from '../rooms.ts';
import { spotsOf } from '../spots.ts';
import { t } from '../strings.ts';
import { Confirm } from './Confirm.tsx';
import { usePanels } from './context.ts';
import { dayOf } from './history.ts';
import { PanelIcon } from './icons.tsx';
import { NewRoomDialog } from './NewRoom.tsx';

function RoomRow({ room, name, here, onRemove }: { room: KnownRoom; name: string; here: boolean; onRemove: () => void }) {
  const { linkOf, onOpenRoom } = usePanels();
  const { copied, failed, copy } = useCopy();
  const spot = spotsOf(pageStore(), room.key)[0];
  return (
    <li className="setting room" aria-current={here || undefined}>
      <div className="room__head">
        <h3 className="room__name mq">{t('rooms.name', { name })}</h3>
        <span className="setting__desc">{here ? t('rooms.here') : room.usedAt > 0 && t('rooms.last', { day: dayOf(room.usedAt, Date.now()) })}</span>
      </div>
      {spot && <p className="room__spot"><Icon name="film" small />{t('rooms.spot', { time: formatTime(spot.sec), title: spot.title })}</p>}
      <div className="setting__row room__actions">
        {!here && <button type="button" className="btn btn--secondary btn--sm" aria-label={t('rooms.openLabel', { name })} onClick={() => onOpenRoom(room)}>{t('rooms.open')}</button>}
        <button type="button" className="btn btn--ghost btn--sm" aria-label={copied ? undefined : t('rooms.copyLabel', { name })} onClick={() => copy(linkOf(room))}>
          <PanelIcon name={copied ? 'check' : 'copy'} size="sm" /><span aria-live="polite">{copied ? t('created.copied') : t('rooms.copy')}</span>
        </button>
        {!here && <button type="button" className="btn btn--ghost btn--sm" aria-label={t('rooms.removeLabel', { name })} onClick={onRemove}><PanelIcon name="trash" size="sm" />{t('rooms.remove')}</button>}
      </div>
      {failed && <p className="setting__desc" role="alert">{t('rooms.copyFailed')}</p>}
    </li>
  );
}

export function Rooms() {
  const { rooms, record, name, close, onNewRoom, onRemoveRoom } = usePanels();
  const [asking, setAsking] = useState<KnownRoom | 'new' | null>(null);
  return (
    <>
      <div className="panel__body">
        <ul className="rooms">
          {rooms.map((r) => {
            const here = r.key === record.key;
            return <RoomRow key={r.key} room={r} here={here} name={here ? name : r.them} onRemove={() => setAsking(r)} />;
          })}
        </ul>
      </div>
      <footer className="panel__footer">
        <div><button type="button" className="btn btn--secondary btn--sm" onClick={() => setAsking('new')}><PanelIcon name="plus" size="sm" />{t('settings.newRoomBtn')}</button></div>
        <p className="fine panel__private"><PanelIcon name="lock" size="sm" />{t('rooms.saved')}</p>
      </footer>
      {asking === 'new' && (
        <NewRoomDialog me={record.me} onKeep={() => setAsking(null)}
          onMake={(room) => {
            setAsking(null);
            close();
            onNewRoom(room);
          }} />
      )}
      {asking !== null && asking !== 'new' && (
        <Confirm title={t('confirm.remove.title', { name: asking.them })} body={t('confirm.remove.body', { name: asking.them })}
          keep={t('confirm.remove.keep')} ok={t('confirm.remove.ok')} icon="trash"
          onKeep={() => setAsking(null)}
          onOk={() => {
            onRemoveRoom(asking.key);
            setAsking(null);
            document.querySelector<HTMLElement>('.panel__close')?.focus(); // the button that asked is gone
          }} />
      )}
    </>
  );
}
