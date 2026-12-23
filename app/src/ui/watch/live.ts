// What the screens say about a shared screen's picture.
import { useEffect, useState } from 'react';
import { boxOf } from '../../screen/quality.ts';
import type { Reading } from '../../screen/session.ts';
import type { Night } from '../night/engine.ts';
import { t } from '../strings.ts';

const EVERY_MS = 1000;
/** Fewer new pictures a second than this: little moves on the screen, and Chrome sends no more than that. */
const MOVES_FPS = 20;

/** The picture's size as people know it: 1080 for 1920x1080 and for 1920x1200. */
export function linesOf({ width, height }: { width: number; height: number }): number {
  const box = boxOf({ size: 1080, fps: 60 });
  return Math.round(1080 * Math.max(width / box.width, height / box.height));
}

/** "1080p, 60 fps", or "1080p" while little moves. */
export function pictureWords(r: Reading): string {
  const lines = t('share.lines', { n: linesOf(r) });
  return r.fps >= MOVES_FPS ? t('share.picture', { lines, fps: r.fps }) : lines;
}

/** Read once a second, and only by who shows it. */
export function useReading(night: Night | null): Reading | null {
  const [reading, setReading] = useState<Reading | null>(null);
  useEffect(() => {
    let gone = false;
    const read = () => void night?.screen?.read().then((r) => !gone && setReading(r));
    read();
    const timer = setInterval(read, EVERY_MS);
    return () => {
      gone = true;
      clearInterval(timer);
    };
  }, [night]);
  return reading;
}
