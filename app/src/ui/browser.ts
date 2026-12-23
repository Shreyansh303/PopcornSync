// What the designed app asks of the browser and laptop.

import { checkSupport } from '../media/capabilities.ts';
import { detectBrowser } from '../browserCheck.ts';

/** Safari and Firefox get the "Open this in Chrome" screen. Edge and others are not blocked. */
export function browserSupported(userAgent: string, maxTouchPoints = 0): boolean {
  return !detectBrowser(userAgent, maxTouchPoints).isSafari && !/Firefox\/|FxiOS/.test(userAgent);
}

/** A phone or tablet, in any browser: the invite is likely to arrive there first, but the movie needs a laptop. */
export const isPhone = (userAgent: string, maxTouchPoints = 0): boolean =>
  /Android/.test(userAgent) || ['ipad', 'iphone'].includes(detectBrowser(userAgent, maxTouchPoints).device);

export const chromeVersion = (userAgent: string): string | null => /(?:Chrome|CriOS)\/(\d+)/.exec(userAgent)?.[1] ?? null;

export interface LaptopCheck {
  video: boolean;
  sound: boolean;
}

/** The check can't hold anyone up: with no answer by then the player decides once there is a movie. */
const CHECK_MS = 5000;

/**
 * Asked before any movie is known, so only about ordinary video (1080p H.264), which every movie night can fall
 * back on. Whether a certain movie plays, 4K HDR included, is asked on both laptops once it is chosen (canPlay in
 * night/browser.ts).
 */
export async function checkLaptop(): Promise<LaptopCheck> {
  const sound = typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof AudioContext === 'function';
  try {
    const answer = checkSupport({ videoCodec: 'avc1.640028', audioCodec: 'mp4a.40.2', width: 1920, height: 1080, frameRate: 24, bitrate: 8_000_000 });
    const s = await Promise.race([answer, new Promise<null>((r) => setTimeout(() => r(null), CHECK_MS))]);
    if (!s) return { video: true, sound };
    return { video: s.hevcOk && s.audioOk, sound };
  } catch {
    return { video: false, sound };
  }
}
