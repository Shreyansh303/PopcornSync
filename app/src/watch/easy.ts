// Easing off: how fast the movie may go to the other laptop once plenty of it is loaded there.
//
// Loading flat out fills Chrome's one WebRTC thread (network and voice together) on both laptops, and
// voices then arrive about a tenth of a second later. That is worth it while little is loaded, and not
// after that: from EASY_FROM_SEC on the movie goes at a little more than it needs, so what is loaded still
// grows, and below FULL_BELOW_SEC (a jump, a bad moment) it goes flat out again.

export const EASY_FROM_SEC = 60;
export const FULL_BELOW_SEC = 40;
/** Of what the movie needs from here on; and never less than this (bytes per second, 16 Mbps). */
const EASY_FACTOR = 1.6;
const EASY_MIN_BPS = 2_000_000;

/** The limit in bytes per second, or null for none. `easy`: whether it is easing off now. */
export function easyBps(o: { aheadSec: number | null; needBps: number | null; easy: boolean }): number | null {
  if (o.aheadSec === null || o.needBps === null || o.needBps <= 0) return null;
  if (o.aheadSec < (o.easy ? FULL_BELOW_SEC : EASY_FROM_SEC)) return null;
  return Math.max(EASY_MIN_BPS, o.needBps * EASY_FACTOR);
}
