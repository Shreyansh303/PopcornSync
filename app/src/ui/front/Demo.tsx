// The front page's try-out: the two laptops of one evening, both on this page and both live. One state, two
// pictures: a pause, a jump or some popcorn on either is on both.
import { useEffect, useRef, useState, type CSSProperties } from 'react';
import { t } from '../strings.ts';
import { drawFrame, LENGTH_SEC, subtitleAt } from './scene.ts';
import { BOTH, SIDES, useTryout, type Side } from './tryout.ts';

const POP_MS = 2200;
const KERNELS = 14;

/** What each laptop calls the one in front of it and the one far away. */
const nameOn = (screen: Side, who: Side): string => (screen === who ? t('front.you') : t(who ? 'front.right' : 'front.left'));

const kernel = (k: number): CSSProperties => {
  const a = k * 2.399; // the golden angle: spread out, and the same on both
  return {
    left: `${8 + ((k * 37) % 80)}%`, bottom: '-6%', animationDelay: `${k * 28}ms`,
    '--x': `${Math.sin(a) * 60}px`, '--y': `-${45 + ((k * 23) % 45)}cqh`, '--r': `${Math.sin(a) * 200}deg`,
  } as CSSProperties;
};

export function Demo() {
  const root = useRef<HTMLDivElement>(null);
  const [sub, setSub] = useState('');
  const { playing, said, chat, start, say, toggle, seek } = useTryout(root, drawFrame, (now) => {
    root.current?.querySelectorAll('input').forEach((i) => (i.value = String(now)));
    setSub(subtitleAt(now));
  });

  const [bursts, setBursts] = useState<number[]>([]);
  const count = useRef(0);
  const timers = useRef(new Set<number>());
  useEffect(() => () => timers.current.forEach((id) => window.clearTimeout(id)), []);
  const pop = () => {
    const id = ++count.current;
    setBursts((b) => [...b.slice(-3), id]);
    timers.current.add(window.setTimeout(() => setBursts((b) => b.filter((x) => x !== id)), POP_MS));
  };

  return (
    <div className="fp-demo" ref={root}>
      <div className="fp-homes">
        {SIDES.map((side) => (
          <div key={side} className="fp-home" role="group" aria-label={t(side ? 'front.theirLaptop' : 'front.yourLaptop')}>
            <div className="fp-lap">
              {/* A bigger target for the button below, which is what a keyboard uses. */}
              <div className="fp-pic" onClick={() => toggle(side)}>
                <canvas aria-hidden="true" />
                <div className="fp-pic__sub" aria-hidden="true">{sub}</div>
                <div className="fp-pic__chat" aria-hidden="true">{chat && <><b>{nameOn(side, chat.by)}</b> {chat.text}</>}</div>
                <div className="fp-pic__note" data-on={said !== null || undefined} aria-hidden="true">{said && t(said.what, { name: nameOn(side, said.by) })}</div>
                {bursts.flatMap((b) => Array.from({ length: KERNELS }, (_, k) => <span key={`${b}-${k}`} className="fp-pic__pop" style={kernel(k)} aria-hidden="true">🍿</span>))}
              </div>
            </div>
            <div className="fp-lap__base" />
            <div className="fp-desk">
              <span className="fp-desk__who mq">{t(side ? 'front.right' : 'front.you')}</span>
              <button type="button" data-play aria-label={t(playing ? 'front.pause' : 'front.play')} onClick={() => toggle(side)}>
                <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                  {playing ? <><rect x="6.5" y="5" width="3.8" height="14" /><rect x="13.7" y="5" width="3.8" height="14" /></> : <path d="M8 5.5v13l10.5-6.5z" />}
                </svg>
              </button>
              <input type="range" min="0" max={LENGTH_SEC} step="0.1" defaultValue={start} aria-label={t('front.seek')}
                onInput={(e) => seek(Number(e.currentTarget.value))} onPointerUp={() => say(side, 'front.jumped')} />
              <button type="button" data-pop aria-label={t('front.pop')} onClick={pop}>🍿</button>
            </div>
          </div>
        ))}
      </div>
      <p className="sr-only" role="status">{said && t(BOTH[said.what])}</p>
      <p className="fp-try">{t('front.try')}</p>
    </div>
  );
}
