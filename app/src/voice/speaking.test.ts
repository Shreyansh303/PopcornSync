import { describe, expect, it } from 'vitest';
import { DEFAULT_VOICE_CONFIG } from './config.ts';
import { SpeakingDetector } from './speaking.ts';

describe('SpeakingDetector', () => {
  const cfg = { onLevel: 0.02, offLevel: 0.01, holdMs: 400 };

  it('turns on at the threshold and holds through short pauses', () => {
    const d = new SpeakingDetector(cfg);
    expect(d.update(0.005, 0)).toBe(false);
    expect(d.update(0.019, 100)).toBe(false);
    expect(d.update(0.03, 200)).toBe(true);
    // between the two thresholds: still talking (hysteresis)
    expect(d.update(0.015, 300)).toBe(true);
    // quiet, but within the hold
    expect(d.update(0.001, 500)).toBe(true);
    expect(d.update(0.001, 699)).toBe(true);
    expect(d.update(0.001, 700)).toBe(false);
    // 0.015 is not enough to start again
    expect(d.update(0.015, 800)).toBe(false);
  });

  it('ignores junk levels and resets', () => {
    const d = new SpeakingDetector(DEFAULT_VOICE_CONFIG.speaking);
    expect(d.update(Number.NaN, 0)).toBe(false);
    d.update(0.5, 10);
    expect(d.speaking).toBe(true);
    d.reset();
    expect(d.speaking).toBe(false);
  });
});
