// Pieces several screens share.
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import logo from '../../../docs/design/brand/popcornsync-logo.svg';
import { Icon } from './icons.tsx';
import type { Seat } from './night/messages.ts';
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
export const Owner = ({ children }: { children?: ReactNode }) => <footer className="owner"><span>{t('brand.owner')}</span>{children}</footer>;

const REPO = 'https://github.com/Shreyansh303/PopcornSync';

/** What a site has at the bottom. source: also where its code is. They open beside the page, so that nobody drops out of a room. */
export const SiteLinks = ({ source }: { source?: boolean }) => (
  <>
    {source && <a href={REPO} target="_blank" rel="noreferrer">{t('site.source')}</a>}
    <a href="privacy.html" target="_blank">{t('site.privacy')}</a>
    <a href="credits.html" target="_blank">{t('site.credits')}</a>
    <a href={`${REPO}/issues/new?template=problem.yml`} target="_blank" rel="noreferrer">{t('site.report')}</a>
  </>
);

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

/** One end of the long ticket: whose it is, and under the name what there is to say about them, if anything. */
export function TicketEnd({ seat, name, here = true, children }: { seat: Seat; name: string; here?: boolean; children?: ReactNode }) {
  return (
    <div role="listitem" className={`long__end long__end--${here ? (seat === 'maker' ? 'a' : 'b') : 'gone'}`}>
      <TicketName name={name} className="long__name" smallest={20} />
      {children}
    </div>
  );
}

/** One ticket for the two of them, with the one button between. ends: who made the room first, on both laptops. */
export function LongTicket({ ends, children }: { ends: [ReactNode, ReactNode]; children: ReactNode }) {
  return (
    <div className="long lobby-width" role="list" aria-label={t('lobby.who')}>
      {ends[0]}
      <div className="long__mid" role="listitem">{children}</div>
      {ends[1]}
    </div>
  );
}

/** A button for what is less important: words and a small icon, no box. */
export const Quieter = ({ icon, children, ...more }: { icon: Parameters<typeof Icon>[0]['name']; children: ReactNode; onClick: () => void; disabled?: boolean; 'data-change'?: boolean }) => (
  <button type="button" className="quiet-btn" {...more}><Icon name={icon} small /><span>{children}</span></button>
);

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
export function LinkField({ link, label, hint, copyLabel, copiedLabel }: { link: string; /** For a screen reader: the title over it says it already. */ label: string; hint: string; copyLabel: string; copiedLabel: string }) {
  const { copied, failed, copy } = useCopy();
  return (
    <div className="field">
      <label className="sr-only" htmlFor="invite-link">{label}</label>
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
