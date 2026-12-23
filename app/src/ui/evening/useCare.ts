// The evening looked after, on the watching screen: the host's battery and hidden tab (D16, D16b) and,
// on both laptops, the screen kept awake while the movie runs.
import { useEffect, useRef, useState } from 'react';
import { realClock } from '../../net/channel.ts';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { t } from '../strings.ts';
import { HiddenWatch, START_NOTE_KEY } from './away.ts';
import { BatteryWatch, type BatteryLike } from './battery.ts';
import { PAGE_TITLE } from './title.ts';
import { WakeKeeper, type Sentinel } from './wake.ts';

export interface Care {
  /** The host's battery, percent, while it is worth a warning. */
  battery: number | null;
  note: 'start' | 'back' | null;
  dismissBattery(): void;
  dismissNote(): void;
}

/** The other side's position older than this: they are not watching. */
const PEER_SEEN_MS = 6000;

const browserBattery = (): Promise<BatteryLike | null> => {
  const nav = navigator as Navigator & { getBattery?: () => Promise<BatteryLike> };
  return nav.getBattery ? nav.getBattery().catch(() => null) : Promise.resolve(null);
};

const browserWake = (): (() => Promise<Sentinel>) | null => {
  const lock = (navigator as Navigator & { wakeLock?: { request(type: 'screen'): Promise<Sentinel> } }).wakeLock;
  return lock ? () => lock.request('screen') : null;
};

let seenHere = false;
const seen = () => {
  try {
    return seenHere || localStorage.getItem(START_NOTE_KEY) !== null;
  } catch {
    return seenHere;
  }
};
const markSeen = () => {
  seenHere = true;
  try {
    localStorage.setItem(START_NOTE_KEY, '1');
  } catch {
    // shown once a page then
  }
};

export function useCare(night: Night | null, s: NightSnapshot, name: string): Care {
  const [, setVersion] = useState(0);
  const latest = useRef({ s, name });
  latest.current = { s, name };
  const parts = useRef<{ battery: BatteryWatch; away: HiddenWatch; wake: WakeKeeper; look: () => void } | null>(null);

  useEffect(() => {
    if (!night) return;
    const changed = () => setVersion((v) => v + 1);
    const battery = new BatteryWatch(browserBattery(), changed);
    const away = new HiddenWatch(
      { now: () => Date.now(), title: (text) => (document.title = text ?? PAGE_TITLE), changed, seen, markSeen },
      () => t('tab.hostHidden', { name: latest.current.name }),
    );
    const wake = new WakeKeeper(browserWake(), realClock);
    const look = () => {
      const now = night.getSnapshot();
      const on = now.stage === 'watching' || now.stage === 'countdown';
      const { video, together } = night.parts();
      const hidden = document.visibilityState === 'hidden';
      const age = together?.peerAgeMs ?? null;
      away.update({ hosting: now.role === 'host' && now.stage === 'watching' && !now.needFile, theyWatch: now.linked && age !== null && age < PEER_SEEN_MS, hidden });
      const live = Boolean(now.screen?.role); // someone's screen, on either side
      wake.update({ on: on || live, moving: live || (video !== null && !video.paused), visible: !hidden });
    };
    parts.current = { battery, away, wake, look };
    look();
    const tick = window.setInterval(look, 1000);
    document.addEventListener('visibilitychange', look);
    const off = night.subscribe(look);
    return () => {
      parts.current = null;
      window.clearInterval(tick);
      document.removeEventListener('visibilitychange', look);
      off();
      battery.dispose();
      away.update({ hosting: false, theyWatch: false, hidden: false });
      wake.dispose();
    };
  }, [night]);

  const p = parts.current;
  const hosting = s.role === 'host' && s.stage === 'watching' && !s.needFile;
  return {
    battery: hosting ? (p?.battery.warning ?? null) : null,
    note: hosting ? (p?.away.note ?? null) : null,
    dismissBattery: () => parts.current?.battery.dismiss(),
    dismissNote: () => parts.current?.away.dismiss(),
  };
}
