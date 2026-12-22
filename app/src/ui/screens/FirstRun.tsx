// The viewer's first open: the invite (A1/A2) and what can stand in its way (A3, A4, A5).
import { useState, type FormEvent } from 'react';
import { chromeVersion, type LaptopCheck } from '../browser.ts';
import { Icon } from '../icons.tsx';
import type { KeyError } from '../key.ts';
import { parsePasted, type InviteLink } from '../link.ts';
import { Big, Centred, FieldError, LinkField } from '../parts.tsx';
import { t } from '../strings.ts';
import { cleanText, MAX_NAME } from '../text.ts';

export function keyErrorText(e: KeyError, name: string): string {
  if (e.error === 'short') return e.n === 1 ? t('key.errShort') : t('key.errShortMany', { n: e.n });
  if (e.error === 'long') return e.n === 1 ? t('key.errLongOne') : t('key.errLong', { n: e.n });
  return e.error === 'typo' ? t('key.errTypo', { name }) : t('key.errEmpty');
}

/**
 * A1/A2 in one. Whether the other person is here can't be asked without joining (which would show
 * this person as arriving and take the seat), so the screen says neither.
 */
export function InviteScreen({ link, savedName, current, renews, onJoin, onKeep }: {
  link: InviteLink;
  savedName: string;
  /** The room this laptop is in already: the other person's name (may be empty), or null. */
  current: string | null;
  /** This is a new link to a room this laptop has, and takes its place: the name in that room. Null: another room; undefined: not known yet. */
  renews: string | null | undefined;
  onJoin: (name: string) => void;
  onKeep: () => void;
}) {
  const [name, setName] = useState(savedName);
  const [empty, setEmpty] = useState(false);
  const them = link.name;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const clean = cleanText(name, MAX_NAME);
    if (clean) onJoin(clean);
    else setEmpty(true);
  };
  return (
    <Centred foot={t('invite.privacy', { name: them })}>
      <section className="ticket ticket--tall" aria-labelledby="invite-h">
        <div className="ticket__main">
          {them && <p className="ticket__eyebrow">{t('invite.eyebrow', { name: them })}</p>}
          <h1 id="invite-h" className="ticket__title mq">{them ? t('invite.title', { name: them }) : t('invite.noName')}</h1>
          <p className="ticket__body">{t('invite.body')}</p>
          <form className="field" onSubmit={submit} noValidate>
            <label className="field__label" htmlFor="invite-name">{t('invite.nameLabel')}</label>
            <div className="input-row">
              <input id="invite-name" className="input input--ticket" value={name} maxLength={MAX_NAME} autoFocus autoComplete="nickname"
                aria-invalid={empty} aria-describedby={[empty && 'invite-empty', current !== null && 'invite-other', 'invite-hint'].filter(Boolean).join(' ')} onFocus={(e) => e.target.select()} onChange={(e) => { setName(e.target.value); setEmpty(false); }} />
              <button className="btn btn--ink btn--named"><span>{t('invite.join', { name: them })}</span></button>
            </div>
            {empty && <FieldError id="invite-empty">{t('invite.nameEmpty', { name: them })}</FieldError>}
            {current !== null && (
              <p id="invite-other" className="replaces">
                {typeof renews === 'string' ? t('invite.renews', { name: renews })
                  : renews === null && (current ? t('invite.beside', { name: current }) : t('invite.besideOwn'))}{' '}
                <button type="button" className="link-btn" onClick={onKeep}>{t('invite.keep')}</button>
              </p>
            )}
            <p id="invite-hint" className="field__hint">{t('invite.nameHint', { name: them })}</p>
          </form>
        </div>
        <aside className="ticket__stub" aria-label={t('invite.stubTitle')}>
          <p className="ticket__stub-title mq">{t('invite.stubTitle')}</p>
          <div className="seats" aria-hidden="true"><span /><span /></div>
          <ol className="ticket__list ticket__list--steps">
            <li>{t('invite.step1', { name: them })}</li>
            <li>{t('invite.step2', { name: them })}</li>
            <li>{t('invite.step3')}</li>
          </ol>
          <p className="stub-text">{t('invite.maybeAbsent', { name: them })}</p>
          {link.note && <p className="stub-fine">{t('invite.noteFrom', { name: them, note: link.note })}</p>}
        </aside>
      </section>
    </Centred>
  );
}

