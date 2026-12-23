// Making the room, once: B1 and B2.
import { useState, type FormEvent } from 'react';
import { Big, Centred, FieldError, LinkField } from '../parts.tsx';
import { t } from '../strings.ts';
import { cleanText, MAX_NAME, MAX_NOTE } from '../text.ts';

export interface NewRoom { me: string; them: string; note: string }

export function SetupScreen({ onMake }: { onMake: (room: NewRoom) => void }) {
  const [me, setMe] = useState('');
  const [them, setThem] = useState('');
  const [note, setNote] = useState('');
  const [empty, setEmpty] = useState(false);
  const name = cleanText(them, MAX_NAME);
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const mine = cleanText(me, MAX_NAME);
    if (mine) onMake({ me: mine, them: name, note: cleanText(note, MAX_NOTE) });
    else setEmpty(true);
  };
  const optional = <span className="optional">{t('setup.optional')}</span>;
  return (
    <Centred>
      <section className="ticket" aria-labelledby="setup-h">
        <form id="setup" className="ticket__main" onSubmit={submit} noValidate>
          <h1 id="setup-h" className="ticket__title mq">{t('setup.title')}</h1>
          <div className="pair">
            <div className="field">
              <label className="field__label" htmlFor="setup-you">{t('setup.youLabel')}</label>
              <input id="setup-you" className="input input--ticket" value={me} maxLength={MAX_NAME} autoFocus autoComplete="nickname"
                aria-invalid={empty} aria-describedby={empty ? 'setup-empty' : undefined} onChange={(e) => { setMe(e.target.value); setEmpty(false); }} />
              {empty && <FieldError id="setup-empty">{t('setup.nameEmpty', { name })}</FieldError>}
            </div>
            <div className="field">
              <label className="field__label" htmlFor="setup-them">{t('setup.themLabel')} {optional}</label>
              <input id="setup-them" className="input input--ticket" value={them} maxLength={MAX_NAME} autoComplete="off" onChange={(e) => setThem(e.target.value)} />
            </div>
          </div>
          <div className="field">
            <label className="field__label" htmlFor="setup-note">{t('setup.noteLabel')} {optional}</label>
            <input id="setup-note" className="input input--ticket" value={note} maxLength={MAX_NOTE} autoComplete="off" placeholder={t('setup.notePlaceholder')} onChange={(e) => setNote(e.target.value)} />
          </div>
        </form>
        <aside className="ticket__stub ticket__stub--go">
          <button form="setup" className="btn btn--ink"><Big>{t('setup.submit')}</Big></button>
        </aside>
      </section>
    </Centred>
  );
}

export function CreatedScreen({ link, name, onLobby }: { link: string; name: string; onLobby: () => void }) {
  return (
    <Centred>
      <section className="ticket ticket--wide" aria-labelledby="created-h">
        <div className="ticket__main">
          <h1 id="created-h" className="ticket__title ticket__title--key mq">{name ? t('created.title', { name }) : t('created.titleNoName')}</h1>
          <LinkField link={link} label={t('created.linkLabel')} hint={t('created.linkHint', { name })} copyLabel={t('created.copy')} copiedLabel={t('created.copied')} />
        </div>
        <aside className="ticket__stub ticket__stub--go">
          <button type="button" className="btn btn--ink" onClick={onLobby}><Big>{t('created.next')}</Big></button>
        </aside>
      </section>
    </Centred>
  );
}
