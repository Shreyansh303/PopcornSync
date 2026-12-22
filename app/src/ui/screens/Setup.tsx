// Making the room, once: B1 and B2.
import { useState, type FormEvent } from 'react';
import { Icon } from '../icons.tsx';
import { formatKey } from '../key.ts';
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
        <form className="ticket__main" onSubmit={submit} noValidate>
          <p className="ticket__eyebrow">{t('setup.eyebrow')}</p>
          <h1 id="setup-h" className="ticket__title mq">{t('setup.title')}</h1>
          <p className="ticket__body">{t('setup.body')}</p>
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
          <div><button className="btn btn--ink btn--lg"><Big>{t('setup.submit')}</Big></button></div>
        </form>
        <aside className="ticket__stub" aria-label={t('setup.stubTitle')}>
          <p className="ticket__stub-title mq">{t('setup.stubTitle')}</p>
          <ol className="ticket__list ticket__list--steps">
            <li>{t('setup.step1')}</li>
            <li>{t('setup.step2', { name })}</li>
            <li>{t('setup.step3')}</li>
            <li>{t('setup.step4')}</li>
          </ol>
          <p className="stub-fine">{t('setup.stubNote')}</p>
        </aside>
      </section>
    </Centred>
  );
}

export function CreatedScreen({ link, roomKey, name, onLobby }: { link: string; roomKey: string; name: string; onLobby: () => void }) {
  return (
    <Centred>
      <section className="ticket ticket--wide" aria-labelledby="created-h">
        <div className="ticket__main">
          <p className="ticket__eyebrow">{t('created.eyebrow')}</p>
          <h1 id="created-h" className="ticket__title ticket__title--key mq">{name ? t('created.title', { name }) : t('created.titleNoName')}</h1>
          <LinkField link={link} label={t('created.linkLabel')} hint={t('created.linkHint', { name })} copyLabel={t('created.copy')} copiedLabel={t('created.copied')} />
          <div className="field">
            <span className="field__label">{t('created.keyLabel')}</span>
            <p className="key key--shown">{formatKey(roomKey)}</p>
          </div>
          <div className="warning-box">
            <Icon name="lock" />
            <p><strong>{t('created.warnTitle')}</strong> {t('created.warnBody', { name })}</p>
          </div>
        </div>
        <aside className="ticket__stub" aria-label={t('created.nextTitle')}>
          <p className="ticket__stub-title mq">{t('created.nextTitle')}</p>
          <p className="stub-body">{t('created.nextBody', { name })}</p>
          <button type="button" className="btn btn--ink stub-action" onClick={onLobby}><Big>{t('created.next')}</Big></button>
        </aside>
      </section>
    </Centred>
  );
}
