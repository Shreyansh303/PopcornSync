// The door between the two (net/door.ts): someone on a laptop this room does not know asks to come in. In the
// lobby a ticket over everything, during a movie a strip at the top that leaves the picture alone. And the
// other side of it: outside, until the person inside says yes, or no.
import { useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import type { DoorView } from '../../net/room.ts';
import { PAGE_TITLE } from '../evening/title.ts';
import { Big, Centred, TicketName } from '../parts.tsx';
import { t } from '../strings.ts';
import { cleanText, MAX_NAME } from '../text.ts';

/** A name longer than this is left off the button. */
const NAME_ON_BUTTON = 12;

/** The two leaves with their round windows: lit, or lit with someone behind one of them, or dark. */
function Doors({ look }: { look: 'lit' | 'someone' | 'dark' }) {
  return (
    <div className={`doorway doorway--${look}`} aria-hidden="true">
      <i className="leaf">{look === 'someone' && <span className="doorway__head" />}</i><i className="leaf" />
    </div>
  );
}

interface AskProps {
  door: DoorView;
  onAnswer: (letIn: boolean) => void;
}

const nameOf = (door: DoorView) => cleanText(door.name, MAX_NAME) || t('knock.someone');

/** The tab says so too: whoever sent a link is often in another one, waiting. */
function useKnockTitle(name: string) {
  useEffect(() => {
    document.title = t('knock.title', { name });
    return () => { document.title = PAGE_TITLE; };
  }, [name]);
}

export function KnockTicket({ door, onAnswer }: AskProps) {
  const name = nameOf(door);
  const dialog = useRef<HTMLDialogElement>(null);
  const title = useRef<HTMLHeadingElement>(null);
  useKnockTitle(name);
  useLayoutEffect(() => {
    const d = dialog.current!;
    d.showModal();
    // Not on a button: it comes unasked, maybe in the middle of a word being typed.
    title.current!.focus();
    return () => d.close();
  }, []);
  return (
    <dialog ref={dialog} className="knock" role="alertdialog" aria-labelledby="knock-h" aria-describedby="knock-b knock-n"
      onCancel={(e) => { e.preventDefault(); onAnswer(false); }} onKeyDown={(e) => e.stopPropagation()}>
      <div className="knock__scene"><Doors look="someone" /></div>
      <div className="knock__main">
        <h2 ref={title} id="knock-h" className="knock__title mq" tabIndex={-1}>{t('knock.title', { name })}</h2>
        <p id="knock-b">{t('knock.body')}</p>
        <div className="knock__check">
          <span className="plate mq">{door.number}</span>
          <p id="knock-n">{t('knock.check', { name })}<span className="sr-only"> {door.number}</span></p>
        </div>
        <div className="knock__actions">
          <button type="button" className="btn btn--ink-outline" onClick={() => onAnswer(false)}>{t('knock.no')}</button>
          <button type="button" className="btn btn--ink" data-let-in onClick={() => onAnswer(true)}><Big>{name.length > NAME_ON_BUTTON ? t('knock.yesShort') : t('knock.yes', { name })}</Big></button>
        </div>
      </div>
    </dialog>
  );
}

/** Whatever fills the screen; what is outside of it cannot be seen. */
function useFullElement(): Element | null {
  const [el, setEl] = useState(() => document.fullscreenElement);
  useEffect(() => {
    const update = () => setEl(document.fullscreenElement);
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  return el;
}

export function KnockStrip({ door, onAnswer }: AskProps) {
  const name = nameOf(door);
  const full = useFullElement();
  useKnockTitle(name);
  // Space and Enter press its buttons; they do not play the movie behind it.
  const own = (e: KeyboardEvent) => { if (e.key === ' ' || e.key === 'Enter') e.stopPropagation(); };
  return createPortal(
    <section className="knock-strip" role="alert" aria-label={t('knock.title', { name })} onKeyDown={own} onPointerDown={(e) => e.stopPropagation()} onClick={(e) => e.stopPropagation()}>
      <Doors look="someone" />
      <div className="knock-strip__text">
        <p className="knock-strip__title mq">{t('knock.title', { name })}</p>
        <p>{t('knock.strip')} <strong>{door.number}</strong></p>
      </div>
      <button type="button" className="btn btn--ink-outline" onClick={() => onAnswer(false)}>{t('knock.later')}</button>
      <button type="button" className="btn btn--ink" data-let-in onClick={() => onAnswer(true)}><Big>{t('knock.yesShort')}</Big></button>
    </section>,
    full && full !== document.documentElement ? full : document.body,
  );
}

/** Outside. */
export function DoorScreen({ door, onLeave, onAgain }: { door: DoorView; onLeave: () => void; onAgain: () => void }) {
  const name = nameOf(door);
  const shut = door.side === 'shut';
  return (
    <Centred>
      <div className="outside" data-shut={shut || undefined}>
        <div className="outside__sign"><TicketName name={t('outside.sign', { name })} className="outside__name" smallest={20} /></div>
        <div className="outside__door"><Doors look={shut ? 'dark' : 'lit'} /><span className="plate mq" aria-hidden="true">{door.number}</span></div>
        <div role="status">
          <h1 id="lobby-h" className="outside__title mq">{t(shut ? 'outside.shut' : 'outside.title', { name })}</h1>
          <p className="outside__body">{t(shut ? 'outside.shutBody' : 'outside.body', { name, number: door.number })}</p>
        </div>
        <div className="outside__actions">
          <button type="button" className={shut ? 'btn btn--secondary' : 'btn btn--ghost'} onClick={onLeave}>{t('outside.leave')}</button>
          {shut && <button type="button" className="btn btn--primary" onClick={onAgain}><Big>{t('outside.again')}</Big></button>}
        </div>
      </div>
    </Centred>
  );
}
