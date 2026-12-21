import { describe, expect, it } from 'vitest';
import type { StatsLike } from '../net/candidates.ts';
import { DEFAULT_VOICE_CONFIG, type HealthConfig } from './config.ts';
import { classify, intervalOf, readAudioStats, VoiceHealthMonitor, worstOf, type HealthSample } from './health.ts';

const cfg: HealthConfig = DEFAULT_VOICE_CONFIG.health;
const good: HealthSample = { lossPct: 0, concealPct: 0, jitterMs: 5, rttMs: 30 };
const fair: HealthSample = { lossPct: 3, concealPct: 0, jitterMs: 5, rttMs: 30 };
const poor: HealthSample = { lossPct: 12, concealPct: 8, jitterMs: 70, rttMs: 30 };
const none: HealthSample = { lossPct: null, concealPct: null, jitterMs: null, rttMs: null };

function report(o: { got: number; lost: number; samples: number; concealed: number; silent?: number; jbDelay: number; emitted: number; bytes: number; jitter?: number }): StatsLike[] {
  return [
    { id: 'I', type: 'inbound-rtp', kind: 'audio', packetsReceived: o.got, packetsLost: o.lost, jitter: o.jitter ?? 0.004, concealedSamples: o.concealed, silentConcealedSamples: o.silent ?? 0, totalSamplesReceived: o.samples, jitterBufferDelay: o.jbDelay, jitterBufferEmittedCount: o.emitted, bytesReceived: o.bytes, audioLevel: 0.1, codecId: 'C' },
    { id: 'O', type: 'outbound-rtp', kind: 'audio', packetsSent: 100, bytesSent: 9000, codecId: 'C' },
    { id: 'R', type: 'remote-inbound-rtp', kind: 'audio', fractionLost: 0.01, jitter: 0.003, roundTripTime: 0.042 },
    { id: 'M', type: 'media-source', kind: 'audio', audioLevel: 0.2, echoReturnLoss: 12, echoReturnLossEnhancement: 20 },
    { id: 'C', type: 'codec', mimeType: 'audio/opus', sdpFmtpLine: 'minptime=10;useinbandfec=1', clockRate: 48000, channels: 2 },
    { id: 'T', type: 'transport', selectedCandidatePairId: 'P' },
    { id: 'P', type: 'candidate-pair', currentRoundTripTime: 0.03 },
    { id: 'V', type: 'inbound-rtp', kind: 'video', packetsReceived: 999 },
  ];
}

describe('audio stats', () => {
  it('reads totals and the interval between two reports', () => {
    const a = readAudioStats(report({ got: 1000, lost: 10, samples: 960_000, concealed: 1000, jbDelay: 38_400, emitted: 960_000, bytes: 100_000 }));
    expect(a.inbound?.packetsReceived).toBe(1000);
    expect(a.inbound?.jitterMs).toBe(4);
    expect(a.outbound?.remoteRttMs).toBe(42);
    expect(a.pairRttMs).toBe(30);
    expect(a.codec).toEqual({ mimeType: 'audio/opus', fmtp: 'minptime=10;useinbandfec=1', clockRate: 48000, channels: 2 });
    expect(a.source?.echoReturnLossEnhancement).toBe(20);
    // one second later: 50 packets, 5 lost; 48,000 samples, 2,400 concealed of which 480 silent
    const b = readAudioStats(report({ got: 1050, lost: 15, samples: 1_008_000, concealed: 3400, silent: 480, jbDelay: 38_400 + 48_000 * 0.06, emitted: 1_008_000, bytes: 105_000 }));
    const iv = intervalOf(a, b, 1000);
    expect(iv.packets).toBe(50);
    expect(iv.lossPct).toBeCloseTo((100 * 5) / 55, 6);
    expect(iv.concealPct).toBeCloseTo((100 * (2400 - 480)) / 48_000, 6);
    expect(iv.jitterBufferMs).toBeCloseTo(60, 6);
    expect(iv.bps).toBe(40_000);
  });

  it('gives nothing for the first reading, no audio or a counter reset', () => {
    const a = readAudioStats(report({ got: 1000, lost: 0, samples: 1, concealed: 0, jbDelay: 0, emitted: 0, bytes: 0 }));
    expect(intervalOf(null, a, 1000).lossPct).toBeNull();
    expect(intervalOf(a, readAudioStats([]), 1000).packets).toBe(0);
    const reset = readAudioStats(report({ got: 10, lost: 0, samples: 1, concealed: 0, jbDelay: 0, emitted: 0, bytes: 0 }));
    expect(intervalOf(a, reset, 1000).lossPct).toBeNull();
    expect(intervalOf(a, a, 1000).packets).toBe(0);
  });

  it('classifies and combines', () => {
    expect(classify(good, cfg)).toBe('good');
    expect(classify(fair, cfg)).toBe('fair');
    expect(classify(poor, cfg)).toBe('poor');
    expect(classify(none, cfg)).toBe('unknown');
    expect(classify({ ...good, rttMs: 700 }, cfg)).toBe('poor');
    expect(worstOf(good, { lossPct: 9, concealPct: null, jitterMs: 1, rttMs: null })).toEqual({ lossPct: 9, concealPct: 0, jitterMs: 5, rttMs: 30 });
    expect(worstOf(none, null)).toEqual(none);
  });
});

