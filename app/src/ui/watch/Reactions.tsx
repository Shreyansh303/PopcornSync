// Emoji reactions: the button with the six in the controls, and the popcorn over the movie's corner.
import { useEffect, useRef, useState } from 'react';
import { REACTIONS, type Reactions } from '../../chat/reactions.ts';
import { Icon } from '../icons.tsx';
import { t, type StringKey } from '../strings.ts';

const nameOf = (which: number) => t(`react.${which + 1}` as StringKey);

/** The smiley and, once pressed, the six above it. `shown`: the controls are. */
export function ReactButton({ reactions, shown }: { reactions: Reactions; shown: boolean }) {
  const [open, setOpen] = useState(false);
  const root = useRef<HTMLSpanElement>(null);
  useEffect(() => {
    if (!shown) setOpen(false);
  }, [shown]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => void (root.current?.contains(e.target as Node) || setOpen(false));
    document.addEventListener('pointerdown', outside);
    return () => document.removeEventListener('pointerdown', outside);
  }, [open]);
  return (
    <span ref={root} className="react" onKeyDown={(e) => {
      if (e.key !== 'Escape' || !open) return;
      e.preventDefault(); // the player's own Esc has nothing to do then
      setOpen(false);
      root.current?.querySelector<HTMLElement>('.icon-btn')?.focus();
    }}>
      {open && (
        <span className="react__six" role="group" aria-label={t('ctl.react')}>
          {REACTIONS.map((emoji, i) => (
            <button key={emoji} type="button" aria-label={nameOf(i)} title={nameOf(i)} onClick={() => reactions.send(i)}>
              <span aria-hidden="true">{emoji}</span><kbd aria-hidden="true">{i + 1}</kbd>
            </button>
          ))}
        </span>
      )}
      <button type="button" className="icon-btn" aria-label={t('ctl.react')} title={t('ctl.react')} aria-expanded={open} aria-pressed={open} onClick={() => setOpen(!open)}><Icon name="smile" /></button>
    </span>
  );
}

/** At most this many in the air. */
const MOST = 40;
const FLIGHT_MS = 2100;
const STILL_MS = 1600;

/** Where theirs come from: the right corner, or beside the chat while that stands there, but never from the left half. */
function theirSide(box: HTMLElement): number {
  const { left, width } = box.getBoundingClientRect();
  const chat = [...(box.closest('.player')?.querySelectorAll('.layer-chat .chat-line, .layer-chat form') ?? [])].map((x) => x.getBoundingClientRect()).filter((r) => r.width);
  const free = chat.length ? Math.min(...chat.map((r) => r.left)) - left - 24 : width;
  return Math.max(0.62 * width, Math.min(0.97 * width, free));
}

/** Pops out of a bottom corner and falls back in: yours on the left, theirs on the right, inwards. */
export function Popcorn({ reactions, name }: { reactions: Reactions; name: string }) {
  const layer = useRef<HTMLDivElement>(null);
  const [said, setSaid] = useState('');
  useEffect(() => {
    let quiet: ReturnType<typeof setTimeout> | undefined;
    const off = reactions.events.on('react', ({ which, mine }) => {
      const box = layer.current;
      if (!box) return;
      if (!mine) {
        setSaid(t('react.said', { name, what: nameOf(which) }));
        clearTimeout(quiet);
        quiet = setTimeout(() => setSaid(''), 3000);
      }
      if (document.hidden) return; // they would all pop at once later
      if (box.childElementCount >= MOST) box.firstElementChild!.remove();
      const el = document.createElement('span');
      el.className = 'kernel';
      el.dataset.from = mine ? 'me' : 'them';
      el.textContent = REACTIONS[which]!;
      el.setAttribute('aria-hidden', 'true');
      box.append(el);
      const [w, h] = [box.clientWidth, box.clientHeight];
      el.style.left = `${mine ? 0.03 * w : theirSide(box) - el.offsetWidth}px`;
      if (matchMedia('(prefers-reduced-motion: reduce)').matches) {
        el.style.bottom = '18%';
        setTimeout(() => el.remove(), STILL_MS);
        return;
      }
      const across = (Math.random() * 0.1 - 0.03) * w * (mine ? 1 : -1);
      const up = (0.3 + Math.random() * 0.14) * h;
      const turn = Math.random() * 70 - 35;
      const steps = Array.from({ length: 25 }, (_, i) => {
        const p = i / 24;
        return {
          transform: `translate(${across * p}px, ${0.12 * h * p - up * (1 - (2 * p - 1) ** 2)}px) rotate(${turn * p}deg) scale(${Math.min(1, 0.3 + p * 6)})`,
          opacity: p > 0.85 ? (1 - p) / 0.15 : 1,
        };
      });
      el.animate(steps, { duration: FLIGHT_MS + Math.random() * 500 }).onfinish = () => el.remove();
    });
    return () => {
      off();
      clearTimeout(quiet);
    };
  }, [reactions, name]);
  return <>
    <div ref={layer} className="popcorn" />
    <p className="sr-only" role="status">{said}</p>
  </>;
}
