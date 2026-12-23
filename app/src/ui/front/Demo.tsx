// The front page's try-out: the two laptops of one evening, both on this page and both live. One state, two
// pictures: a pause, a jump or some popcorn on either is on both.
import { useCallback, useEffect, useRef, useState, type CSSProperties } from 'react';
import { t } from '../strings.ts';
import { chatAt, drawFrame, LENGTH_SEC, subtitleAt } from './scene.ts';

type Side = 0 | 1;
const SIDES: readonly Side[] = [0, 1];
const NOTE_MS = 1800;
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

export function Demo({ small }: { small: boolean }) {
  const [playing, setPlaying] = useState(() => !matchMedia('(prefers-reduced-motion: reduce)').matches);
  const [said, setSaid] = useState<{ by: Side; what: 'front.played' | 'front.paused' | 'front.jumped'; n: number } | null>(null);
  /** Nothing was pressed yet: the phone's right picture says what a tap does. */
  const [fresh, setFresh] = useState(true);
  const [bursts, setBursts] = useState<number[]>([]);
  const [words, setWords] = useState({ sub: '', chat: null as ReturnType<typeof chatAt> });
  const time = useRef(9);
  const root = useRef<HTMLDivElement>(null);
  const smallNow = useRef(small);
  smallNow.current = small;

  const draw = useCallback(() => {
    const now = time.current;
    for (const cv of root.current?.querySelectorAll('canvas') ?? []) {
      const dense = Math.min(2, devicePixelRatio);
      const [w, h] = [Math.round(cv.clientWidth * dense), Math.round(cv.clientHeight * dense)];
      if (!w || !h) continue;
      if (cv.width !== w || cv.height !== h) Object.assign(cv, { width: w, height: h });
      drawFrame(cv, now, smallNow.current);
    }
    root.current?.querySelectorAll<HTMLElement>('.fp-pic__line').forEach((l) => (l.style.transform = `scaleX(${now / LENGTH_SEC})`));
    root.current?.querySelectorAll('input').forEach((i) => (i.value = String(now)));
    const [sub, chat] = [subtitleAt(now), chatAt(now)];
    setWords((old) => (old.sub === sub && old.chat === chat ? old : { sub, chat }));
  }, []);

  useEffect(() => {
    draw();
    const watch = new ResizeObserver(draw);
    root.current?.querySelectorAll('canvas').forEach((cv) => watch.observe(cv));
    return () => watch.disconnect();
  }, [draw, small]);

  // Runs only while it is on the screen. A tab in the background gets no frames anyway.
  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    let last: number | null = null;
    const tick = (now: number) => {
      time.current = (time.current + Math.min(0.1, (now - (last ?? now)) / 1000)) % LENGTH_SEC;
      last = now;
      draw();
      frame = requestAnimationFrame(tick);
    };
    const seen = new IntersectionObserver(([e]) => {
      cancelAnimationFrame(frame);
      last = null;
      if (e!.isIntersecting) frame = requestAnimationFrame(tick);
    });
    seen.observe(root.current!);
    return () => {
      seen.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [playing, draw]);

  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [said]);

  const say = (by: Side, what: NonNullable<typeof said>['what']) => {
    setFresh(false);
    setSaid((old) => ({ by, what, n: (old?.n ?? 0) + 1 }));
  };
  const toggle = (by: Side) => {
    setPlaying(!playing);
    say(by, playing ? 'front.paused' : 'front.played');
  };
  const count = useRef(0);
  const timers = useRef(new Set<number>());
  useEffect(() => () => timers.current.forEach((id) => window.clearTimeout(id)), []);
  const pop = () => {
    const id = ++count.current;
    setFresh(false);
    setBursts((b) => [...b.slice(-3), id]);
    timers.current.add(window.setTimeout(() => setBursts((b) => b.filter((x) => x !== id)), POP_MS));
  };

  return (
    <div className="fp-demo" ref={root}>
      <div className="fp-homes">
        {SIDES.map((side) => {
          const whose = t(side ? 'front.right' : 'front.you');
          const note = said ? t(said.what, { name: nameOn(side, said.by) }) : small && side && fresh && playing ? t('front.tapHere') : '';
          const chat = words.chat && <><b>{nameOn(side, words.chat.by)}</b> {words.chat.text}</>;
          return (
            <div key={side} className="fp-home" role="group" aria-label={t(side ? 'front.theirLaptop' : 'front.yourLaptop')}>
              <div className="fp-lap">
                {/* A bigger target for the button below, which is what a keyboard uses. */}
                <div className="fp-pic" onClick={() => toggle(side)}>
                  <canvas aria-hidden="true" />
                  <div className="fp-pic__sub" aria-hidden="true">{words.sub}</div>
                  <div className="fp-pic__chat" aria-hidden="true">{chat}</div>
                  <div className="fp-pic__note" data-on={note !== '' || undefined} aria-hidden="true">{note}</div>
                  <div className="fp-pic__line" />
                  {bursts.flatMap((b) => Array.from({ length: KERNELS }, (_, k) => <span key={`${b}-${k}`} className="fp-pic__pop" style={kernel(k)} aria-hidden="true">🍿</span>))}
                </div>
              </div>
              <div className="fp-lap__base" />
              <div className="fp-desk">
                <span className="fp-desk__who mq">{whose}</span>
                <span className="fp-desk__chat" aria-hidden="true">{chat}</span>
                <button type="button" data-play aria-label={t(playing ? 'front.pause' : 'front.play')} onClick={() => toggle(side)}>
                  <svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
                    {playing ? <><rect x="6.5" y="5" width="3.8" height="14" /><rect x="13.7" y="5" width="3.8" height="14" /></> : <path d="M8 5.5v13l10.5-6.5z" />}
                  </svg>
                </button>
                <input type="range" min="0" max={LENGTH_SEC} step="0.1" defaultValue={time.current} aria-label={t('front.seek')}
                  onInput={(e) => { time.current = Number(e.currentTarget.value) % LENGTH_SEC; draw(); }} onPointerUp={() => say(side, 'front.jumped')} />
                <button type="button" data-pop aria-label={t('front.pop')} onClick={pop}>🍿</button>
              </div>
            </div>
          );
        })}
      </div>
      <p className="sr-only" role="status">{said ? t(said.what === 'front.paused' ? 'front.bothPaused' : said.what === 'front.played' ? 'front.bothPlay' : 'front.bothJumped') : ''}</p>
      <p className="fp-try">{t('front.try')}</p>
    </div>
  );
}
