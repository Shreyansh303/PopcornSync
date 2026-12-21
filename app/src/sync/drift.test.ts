import { describe, expect, it } from 'vitest';
import { DriftController } from './drift.ts';
import { createPair, percentile, rng } from './sim.ts';

describe('drift controller', () => {
  it('does nothing inside 40 ms', () => {
    const d = new DriftController();
    for (let t = 0; t < 20_000; t += 250) expect(d.sample(t, 100 + t / 1000 + 0.03, 100 + t / 1000).kind).toBe('none');
    expect(d.rate).toBe(1);
  });

  it('closes a 200 ms gap with a gentle rate change and stops without overshooting', () => {
    const d = new DriftController();
    let actual = 9.55; // 200 ms behind at the first sample
    let rate = 1;
    const rates: number[] = [];
    for (let t = 0; t < 60_000; t += 250) {
      actual += 0.25 * rate;
      const r = d.sample(t, actual, 10 + (t + 250) / 1000 - 0.25);
      if (r.kind === 'rate') rate = r.rate;
      expect(r.kind).not.toBe('seek');
      rates.push(rate);
    }
    const gap = actual - (10 + 60_000 / 1000 - 0.25);
    expect(Math.abs(gap)).toBeLessThan(0.02);
    expect(Math.max(...rates)).toBeLessThanOrEqual(1.05);
    expect(Math.min(...rates)).toBe(1);
    expect(d.getStats().reversals).toBe(0);
    expect(d.getStats().corrections).toBe(1);
  });

  it('hard-seeks beyond 0.25 s, within three samples', () => {
    const d = new DriftController();
    const out = [0, 250, 500].map((t) => d.sample(t, 50 + t / 1000 - 0.3, 50 + t / 1000));
    expect(out.slice(0, 2).every((x) => x.kind !== 'seek')).toBe(true);
    expect(out[2]).toEqual({ kind: 'seek', to: 50.5 });
  });

  it('hard-seeks beyond 1 s', () => {
    const d = new DriftController();
    const out = [0, 250, 500].map((t) => d.sample(t, 50 + t / 1000, 52 + t / 1000));
    expect(out.at(-1)).toEqual({ kind: 'seek', to: 52.5 });
  });

  it('catches up within about 1 s after a stall of 0.3 or 1 s, and a 3 s one ends in a pause for both or a seek', () => {
    const rows: string[] = [];
    for (const kind of ['hiccup', 'starve'] as const) {
      for (const ms of [300, 1000, 3000]) {
        const p = createPair({ hostPlayer: { noiseSec: 0.015, outlierProb: 0.02, outlierSec: 0.05 }, viewerPlayer: { noiseSec: 0.015, outlierProb: 0.02, outlierSec: 0.05 } });
        p.connect();
        p.run(3000);
        p.host.session.play();
        p.run(20_000);
        const t0 = p.fake.now();
        p.viewer.player[kind](ms);
        let over = 0;
        let lastOver = 0;
        for (let i = 0; i < 600; i++) {
          p.run(50);
          if (p.gap() > 0.2) {
            over += 50;
            lastOver = p.fake.now() - t0;
          }
        }
        const st = p.viewer.session.stats().drift;
        const held = p.host.views.some((v) => v.g >= t0 && v.view.phase === 'catching-up');
        rows.push(`${kind} ${ms / 1000} s: over 0.2 s for ${over} ms (last ${lastOver} ms after the stall began), final gap ${(p.gap() * 1000).toFixed(0)} ms, hard seeks ${st.hardSeeks}${held ? ', paused both (catching up)' : ''}`);
        expect(p.gap()).toBeLessThan(0.04);
        expect(st.reversals).toBe(0);
        if (ms <= 1000) expect(lastOver).toBeLessThanOrEqual(1500);
        else if (kind === 'hiccup') expect(lastOver).toBeLessThanOrEqual(ms + 1500);
        else expect(held).toBe(true);
        p.dispose();
      }
    }
    console.log(`[metrics] stall recovery: ${rows.join('; ')}`);
  });

  it('keeps two players within 0.2 s for 3 hours, with noisy readings and occasional stalls, without hunting', () => {
    const p = createPair({
      net: { latencyMs: 20, jitterMs: 6 },
      hostPlayer: { mediaPpm: 90, noiseSec: 0.015, outlierProb: 0.02, outlierSec: 0.05, seed: 31 },
      viewerPlayer: { mediaPpm: -110, noiseSec: 0.015, outlierProb: 0.02, outlierSec: 0.05, seed: 32 },
    });
    p.connect();
    p.run(3000);
    p.host.session.play();
    p.run(3000);
    const viewsBefore = p.host.views.length + p.viewer.views.length;
    const r = rng(99);
    const gaps: number[] = [];
    let stalls = 0;
    let lastStall = -Infinity;
    let reversals = 0;
    let unexplained = 0;
    const hours = 3;
    // A stall (50-180 ms freeze) on a random side every 3 to 13 minutes.
    let nextStall = 180_000 + r() * 600_000;
    for (let t = 0; t < hours * 3600_000; t += 1000) {
      if (t >= nextStall) {
        (r() < 0.5 ? p.host : p.viewer).player.hiccup(50 + r() * 130);
        stalls++;
        lastStall = t;
        nextStall = t + 180_000 + r() * 600_000;
      }
      p.run(1000);
      gaps.push(p.gap());
      // A reversal (a correction the other way within 10 s of one ending) is hunting unless a stall just
      // knocked the player the other way.
      const rev = p.host.session.stats().drift.reversals + p.viewer.session.stats().drift.reversals;
      if (rev > reversals && t - lastStall > 15_000) unexplained += rev - reversals;
      reversals = rev;
    }
    const hs = p.host.session.stats().drift;
    const vs = p.viewer.session.stats().drift;
    const allRates = [...p.host.player.rates, ...p.viewer.player.rates].map((x) => x.rate);
    const p50 = percentile(gaps, 50) * 1000;
    const p95 = percentile(gaps, 95) * 1000;
    const max = Math.max(...gaps) * 1000;
    console.log(
      `[metrics] drift over ${hours} h (${stalls} stalls, media clocks +90/-110 ppm, +-15 ms reading noise): gap p50 ${p50.toFixed(1)} ms, p95 ${p95.toFixed(1)} ms, max ${max.toFixed(1)} ms; ` +
        `corrections host ${hs.corrections} / viewer ${vs.corrections}, rate changes ${hs.rateChanges + vs.rateChanges}, reversals ${reversals} (${unexplained} not right after a stall), hard seeks ${hs.hardSeeks + vs.hardSeeks}, rates ${Math.min(...allRates)}..${Math.max(...allRates)}`,
    );
    expect(p.host.session.view.phase).toBe('playing');
    // Nothing else happened: no holds, no resyncs.
    expect(p.host.views.length + p.viewer.views.length).toBe(viewsBefore);
    expect(p.viewer.session.counters.mismatches).toBe(0);
    expect(max).toBeLessThan(200);
    expect(p50).toBeLessThan(50);
    expect(unexplained).toBe(0);
    expect(hs.hardSeeks + vs.hardSeeks).toBe(0);
    expect(Math.max(...allRates)).toBeLessThanOrEqual(1.05);
    expect(Math.min(...allRates)).toBeGreaterThanOrEqual(0.95);
    // No hunting: a correction is a handful of rate changes, not a stream.
    expect(hs.rateChanges + vs.rateChanges).toBeLessThan((hs.corrections + vs.corrections) * 8);
    p.dispose();
  });
});
