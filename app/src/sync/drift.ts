// The drift controller: keeps one player on the shared state's expected position.
//
// Each sample is (actual - expected). Readings are noisy, so the drift used is the median of the last
// five samples, each moved forward by the correction the rate has applied since it was taken (so the
// median does not lag behind a correction in progress and overshoot).
//   - |drift| <= 40 ms: nothing (rate 1).
//   - over 40 ms, up to 1 s: a rate change against it, 0.25 x drift per second, between 1% and 5%,
//     in 0.5% steps, changed at most once a second; it ends at once when the drift is under 12 ms or
//     changes sign. The 40/12 ms hysteresis and the lag compensation keep it from hunting.
//   - over 1 s: a hard seek to the expected position; then 750 ms of settling before sampling again.

export interface DriftConfig {
  windowSamples: number;
  minSamples: number;
  deadbandSec: number;
  exitSec: number;
  hardSeekSec: number;
  maxRateDelta: number;
  minRateDelta: number;
  gainPerSec: number;
  rateStep: number;
  minChangeMs: number;
  settleMs: number;
}

export const DEFAULT_DRIFT: DriftConfig = {
  windowSamples: 5,
  minSamples: 3,
  deadbandSec: 0.04,
  exitSec: 0.012,
  hardSeekSec: 0.25,
  maxRateDelta: 0.05,
  minRateDelta: 0.01,
  gainPerSec: 0.25,
  rateStep: 0.005,
  minChangeMs: 1000,
  settleMs: 750,
};

export type DriftDecision = { kind: 'none' } | { kind: 'rate'; rate: number } | { kind: 'seek'; to: number };

export interface DriftStats {
  /** Last filtered drift, seconds (positive: ahead), or null. */
  drift: number | null;
  rate: number;
  corrections: number;
  hardSeeks: number;
  rateChanges: number;
  /** Corrections that started in the opposite direction within 10 s of the previous one ending. */
  reversals: number;
}

const NONE: DriftDecision = { kind: 'none' };

export class DriftController {
  private readonly cfg: DriftConfig;
  private hist: { n: number }[] = [];
  private c = 0;
  private lastT: number | null = null;
  private lastChange = -Infinity;
  private settleUntil = -Infinity;
  private correcting = false;
  private sign = 0;
  private lastEnd: { t: number; sign: number } | null = null;
  private stats: DriftStats = { drift: null, rate: 1, corrections: 0, hardSeeks: 0, rateChanges: 0, reversals: 0 };
  rate = 1;

  constructor(config: Partial<DriftConfig> = {}) {
    this.cfg = { ...DEFAULT_DRIFT, ...config };
  }

  getStats(): DriftStats {
    return { ...this.stats, rate: this.rate };
  }

  /** Forgets the history and goes back to rate 1 (the caller sets the player's rate). settleMs: no samples for that long from t. */
  reset(t?: number, settleMs = 0): void {
    if (this.correcting && t !== undefined) this.lastEnd = { t, sign: this.sign };
    this.hist = [];
    this.c = 0;
    this.lastT = null;
    this.correcting = false;
    this.sign = 0;
    this.rate = 1;
    if (t !== undefined) this.settleUntil = t + settleMs;
  }

  /** t: local ms; actual and expected: seconds. */
  sample(t: number, actual: number, expected: number): DriftDecision {
    const cfg = this.cfg;
    if (this.lastT !== null) this.c += ((this.rate - 1) * (t - this.lastT)) / 1000;
    this.lastT = t;
    if (t < this.settleUntil) return NONE;
    this.hist.push({ n: actual - expected - this.c });
    if (this.hist.length > cfg.windowSamples) this.hist.shift();
    if (this.hist.length < cfg.minSamples) return NONE;
    const d = median(this.hist.map((h) => h.n)) + this.c;
    this.stats.drift = d;
    const ad = Math.abs(d);
    if (ad > cfg.hardSeekSec) {
      this.stats.hardSeeks++;
      // A hard seek ends the episode: what follows is a fresh start, not a correction the other way.
      this.correcting = false;
      this.lastEnd = null;
      this.reset(t, cfg.settleMs);
      return { kind: 'seek', to: expected };
    }
    const sgn = d > 0 ? 1 : -1;
    if (!this.correcting) {
      if (ad > cfg.deadbandSec) {
        if (this.lastEnd && this.lastEnd.sign !== sgn && t - this.lastEnd.t < 10_000) this.stats.reversals++;
        this.correcting = true;
        this.sign = sgn;
        this.stats.corrections++;
      }
    } else if (ad < cfg.exitSec || sgn !== this.sign) {
      this.correcting = false;
      this.lastEnd = { t, sign: this.sign };
    }
    let want = 1;
    if (this.correcting) {
      const q = Math.round(Math.min(cfg.maxRateDelta, Math.max(cfg.minRateDelta, ad * cfg.gainPerSec)) / cfg.rateStep) * cfg.rateStep;
      want = Math.round((1 - this.sign * q) * 10_000) / 10_000;
    }
    if (want === this.rate) return NONE;
    if (want !== 1 && this.rate !== 1 && t - this.lastChange < cfg.minChangeMs) return NONE;
    this.rate = want;
    this.lastChange = t;
    this.stats.rateChanges++;
    return { kind: 'rate', rate: want };
  }
}

function median(xs: number[]): number {
  const s = [...xs].sort((a, b) => a - b);
  const m = s.length >> 1;
  return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2;
}
