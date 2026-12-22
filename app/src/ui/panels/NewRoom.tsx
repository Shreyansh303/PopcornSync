// E7: a new room from Settings. It asks what the first one asked (screens/Setup.tsx), filled in as it is now.
import { useRef, useState } from 'react';
import type { RoomRecord } from '../record.ts';
import { FieldError } from '../parts.tsx';
import type { NewRoom } from '../screens/Setup.tsx';
import { t } from '../strings.ts';
import { cleanText, MAX_NAME, MAX_NOTE } from '../text.ts';
import { Confirm } from './Confirm.tsx';

export function NewRoomDialog({ record, name, onKeep, onMake }: { record: RoomRecord; name: string; onKeep: () => void; onMake: (room: NewRoom) => void }) {
  const [me, setMe] = useState(record.me);
  const [them, setThem] = useState(name);
  const [note, setNote] = useState(record.role === 'maker' ? record.note : ''); // the other's note is not this person's to send
  const [empty, setEmpty] = useState(false);
  const mine = useRef<HTMLInputElement>(null);
  const make = () => {
    const clean = cleanText(me, MAX_NAME);
    if (clean) return onMake({ me: clean, them: cleanText(them, MAX_NAME), note: cleanText(note, MAX_NOTE) });
    setEmpty(true);
    mine.current?.focus();
  };
  const optional = <span className="optional">{t('setup.optional')}</span>;
  return (
    <Confirm title={t('confirm.newRoom.title')} body={t('confirm.newRoom.body', { name })} keep={t('confirm.newRoom.cancel')} ok={t('confirm.newRoom.ok')} onKeep={onKeep} onOk={make}>
      <div className="pair">
        <div className="field">
          <label className="field__label" htmlFor="new-you">{t('setup.youLabel')}</label>
          <input ref={mine} id="new-you" className="input input--ticket" value={me} maxLength={MAX_NAME} autoComplete="nickname"
            aria-invalid={empty} aria-describedby={empty ? 'new-empty' : undefined} onFocus={(e) => e.target.select()} onChange={(e) => { setMe(e.target.value); setEmpty(false); }} />
          {empty && <FieldError id="new-empty">{t('setup.nameEmpty', { name: cleanText(them, MAX_NAME) })}</FieldError>}
        </div>
        <div className="field">
          <label className="field__label" htmlFor="new-them">{t('setup.themLabel')} {optional}</label>
          <input id="new-them" className="input input--ticket" value={them} maxLength={MAX_NAME} autoComplete="off" onFocus={(e) => e.target.select()} onChange={(e) => setThem(e.target.value)} />
        </div>
      </div>
      <div className="field">
        <label className="field__label" htmlFor="new-note">{t('setup.noteLabel')} {optional}</label>
        <input id="new-note" className="input input--ticket" value={note} maxLength={MAX_NOTE} autoComplete="off" placeholder={t('setup.notePlaceholder')} onChange={(e) => setNote(e.target.value)} />
      </div>
    </Confirm>
  );
}
