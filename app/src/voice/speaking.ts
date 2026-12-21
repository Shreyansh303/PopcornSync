// Speaking detection: a level threshold with hysteresis and a short hold, so the ring (design D11)
// does not flicker between words. Pure: feed it levels with their times.
import type { SpeakingConfig } from './config.ts';

export class SpeakingDetector {
  speaking = false;
  private lastLoudAt = -Infinity;
  private readonly cfg: SpeakingConfig;

  constructor(cfg: SpeakingConfig) {
    this.cfg = cfg;
  }

  /** A new level (0..1) at nowMs; returns whether they are talking. */
  update(level: number, nowMs: number): boolean {
    const loud = Number.isFinite(level) && level >= (this.speaking ? this.cfg.offLevel : this.cfg.onLevel);
    if (loud) {
      this.lastLoudAt = nowMs;
      this.speaking = true;
    } else if (this.speaking && nowMs - this.lastLoudAt >= this.cfg.holdMs) this.speaking = false;
    return this.speaking;
  }

  reset(): void {
    this.speaking = false;
    this.lastLoudAt = -Infinity;
  }
}
