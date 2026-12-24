// What the front page's pictures share: where the little film is and whether it runs, and who did what to it last.
import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { chatAt, LENGTH_SEC } from './scene.ts';

export type Side = 0 | 1;
export const SIDES: readonly Side[] = [0, 1];
export type Did = 'front.played' | 'front.paused';
const NOTE_MS = 1800;
export const calm = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/** paint: draws one of the canvases under `root` (the how-manieth), already as sharp as the screen. */
export function useTryout(root: RefObject<HTMLElement | null>, paint: (cv: HTMLCanvasElement, t: number, nth: number, playing: boolean) => void) {
  const [playing, setPlaying] = useState(() => !calm());
  const [said, setSaid] = useState<{ by: Side; what: Did } | null>(null);
  const [chat, setChat] = useState<ReturnType<typeof chatAt>>(null);
  const time = useRef(9);
  const now = useRef({ paint, playing });
  now.current = { paint, playing };

  const draw = useCallback(() => {
    const t = time.current;
    root.current?.querySelectorAll('canvas').forEach((cv, nth) => {
      const dense = Math.min(2, devicePixelRatio);
      const [width, height] = [Math.round(cv.clientWidth * dense), Math.round(cv.clientHeight * dense)];
      if (!width || !height) return;
      if (cv.width !== width || cv.height !== height) Object.assign(cv, { width, height });
      now.current.paint(cv, t, nth, now.current.playing);
    });
    setChat(chatAt(t));
  }, [root]);

  useEffect(() => {
    const watch = new ResizeObserver(draw);
    root.current?.querySelectorAll('canvas').forEach((cv) => watch.observe(cv));
    return () => watch.disconnect();
  }, [draw, root]);

  // Runs only while it is on the screen. A tab in the background gets no frames anyway.
  useEffect(() => {
    draw();
    if (!playing) return;
    let frame = 0;
    let last: number | null = null;
    const tick = (ms: number) => {
      time.current = (time.current + Math.min(0.1, (ms - (last ?? ms)) / 1000)) % LENGTH_SEC;
      last = ms;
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
  }, [playing, draw, root]);

  useEffect(() => {
    if (!said) return;
    const timer = setTimeout(() => setSaid(null), NOTE_MS);
    return () => clearTimeout(timer);
  }, [said]);

  return {
    playing, said, chat, draw,
    toggle: (by: Side) => {
      setPlaying(!playing);
      setSaid({ by, what: playing ? 'front.paused' : 'front.played' });
    },
  };
}

/** For a screen reader: what just happened to both. */
export const BOTH = { 'front.paused': 'front.bothPaused', 'front.played': 'front.bothPlay' } as const;