function setup(over: Partial<HealthConfig> = {}, deps: { rate?: number | null; base?: number | null; need?: number | null } = {}) {
  let t = 0;
  const applied: (number | null)[] = [];
  const logs: string[] = [];
  const m = new VoiceHealthMonitor(
    { ...cfg, ...over },
    {
      now: () => t,
      setCeiling: (bps) => applied.push(bps),
      currentRateBps: () => (deps.rate === undefined ? 5_000_000 : deps.rate),
      baseCeilingBps: () => (deps.base === undefined ? 15_000_000 : deps.base),
      movieNeedsBps: () => (deps.need === undefined ? 1_000_000 : deps.need),
      log: (type, data) => logs.push(`${type} ${String(data.why)}`),
    },
  );
  /** One sample a second for `secs` seconds. */
  const feed = (s: HealthSample, secs: number) => {
    for (let i = 0; i < secs; i++) {
      t += 1000;
      m.push(s);
    }
  };
  return { m, applied, logs, feed, at: () => t };
}

describe('VoiceHealthMonitor', () => {
  it('lowers the ceiling in steps while voice is poor, then raises it gently and removes it', () => {
    const { m, applied, feed, logs } = setup();
    feed(good, 5);
    expect(applied).toEqual([]);
    feed(poor, 1);
    expect(applied).toEqual([]); // one poor second is not enough
    feed(poor, 1);
    expect(applied).toEqual([3_500_000]); // 70% of the 5 MB/s being sent
    feed(poor, 2);
    expect(applied).toEqual([3_500_000]); // at most one step per 3 s
    feed(poor, 1);
    expect(applied).toEqual([3_500_000, 2_450_000]);
    feed(fair, 20);
    expect(applied.length).toBe(2); // fair holds
    feed(good, 15);
    expect(applied.length).toBe(2); // not before 15 s healthy (from the first healthy sample)
    feed(good, 1);
    expect(applied[2]).toBe(Math.round(2_450_000 * 1.25));
    feed(good, 4);
    expect(applied.length).toBe(3); // one step per 5 s
    feed(good, 60);
    expect(applied.at(-1)).toBeNull(); // back to no voice limit
    expect(m.ceiling).toBeNull();
    const ups = applied.slice(2, -1);
    for (let i = 1; i < ups.length; i++) expect(ups[i]!).toBeGreaterThan(ups[i - 1]!);
    expect(logs.filter((l) => l.includes('voice-poor')).length).toBe(2);
  });

  it('never goes below the movie floor, and says so once', () => {
    const { m, applied, feed, logs } = setup({}, { rate: 3_000_000, need: 1_500_000 });
    feed(poor, 60);
    expect(Math.min(...(applied as number[]))).toBe(2_250_000); // 1.5 x what the movie needs
    expect(m.ceiling).toBe(2_250_000);
    expect(logs.filter((l) => l.includes('at-floor')).length).toBe(1);
    const low = setup({}, { rate: 600_000, need: null });
    low.feed(poor, 30);
    expect(low.m.ceiling).toBe(cfg.minCeilingBps);
  });

  it('does not flap: alternating trouble makes the recovery wait longer', () => {
    const { applied, feed } = setup();
    // 10 minutes of 3 s bursts of trouble every 20 s
    for (let i = 0; i < 30; i++) {
      feed(poor, 3);
      feed(good, 17);
    }
    const downs = applied.filter((_, i) => i === 0 || (applied[i] ?? Infinity) < (applied[i - 1] ?? Infinity)).length;
    const ups = applied.length - downs;
    // each burst may lower it once; it never climbs back up between bursts (17 s healthy < 15 s x 2 after a relapse)
    expect(ups).toBeLessThanOrEqual(2);
    expect(applied.length).toBeLessThanOrEqual(32);
  });

  it('a relapse soon after a step up doubles the recovery wait, and it calms down later', () => {
    const { m, feed } = setup();
    feed(poor, 2);
    feed(good, 16); // first step up
    expect(m.ceiling).toBe(Math.round(3_500_000 * 1.25));
    expect(m.recoverWaitMs).toBe(15_000);
    feed(poor, 2); // relapse within 30 s of the step up
    expect(m.recoverWaitMs).toBe(30_000);
    feed(good, 121);
    expect(m.recoverWaitMs).toBe(15_000);
  });

  it('M1: does not step down while the movie sends no more than the floor, and never jumps straight to it', () => {
    let rate = 100_000;
    const t = setup({}, { base: 15_000_000, need: 2_375_000 });
    const m2 = new VoiceHealthMonitor(cfg, {
      now: () => t.at(),
      setCeiling: () => {},
      currentRateBps: () => rate,
      baseCeilingBps: () => 15_000_000,
      movieNeedsBps: () => 2_375_000,
    });
    const feed = (s: HealthSample, n: number) => {
      for (let i = 0; i < n; i++) {
        t.feed(good, 1); // moves the shared time on
        m2.push(s);
      }
    };
    feed(poor, 10);
    expect(m2.ceiling).toBeNull(); // the movie is topping up at 0.8 Mbps: not the cause
    expect(m2.history.map((h) => h.why)).toEqual(['movie-idle']); // said once per poor stretch
    rate = 8_000_000; // a refill after a seek, and voice is poor
    feed(poor, 2);
    expect(m2.ceiling).toBe(5_600_000); // 70% of what is being sent, well above the 3.56 MB/s floor
    expect(m2.floorBps()).toBe(3_562_500);
  });

  it('unknown rate: steps from the base ceiling; no voice either way counts as healthy', () => {
    const { m, applied, feed } = setup({}, { rate: null });
    feed(poor, 2);
    expect(applied).toEqual([10_500_000]);
    feed(none, 200);
    expect(m.ceiling).toBeNull();
    m.reset();
    expect(m.state).toBe('unknown');
  });

  it('M2: a link that stays fair gets the ceiling back, more slowly, and a relapse still backs off', () => {
    const { m, applied, feed } = setup();
    feed(poor, 2);
    expect(m.ceiling).toBe(3_500_000);
    feed(fair, 45);
    expect(m.ceiling).toBe(3_500_000); // fair holds for 3 x 15 s (from the first fair sample)
    feed(fair, 1);
    expect(m.ceiling).toBe(Math.round(3_500_000 * 1.25));
    expect(m.history.at(-1)!.why).toBe('voice-fair');
    feed(fair, 4);
    expect(applied.length).toBe(2); // then one step per 5 s
    // poor again right after the step up: down, and the next recovery waits twice as long
    feed(poor, 2);
    expect(m.ceiling).toBe(Math.round(Math.round(3_500_000 * 1.25) * 0.7));
    expect(m.recoverWaitMs).toBe(30_000);
    feed(fair, 90);
    expect(m.history.at(-1)!.why).toBe('voice-poor'); // 3 x 30 s of fair before stepping up
    feed(fair, 1);
    expect(m.history.at(-1)!.why).toBe('voice-fair');
    feed(fair, 120);
    expect(m.ceiling).toBeNull();
  });

  it('M3: the floor rebuilds a short lead, and a limit under it is lifted at once', () => {
    let lead: number | null = 60;
    let need = 2_000_000;
    let t = 0;
    const applied: (number | null)[] = [];
    const m = new VoiceHealthMonitor(cfg, {
      now: () => t,
      setCeiling: (b) => applied.push(b),
      currentRateBps: () => 6_000_000,
      baseCeilingBps: () => 15_000_000,
      movieNeedsBps: () => need,
      leadSec: () => lead,
    });
    expect(m.floorBps()).toBe(3_000_000); // full lead: 1.5 x what the movie needs
    lead = null;
    expect(m.floorBps()).toBe(3_000_000);
    lead = 0;
    expect(m.floorBps()).toBe(6_000_000); // empty lead: rebuild 60 s within 30 s, 3 x
    lead = 60;
    for (let i = 0; i < 6; i++) {
      t += 1000;
      m.push(poor);
    }
    expect(m.ceiling).toBe(3_000_000); // 4.2 MB/s, then the floor
    lead = 10; // the viewer is running short
    t += 1000;
    m.push(poor);
    expect(m.ceiling).toBe(Math.round(2_000_000 * (1 + 50 / 30)));
    expect(m.history.at(-1)!.why).toBe('movie-needs');
    need = 6_000_000; // a heavy stretch with a short lead needs more than the base: the limit goes
    t += 1000;
    m.push(good);
    expect(m.ceiling).toBeNull();
  });
});
