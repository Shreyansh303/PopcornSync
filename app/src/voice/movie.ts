// What the movie needs, for the voice monitor's floor (pure, from the stream header's window table).
import type { StreamWindow } from '../media/streamHeader.ts';
import { windowIndexAtSec } from '../media/streamHeader.ts';

/**
 * Bit rate (bytes per second) of the windows from `sec` to `sec + spanSec`, from their source sizes
 * (the remuxed windows are within a few percent: the video is copied, the audio is smaller), or null
 * without windows.
 */
export function upcomingBps(windows: readonly StreamWindow[], sec: number, spanSec = 60): number | null {
  if (!windows.length) return null;
  let bytes = 0;
  let dur = 0;
  for (let i = Math.max(0, windowIndexAtSec(windows, sec)); i < windows.length && dur < spanSec; i++) {
    bytes += windows[i]!.sourceBytes;
    dur += windows[i]!.durationSec;
  }
  return dur > 0 ? bytes / dur : null;
}

/** Seconds of movie ready from the playhead on: the windows from the one playing, in a row, for which ready(i). */
export function leadSec(windows: readonly StreamWindow[], sec: number, ready: (index: number) => boolean): number {
  const first = windowIndexAtSec(windows, sec);
  if (first < 0) return 0;
  let end = sec;
  for (let i = first; i < windows.length && ready(i); i++) end = windows[i]!.startSec + windows[i]!.durationSec;
  return Math.max(0, end - sec);
}
