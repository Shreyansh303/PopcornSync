// Pieces several screens share.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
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

/** The words on a button with marquee letters: centred by their capitals (ui.css, .btn__label). live: said when they change. */
export function Big({ children, live }: { children: ReactNode; live?: boolean }) {
  return <span className="btn__label" aria-live={live ? 'polite' : undefined}>{children}</span>;
}

/** Whose site it is: at the bottom of every screen but the movie's. */
export const Owner = () => <footer className="owner">{t('brand.owner')}</footer>;

/** A screen with the brand on top and one thing in the middle. */
export function Centred({ children, foot }: { children: ReactNode; foot?: string }) {
  return (
    <div className="screen screen--centred">
      <header><Brand large /></header>
      <main className="screen__main">{children}</main>
      {foot && <p className="screen__foot">{foot}</p>}
      <Owner />
    </div>
  );
}

/** The smallest letters of a name on a ticket, in px. A name too wide even for these breaks into lines. */
const SMALLEST_NAME = 26;

/**
 * The name on an "Admit one" ticket, or over a door (screens/Home.tsx): on one line, in smaller letters when it is too wide. Measured, since the
 * marquee font is another one on macOS than on Windows, and wider.
 */
export function TicketName({ name, className = 'person__name', smallest = SMALLEST_NAME }: { name: string; className?: string; smallest?: number }) {
  const el = useRef<HTMLSpanElement>(null);
  useLayoutEffect(() => {
    const span = el.current;
    const ticket = span?.parentElement;
    if (!span || !ticket) return;
    const fit = () => {
      span.style.fontSize = '';
      const room = span.clientWidth;
      const size = parseFloat(getComputedStyle(span).fontSize);
      Object.assign(span.style, { position: 'absolute', whiteSpace: 'nowrap', width: 'max-content' });
      const needed = span.offsetWidth + 1; // offsetWidth is rounded
      Object.assign(span.style, { position: '', whiteSpace: '', width: '' });
      if (needed > room) span.style.fontSize = `${Math.max(smallest, Math.floor((size * room) / needed))}px`;
    };
    fit();
    let width = ticket.clientWidth;
    const watch = new ResizeObserver(() => {
      if (ticket.clientWidth === width) return; // only its height changed, by the fit itself
      width = ticket.clientWidth;
      fit();
    });
    watch.observe(ticket);
    return () => watch.disconnect();
  }, [name, smallest]);
  return <span ref={el} className={`${className} mq`}>{name}</span>;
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
          <Big live>{copied ? copiedLabel : copyLabel}</Big>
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
