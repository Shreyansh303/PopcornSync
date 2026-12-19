import { describe, expect, it } from 'vitest';
import { PauseDetector, peerPause, PEER_PAUSE_MARGIN_MS } from './pauses.ts';

describe('PauseDetector', () => {
  it('stays quiet while both clocks advance together', () => {
    const d = new PauseDetector(1_000_000, 0);
    for (let k = 1; k <= 100; k++) expect(d.check(1_000_000 + k * 1000, k * 1000 + (k % 3))).toBeNull();
  });

  it('catches sleep where performance.now() stopped (wall clock moved, perf did not)', () => {
    const d = new PauseDetector(0, 0);
    d.check(1000, 1000);
    const p = d.check(61_000, 1200);
    expect(p).toMatchObject({ side: 'this', atWall: 1000, fromPerf: 1000, toPerf: 1200, wallMs: 60_000, perfMs: 200 });
  });

  it('catches a frozen page where both clocks moved but no code ran for over 5 s', () => {
    const d = new PauseDetector(0, 0);
    expect(d.check(4900, 4900)).toBeNull();
    expect(d.check(12_000, 12_000)).toMatchObject({ wallMs: 7100, perfMs: 7100 });
  });

  it('maps a pause the other side reported onto this clock, with a margin', () => {
    const p = peerPause(100_000, 50_000, 8000, 8000);
    expect(p).toEqual({
      side: 'other',
      atWall: 92_000,
      fromPerf: 50_000 - 8000 - PEER_PAUSE_MARGIN_MS,
      toPerf: 50_000 + PEER_PAUSE_MARGIN_MS,
      wallMs: 8000,
      perfMs: 8000,
    });
  });
});
