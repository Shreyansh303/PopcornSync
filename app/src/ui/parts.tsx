// Pieces several screens share.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import logo from '../../../docs/design/brand/popcornsync-logo.svg';
import { Icon } from './icons.tsx';
import { t } from './strings.ts';

export function Brand({ large }: { large?: boolean }) {
  return (
    <span className={large ? 'brand brand--lg' : 'brand'}>
      <img className="brand__logo" src={logo} alt="" />
      <span className="brand__sign mq">{t('brand.name')}</span>
    </span>
  );
}

/** A screen with the brand on top and one thing in the middle. */
export function Centred({ children, foot }: { children: ReactNode; foot?: string }) {
  return (
    <div className="screen screen--centred">
      <header><Brand large /></header>
      <main className="screen__main">{children}</main>
      {foot && <p className="screen__foot">{foot}</p>}
    </div>
  );
}

/** The clipboard, with "Copied" for 2 s. `failed`: the browser refused. */
export function useCopy(): { copied: boolean; failed: boolean; copy: (text: string) => void } {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const timer = useRef<number | undefined>(undefined);
  useEffect(() => () => window.clearTimeout(timer.current), []);
  const copy = (text: string) => {
    void (async () => {
      try {
        await navigator.clipboard.writeText(text);
        setState('copied');
        window.clearTimeout(timer.current);
        timer.current = window.setTimeout(() => setState('idle'), 2000);
      } catch {
        setState('failed');
      }
    })();
  };
  return { copied: state === 'copied', failed: state === 'failed', copy };
}

/** A read-only invite link with its copy button. */
export function LinkField({ link, label, hint, copyLabel, copiedLabel }: { link: string; label: string; hint: string; copyLabel: string; copiedLabel: string }) {
  const { copied, failed, copy } = useCopy();
  return (
    <div className="field">
      <label className="field__label" htmlFor="invite-link">{label}</label>
      <div className="input-row">
        <input id="invite-link" className="input input--ticket" readOnly value={link} onFocus={(e) => e.target.select()} />
        <button type="button" className="btn btn--ink" autoFocus onClick={() => copy(link)}>
          <Icon name={copied ? 'check' : 'copy'} />
          <span aria-live="polite">{copied ? copiedLabel : copyLabel}</span>
        </button>
      </div>
      {failed && <p className="field__error" role="alert"><Icon name="warning" small />{t('created.copyFailed')}</p>}
      <p className="field__hint">{hint}</p>
    </div>
  );
}

export function FieldError({ id, children }: { id: string; children: string }) {
  return (
    <p id={id} className="field__error" role="alert">
      <Icon name="warning" small />
      {children}
    </p>
  );
}
