import { describe, expect, it } from 'vitest';
import { createPair, type PairOptions } from './sim.ts';

/** Connects, waits for the viewer's clock, then samples |error| every 250 ms for durMs. */
function measure(o: PairOptions, durMs = 60_000, during?: (p: ReturnType<typeof createPair>, t: number) => void) {
  const p = createPair(o);
  p.connect();
  let readyAt = -1;
  for (let t = 0; t < 5000 && readyAt < 0; t += 10) {
    p.run(10);
    if (p.viewer.session.clock.ready) readyAt = t + 10;
  }
  const errs: number[] = [];
  for (let t = 0; t < durMs; t += 250) {
    during?.(p, t);
    p.run(250);
    if (p.viewer.session.clock.ready) errs.push(Math.abs(p.clockError()));
  }
  const bound = p.viewer.session.clock.errorBound;
  p.dispose();
  return { readyAt, max: Math.max(...errs), errs, bound, p };
}

describe('shared clock', () => {
  it('converges fast on a 5 ms and a 50 ms round trip, well under 20 ms', () => {
    const fast = measure({ net: { latencyMs: 2.5, jitterMs: 1 } });
    const slow = measure({ net: { latencyMs: 25, jitterMs: 5 } });
    console.log(`[metrics] clock: ready after ${fast.readyAt} ms (5 ms RTT), ${slow.readyAt} ms (50 ms RTT); max error ${fast.max.toFixed(2)} / ${slow.max.toFixed(2)} ms; bound ${fast.bound.toFixed(1)} / ${slow.bound.toFixed(1)} ms`);
    expect(fast.readyAt).toBeLessThan(1000);
    expect(slow.readyAt).toBeLessThan(1000);
    expect(fast.max).toBeLessThan(2);
    expect(slow.max).toBeLessThan(5);
  });

  it('tolerates heavy jitter and one-way spikes', () => {
    const jitter = measure({ net: { latencyMs: 10, jitterMs: 20, seed: 3 } });
    const spikes = measure({ net: { latencyMs: 15, jitterMs: 3, spikeProb: 0.3, spikeMs: 150, spikeDir: 'a2b', seed: 4 } });
    const asymBase = measure({ net: { latencyMs: 5, a2bExtraMs: 10, jitterMs: 2, seed: 6 } });
    console.log(`[metrics] clock: max error with 20 ms mean jitter ${jitter.max.toFixed(2)} ms, with 30% one-way 75-225 ms spikes ${spikes.max.toFixed(2)} ms, with a fixed 10 ms one-way asymmetry ${asymBase.max.toFixed(2)} ms (5 ms of that no NTP-style clock can see)`);
    // No false jump detections.
    for (const r of [jitter, spikes, asymBase]) expect(r.p.viewer.session.clock.jumps).toBe(0);
    expect(jitter.max).toBeLessThan(10);
    expect(spikes.max).toBeLessThan(8);
    expect(asymBase.max).toBeLessThan(7);
  });

  it('holds over 30 minutes of crystal drift between the laptops', () => {
    const r = measure({ net: { latencyMs: 20, jitterMs: 5 }, hostClock: { ppm: 80 }, viewerClock: { ppm: -80 } }, 30 * 60_000);
    expect(r.max).toBeLessThan(5);
  });

  it('detects a clock jump (sleep, a reload) and converges again', () => {
    for (const [side, jump] of [
      ['viewer', 5000],
      ['viewer', -300],
      ['host', 2000],
      ['viewer', 40],
    ] as const) {
      let jumpedAt = -1;
      let notReady = 0;
      const r = measure({ net: { latencyMs: 20, jitterMs: 4 } }, 20_000, (p, t) => {
        if (t === 5000) {
          (side === 'viewer' ? p.viewer : p.host).clock.jump(jump);
          jumpedAt = t;
        }
        if (jumpedAt >= 0 && !p.viewer.session.clock.ready) notReady++;
      });
      // Converged again: 3 s after a big jump, 8 s after a small one (five slow pings in a row).
      const settle = Math.abs(jump) > 100 ? 3000 : 8000;
      const after = r.errs.slice((5000 + settle) / 250);
      console.log(`[metrics] clock: ${side} jumps ${jump} ms -> not ready for ~${notReady * 250} ms, then max error ${Math.max(...after).toFixed(2)} ms`);
      expect(Math.max(...after)).toBeLessThan(5);
      expect(r.p.viewer.session.clock.jumps).toBe(1);
      if (Math.abs(jump) > 100) {
        expect(notReady).toBeGreaterThan(0);
        expect(notReady * 250).toBeLessThan(2500);
      }
    }
  });
});
