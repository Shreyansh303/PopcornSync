// Detects that this device slept or the page was paused: either the wall clock and performance.now()
// drifted apart (on some systems performance.now() stops during sleep), or no code ran at all for a
// while (the page gets a timer tick at least once a second, so a long silence means it was frozen).
// Stalls that overlap a pause are listed but not judged.

export interface Pause {
  /** Which device: this one, or the other side (reported over the control channel). */
  side: 'this' | 'other';
  /** Epoch ms when the pause started (approximate for the other side). */
  atWall: number;
  /** performance.now() interval the pause covers on this device's clock. */
  fromPerf: number;
  toPerf: number;
  wallMs: number;
  perfMs: number;
}

export const DRIFT_MS = 2000;
export const SILENCE_MS = 5000;
/** Margin around a pause reported by the other side, whose timing is only known to arrive afterwards. */
export const PEER_PAUSE_MARGIN_MS = 3000;

export class PauseDetector {
  private lastWall: number;
  private lastPerf: number;

  constructor(wall: number, perf: number) {
    this.lastWall = wall;
    this.lastPerf = perf;
  }

  /** Call often (every tick and message); returns a pause if one ended just now. */
  check(wall: number, perf: number): Pause | null {
    const wallMs = wall - this.lastWall;
    const perfMs = perf - this.lastPerf;
    let pause: Pause | null = null;
    if (Math.abs(wallMs - perfMs) > DRIFT_MS || wallMs > SILENCE_MS) {
      pause = { side: 'this', atWall: this.lastWall, fromPerf: this.lastPerf, toPerf: perf, wallMs, perfMs };
    }
    this.lastWall = wall;
    this.lastPerf = perf;
    return pause;
  }
}

/** A pause the other side reported when it woke up, mapped onto this device's clock. */
export function peerPause(arrivalWall: number, arrivalPerf: number, wallMs: number, perfMs: number): Pause {
  return {
    side: 'other',
    atWall: arrivalWall - wallMs,
    fromPerf: arrivalPerf - wallMs - PEER_PAUSE_MARGIN_MS,
    toPerf: arrivalPerf + PEER_PAUSE_MARGIN_MS,
    wallMs,
    perfMs,
  };
}

export const overlaps = (aFrom: number, aTo: number, bFrom: number, bTo: number): boolean => aFrom <= bTo && bFrom <= aTo;
