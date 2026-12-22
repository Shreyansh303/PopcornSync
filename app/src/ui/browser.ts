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

/** The player's own rule (stream/player.ts), asked about a typical 4K HDR10 movie before any movie is known. */
export async function checkLaptop(): Promise<LaptopCheck> {
  const sound = typeof navigator.mediaDevices?.getUserMedia === 'function' && typeof AudioContext === 'function';
  try {
    const answer = checkSupport({ videoCodec: 'hvc1.2.4.L153.B0', audioCodec: 'mp4a.40.2', width: 3840, height: 2160, frameRate: 24, bitrate: 20_000_000 });
    const s = await Promise.race([answer, new Promise<null>((r) => setTimeout(() => r(null), CHECK_MS))]);
    if (!s) return { video: true, sound };
    return { video: s.hevcOk && s.audioOk && s.hdrOk, sound };
  } catch {
    return { video: false, sound };
  }
}