/** A3: the key is missing or wrong. */
export function KeyScreen({ link, onKey, onKeep }: { link: InviteLink; onKey: (link: InviteLink) => void; /** Back to the saved room, if there is one. */ onKeep: (() => void) | null }) {
  const [value, setValue] = useState(link.raw);
  const [error, setError] = useState<KeyError | null>(link.error?.error === 'empty' ? null : link.error);
  const them = link.name;
  const submit = (e: FormEvent) => {
    e.preventDefault();
    const pasted = parsePasted(value);
    if (pasted.key) onKey({ ...pasted, name: pasted.name || link.name, you: pasted.you || link.you, note: pasted.note || link.note });
    else setError(pasted.error);
  };
  return (
    <Centred>
      <section className="ticket ticket--tall" aria-labelledby="key-h">
        <div className="ticket__main">
          <p className="ticket__eyebrow">{t('key.eyebrow')}</p>
          <h1 id="key-h" className="ticket__title ticket__title--key mq">{t('key.title')}</h1>
          <p className="ticket__body">{t('key.body', { name: them })}</p>
          <form className="field" onSubmit={submit} noValidate>
            <label className="field__label" htmlFor="key-input">{t('key.label')}</label>
            <div className="input-row">
              <input id="key-input" className="input input--ticket key key--input" value={value} autoFocus autoComplete="off" spellCheck={false}
                aria-invalid={error !== null} aria-describedby={error ? 'key-error' : undefined} onChange={(e) => { setValue(e.target.value); setError(null); }} />
              <button className="btn btn--ink"><Big>{t('key.submit')}</Big></button>
            </div>
            {error && <FieldError id="key-error">{keyErrorText(error, them)}</FieldError>}
            {onKeep && <p className="replaces"><button type="button" className="link-btn" onClick={onKeep}>{t('invite.keep')}</button></p>}
          </form>
        </div>
        <aside className="ticket__stub" aria-label={t('key.stubTitle')}>
          <p className="ticket__stub-title mq">{t('key.stubTitle')}</p>
          <p className="stub-body">{t('key.stubBody', { name: them })}</p>
          <p className="stub-fine">{t('key.stubHint')}</p>
        </aside>
      </section>
    </Centred>
  );
}

/** A4: Safari or Firefox, or a phone. The page keeps the whole link, key and all. */
export function BrowserScreen({ url, name, phone }: { url: string; name: string; phone: boolean }) {
  return (
    <Centred>
      <section className="ticket" aria-labelledby="browser-h">
        <div className="ticket__main">
          <p className="ticket__eyebrow">{t('browser.eyebrow', { name })}</p>
          <h1 id="browser-h" className="ticket__title mq">{t(phone ? 'phone.title' : 'browser.title')}</h1>
          <p className="ticket__body">{t(phone ? 'phone.body' : 'browser.body')}</p>
          <LinkField link={url} label={t('browser.linkLabel')} hint={t(phone ? 'phone.hint' : 'browser.hint')} copyLabel={t('browser.copy')} copiedLabel={t('browser.copied')} />
        </div>
        <aside className="ticket__stub" aria-label={t('browser.stubTitle')}>
          <p className="ticket__stub-title mq">{t('browser.stubTitle')}</p>
          <p className="stub-body">{t('browser.stubBody')}</p>
          <p className="stub-fine">{t('browser.stubAccount')}</p>
        </aside>
      </section>
    </Centred>
  );
}

/** A5: this laptop can't play 4K HDR video. */
export function CodecScreen({ name, check, retried, onRetry, onJoinAnyway }: { name: string; check: LaptopCheck; retried: boolean; onRetry: () => void; onJoinAnyway: () => void }) {
  const version = chromeVersion(navigator.userAgent);
  const rows = [
    ...(version ? [{ label: t('codec.checkChrome', { version }), ok: true }] : []),
    { label: t('codec.checkSound'), ok: check.sound },
    { label: t('codec.checkVideo'), ok: check.video },
  ];
  return (
    <Centred>
      <section className="ticket" aria-labelledby="codec-h">
        <div className="ticket__main">
          <p className="ticket__eyebrow">{t('codec.eyebrow', { name })}</p>
          <h1 id="codec-h" className="ticket__title ticket__title--codec mq">{t('codec.title')}</h1>
          <p className="ticket__body">{t('codec.body', { name })}</p>
          <div className="actions">
            <button type="button" className="btn btn--ink" autoFocus onClick={onRetry}><Icon name="refresh" /><Big>{t('codec.retry')}</Big></button>
            <button type="button" className="btn btn--ink-outline" onClick={onJoinAnyway}>{t('codec.continue')}</button>
          </div>
          <p className="field__hint" aria-live="polite">{retried ? t('codec.stillNo') : t('codec.continueHint', { name })}</p>
        </div>
        <aside className="ticket__stub" aria-label={t('codec.stubTitle')}>
          <p className="ticket__stub-title mq">{t('codec.stubTitle')}</p>
          <ul className="checks checks--ticket">
            {rows.map((r) => (
              <li key={r.label} className={r.ok ? undefined : 'is-failed'}>
                <Icon name={r.ok ? 'check' : 'close'} />
                {r.label}
                <span className="sr-only">: {t(r.ok ? 'codec.checkPassed' : 'codec.checkFailed')}</span>
              </li>
            ))}
          </ul>
          <p className="stub-fine">{t('codec.howToUpdate')}</p>
        </aside>
      </section>
    </Centred>
  );
}
