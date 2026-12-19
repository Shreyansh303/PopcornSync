import { describe, expect, it } from 'vitest';
import type { PairInfo } from './candidates.ts';
import type { Pause } from './pauses.ts';
import { StallDetector, SeqTracker } from './receive.ts';
import { formatSummary, RECEIVER_HIDDEN_LIMIT_S, summarize, worstWindowMbps, type Sample, type TestInput } from './summary.ts';

const direct: PairInfo = {
  id: 'CP1',
  local: { type: 'srflx', protocol: 'udp', family: 'IPv4', relayProtocol: null },
  remote: { type: 'prflx', protocol: 'udp', family: 'IPv4', relayProtocol: null },
  family: 'IPv4',
  relayed: false,
  currentRttMs: 20,
};
const relayed: PairInfo = { ...direct, id: 'CP2', local: { ...direct.local, type: 'relay', relayProtocol: 'udp' }, relayed: true };
const pairs = { CP1: direct, CP2: relayed };

const T0 = Date.UTC(2026, 11, 20, 20, 0, 0);
const MSG = 64 * 1024;

interface Spec {
  seconds: number;
  mbps: (i: number) => number;
  vis?: (i: number) => 'visible' | 'hidden';
  peerVis?: (i: number) => 'visible' | 'hidden';
  pairId?: (i: number) => string | null;
  durMs?: (i: number) => number;
}

function samples(spec: Spec): Sample[] {
  const out: Sample[] = [];
  for (let i = 0; i < spec.seconds; i++) {
    const durMs = spec.durMs?.(i) ?? 1000;
    const recvBytes = Math.round((spec.mbps(i) * 1e6 * durMs) / 8 / 1000);
    out.push({
      i,
      at: T0 + i * 1000,
      durMs,
      testId: 7,
      sentBytes: 0,
      recvBytes,
      sendMbps: 0,
      recvMbps: spec.mbps(i),
      bufferedAmount: 0,
      rttMs: 25,
      iceRttMs: 20,
      vis: spec.vis?.(i) ?? 'visible',
      peerVis: spec.peerVis?.(i) ?? 'visible',
      pairId: spec.pairId ? spec.pairId(i) : 'CP1',
    });
  }
  return out;
}

/** Feeds a StallDetector and SeqTracker as if messages arrived evenly inside each second's bytes. */
function receiverChecks(s: Sample[]) {
  const stalls = new StallDetector(1000);
  const seq = new SeqTracker();
  let n = 0;
  for (const x of s) {
    const msgs = Math.round(x.recvBytes / MSG);
    for (let k = 0; k < msgs; k++) {
      stalls.onData(x.i * 1000 + (k * x.durMs) / msgs);
      seq.push(n++);
    }
  }
  seq.setExpected(n);
  return { stalls: stalls.report(), seq: seq.report() };
}

function input(s: Sample[], over: Partial<TestInput> = {}): TestInput {
  const checks = receiverChecks(s);
  return {
    testId: 7,
    role: 'receiver',
    targetMbps: 28,
    pacedMbps: 29.4,
    pauses: [],
    plannedS: 1800,
    startedAt: T0,
    stopReason: 'completed',
    samples: s,
    stalls: checks.stalls,
    seq: checks.seq,
    pairs,
    userAgent: 'TestBrowser/1.0',
    peerUserAgent: 'PeerBrowser/2.0',
    ...over,
  };
}

// Deterministic jitter: 29.4 Mbps paced rate +- 0.3.
const jitter = (i: number) => 29.4 + 0.3 * Math.sin(i * 1.7) * Math.cos(i * 0.31);

describe('summarize, synthetic 30-minute runs', () => {
  it('a healthy run passes', () => {
    const s = summarize(input(samples({ seconds: 1800, mbps: jitter })));
    expect(s.verdict).toBe('PASS');
    expect(s.reasons).toEqual([]);
    expect(s.durationS).toBe(1800);
    expect(s.fullSeconds).toBe(1800);
    expect(s.avgMbps).toBeGreaterThan(29.3);
    expect(s.avgMbps).toBeLessThan(29.5);
    expect(s.worst10sMbps).toBeGreaterThan(29.1);
    expect(s.pctSecondsAtTarget).toBe(100);
    expect(s.stalls?.count).toBe(0);
    expect(s.seq).toMatchObject({ gaps: 0, missing: 0 });
    expect(s.connection).toEqual({ kind: 'direct', allDirect: true, pairs: ['srflx/udp -> prflx/udp, IPv4'], changes: 0, unknownSeconds: 0 });
  });

  it('a 5 s outage at minute 10 fails on the stall and shows in the worst 10 s', () => {
    const s = summarize(input(samples({ seconds: 1800, mbps: (i) => (i >= 600 && i < 605 ? 0 : 29.4) })));
    expect(s.verdict).toBe('FAIL');
    expect(s.stalls?.count).toBe(1);
    expect(s.stalls?.longestMs).toBeGreaterThan(5000);
    expect(s.stalls?.longestMs).toBeLessThan(5100);
    expect(s.reasons.join(' ')).toMatch(/stall lasted 5\.0 s/);
    expect(s.worst10sMbps).toBeCloseTo(14.7, 1);
    expect(s.pctSecondsAtTarget).toBeCloseTo((100 * 1795) / 1800, 1);
    // The average still clears the target, so the stall is the only reason.
    expect(s.reasons).toHaveLength(1);
  });

  it('a 1.5 s hiccup is a stall but does not fail the run', () => {
    // One second at a third of the rate, with its messages bunched at the end of the second.
    const base = samples({ seconds: 1800, mbps: () => 29.4 });
    const stalls = new StallDetector(1000);
    stalls.onData(0);
    stalls.onData(1500);
    const s = summarize(input(base, { stalls: stalls.report() }));
    expect(s.stalls?.count).toBe(1);
    expect(s.verdict).toBe('PASS');
  });

  it('an average below target fails', () => {
    const s = summarize(input(samples({ seconds: 1800, mbps: () => 27.5 })));
    expect(s.verdict).toBe('FAIL');
    expect(s.reasons).toEqual(['average 27.5 Mbps is below the 28 Mbps target']);
    expect(s.pctSecondsAtTarget).toBe(0);
  });

  it('sequence gaps fail', () => {
    const base = samples({ seconds: 1800, mbps: jitter });
    const seq = new SeqTracker();
    [0, 1, 2, 4].forEach((x) => seq.push(x));
    const s = summarize(input(base, { seq: seq.report() }));
    expect(s.verdict).toBe('FAIL');
    expect(s.reasons[0]).toMatch(/1 gaps, 1 missing/);
  });

  it('a run that switches to a relay part way fails as mixed', () => {
    const s = summarize(input(samples({ seconds: 1800, mbps: jitter, pairId: (i) => (i < 900 ? 'CP1' : 'CP2') })));
    expect(s.verdict).toBe('FAIL');
    expect(s.connection).toMatchObject({ kind: 'mixed', allDirect: false, changes: 1 });
    expect(s.connection.pairs).toHaveLength(2);
  });

  it('a few seconds without a known pair do not fail a direct run', () => {
    const s = summarize(input(samples({ seconds: 1800, mbps: jitter, pairId: (i) => (i < 2 ? null : 'CP1') })));
    expect(s.verdict).toBe('PASS');
    expect(s.connection.unknownSeconds).toBe(2);
  });

  it('a sender tab hidden for part of the run still gives a verdict, with the hidden rate', () => {
    const s = summarize(
      input(
        samples({
          seconds: 1800,
          mbps: (i) => (i >= 300 && i < 900 ? 29.0 : 29.4),
          peerVis: (i) => (i >= 300 && i < 900 ? 'hidden' : 'visible'),
        }),
      ),
    );
    expect(s.hidden).toMatchObject({ senderS: 600, receiverS: 0, bothS: 0, peerS: 600, selfS: 0 });
    expect(s.hidden.senderMbps).toBeCloseTo(29.0, 2);
    expect(s.verdict).toBe('PASS');
  });

  it('a receiver tab hidden for 5 s or more of a paced run is INCONCLUSIVE, not PASS', () => {
    const s = summarize(input(samples({ seconds: 1800, mbps: jitter, vis: (i) => (i >= 1700 ? 'hidden' : 'visible') })));
    expect(s.verdict).toBe('INCONCLUSIVE');
    expect(s.reasons).toEqual(['receiver tab was hidden for 100 s']);
    expect(s.hidden.selfMbps).toBeGreaterThan(29);
    const five = summarize(input(samples({ seconds: 1800, mbps: jitter, vis: (i) => (i >= 5 && i < 10 ? 'hidden' : 'visible') })));
    expect(five.verdict).toBe('INCONCLUSIVE');
  });

  it('a short hidden-receiver blip (under 5 s in total) is listed, not judged', () => {
    const blip = summarize(input(samples({ seconds: 1800, mbps: jitter, vis: (i) => (i === 5 || i === 900 ? 'hidden' : 'visible') })));
    expect(blip.verdict).toBe('PASS');
    expect(blip.reasons).toEqual([`receiver tab was hidden for 2 s in all (under ${RECEIVER_HIDDEN_LIMIT_S} s, not judged)`]);
    const just = summarize(input(samples({ seconds: 1800, mbps: jitter, vis: (i) => (i >= 5 && i < 9 ? 'hidden' : 'visible') })));
    expect(just.verdict).toBe('PASS');
    // A blip does not excuse a network failure: the stall still fails the run.
    const stalled = summarize(
      input(samples({ seconds: 1800, mbps: (i) => (i >= 600 && i < 605 ? 0 : 29.4), vis: (i) => (i === 600 ? 'hidden' : 'visible') })),
    );
    expect(stalled.verdict).toBe('FAIL');
    expect(stalled.reasons[0]).toMatch(/^a stall lasted 5\.0 s/);
    expect(stalled.reasons[1]).toMatch(/under 5 s, not judged/);
  });

  it('sequence gaps still FAIL with a hidden receiver; the hidden time is added as a note', () => {
    const base = samples({ seconds: 1800, mbps: jitter, vis: (i) => (i >= 100 && i < 200 ? 'hidden' : 'visible') });
    const seq = new SeqTracker();
    [0, 1, 2, 4].forEach((x) => seq.push(x));
    const s = summarize(input(base, { seq: seq.report() }));
    expect(s.verdict).toBe('FAIL');
    expect(s.reasons).toEqual(['sequence problems: 1 gaps, 1 missing, 0 out of order', 'note: receiver tab was hidden for 100 s']);
  });

  it('a relayed connection still FAILs with a hidden receiver', () => {
    const s = summarize(
      input(samples({ seconds: 1800, mbps: jitter, pairId: () => 'CP2', vis: (i) => (i < 60 ? 'hidden' : 'visible') })),
    );
    expect(s.verdict).toBe('FAIL');
    expect(s.reasons[0]).toBe('connection was relayed, not direct the whole run');
    expect(s.reasons).toContain('note: receiver tab was hidden for 60 s');
  });

  it('the other side leaving still FAILs with a hidden receiver or a pause, and lists the rate problem too', () => {
    const sleep: Pause = { side: 'other', atWall: T0, fromPerf: 50_000, toPerf: 60_000, wallMs: 8000, perfMs: 8000 };
    const s = summarize(
      input(samples({ seconds: 300, mbps: () => 20, vis: (i) => (i < 30 ? 'hidden' : 'visible') }), { stopReason: 'peer-left', pauses: [sleep] }),
    );
    expect(s.verdict).toBe('FAIL');
    expect(s.reasons).toEqual([
      'test did not finish (the other side left) after 300 s',
      'average 20 Mbps is below the 28 Mbps target',
      'note: receiver tab was hidden for 30 s',
      'note: a device slept or paused 1 time(s), 8.0 s in all',
    ]);
  });

  it('a pause only excuses the rate and stalls, not sequence gaps', () => {
    const sleep: Pause = { side: 'this', atWall: T0, fromPerf: 600_000, toPerf: 609_900, wallMs: 9900, perfMs: 200 };
    const seq = new SeqTracker();
    [0, 5].forEach((x) => seq.push(x));
    const s = summarize(input(samples({ seconds: 1800, mbps: jitter }), { pauses: [sleep], seq: seq.report() }));
    expect(s.verdict).toBe('FAIL');
    expect(s.reasons[1]).toBe('note: a device slept or paused 1 time(s), 9.9 s in all');
  });


  it('a receiver tab hidden is INCONCLUSIVE, not FAIL, and the failed checks are still listed', () => {
    const s = summarize(
      input(samples({ seconds: 1800, mbps: (i) => (i >= 600 && i < 605 ? 0 : 29.4), vis: (i) => (i >= 590 && i < 620 ? 'hidden' : 'visible') })),
    );
    expect(s.verdict).toBe('INCONCLUSIVE');
    expect(s.reasons[0]).toBe('receiver tab was hidden for 30 s');
    expect(s.reasons[1]).toMatch(/^also: a stall lasted 5\.0 s/);
  });

  it('both tabs hidden at once is INCONCLUSIVE and says so', () => {
    const s = summarize(
      input(
        samples({
          seconds: 1800,
          mbps: jitter,
          vis: (i) => (i >= 100 && i < 160 ? 'hidden' : 'visible'),
          peerVis: (i) => (i >= 100 && i < 400 ? 'hidden' : 'visible'),
        }),
      ),
    );
    expect(s.verdict).toBe('INCONCLUSIVE');
    expect(s.hidden).toMatchObject({ bothS: 60, receiverS: 60, senderS: 300 });
    expect(s.reasons).toEqual(['both tabs were hidden at the same time for 60 s', 'receiver tab was hidden for 60 s']);
  });

  it('the sender side records hidden time by role too', () => {
    const sent = samples({ seconds: 60, mbps: () => 0, vis: (i) => (i < 20 ? 'hidden' : 'visible') }).map((x) => ({
      ...x,
      sentBytes: 3_675_000,
      recvBytes: 0,
    }));
    const s = summarize(input(sent, { role: 'sender', stalls: null, seq: null, plannedS: 60 }));
    expect(s.hidden).toMatchObject({ senderS: 20, receiverS: 0 });
    expect(s.verdict).toBe('SENDER');
  });

  it('a stall during a sleep or pause is listed but not judged, and the run is INCONCLUSIVE', () => {
    const base = samples({ seconds: 1800, mbps: (i) => (i >= 600 && i < 610 ? 0 : 29.4) });
    const sleep: Pause = { side: 'this', atWall: T0 + 600_000, fromPerf: 600_000, toPerf: 609_900, wallMs: 9900, perfMs: 200 };
    const s = summarize(input(base, { pauses: [sleep] }));
    expect(s.stalls).toMatchObject({ count: 0, longestMs: 0, excludedForPause: 1 });
    expect(s.pauses).toMatchObject({ count: 1, totalWallMs: 9900, longestWallMs: 9900 });
    expect(s.verdict).toBe('INCONCLUSIVE');
    expect(s.reasons).toEqual(['a device slept or paused 1 time(s), 9.9 s in all']);
    const text = formatSummary(s);
    expect(text).toContain('1 more during a sleep or pause (not judged)');
    expect(text).toMatch(/Device slept or paused: 1 \(this device 9\.9 s at /);
  });

  it('a stall that does not overlap the pause is still judged', () => {
    const base = samples({ seconds: 1800, mbps: (i) => (i >= 600 && i < 605 ? 0 : 29.4) });
    const elsewhere: Pause = { side: 'other', atWall: T0, fromPerf: 1_000_000, toPerf: 1_010_000, wallMs: 4000, perfMs: 4000 };
    const s = summarize(input(base, { pauses: [elsewhere] }));
    expect(s.stalls).toMatchObject({ count: 1, excludedForPause: 0 });
    expect(s.reasons).toContain('also: a stall lasted 5.0 s (limit 2 s)');
  });

  it('partial first and last seconds count by their real length', () => {
    const s = summarize(
      input(samples({ seconds: 120, mbps: () => 29.4, durMs: (i) => (i === 0 ? 400 : i === 119 ? 300 : 1000) }), { plannedS: 120 }),
    );
    expect(s.durationS).toBeCloseTo(118.7, 1);
    expect(s.fullSeconds).toBe(118);
    expect(s.avgMbps).toBeCloseTo(29.4, 1);
    expect(s.verdict).toBe('PASS');
  });

  it('a run stopped early with clean checks is INCOMPLETE, a broken-off one FAILs', () => {
    const base = samples({ seconds: 300, mbps: jitter });
    expect(summarize(input(base, { stopReason: 'stopped-here' })).verdict).toBe('INCOMPLETE');
    const left = summarize(input(base, { stopReason: 'peer-left' }));
    expect(left.verdict).toBe('FAIL');
    expect(left.reasons.join(' ')).toMatch(/other side left/);
  });

  it('Max is MEASURED: no PASS or FAIL whatever happened, only numbers and notes', () => {
    const max = { targetMbps: null, pacedMbps: null };
    const s = summarize(input(samples({ seconds: 1800, mbps: (i) => 80 + (i % 7) }), max));
    expect(s.pctSecondsAtTarget).toBeNull();
    expect(s.verdict).toBe('MEASURED');
    expect(s.reasons).toEqual([]);
    expect(s.avgMbps).toBeGreaterThan(80);
    // A stall and a peer drop are reported in the numbers but give no FAIL.
    const rough = summarize(input(samples({ seconds: 300, mbps: (i) => (i >= 100 && i < 105 ? 0 : 90) }), { ...max, stopReason: 'peer-left' }));
    expect(rough.verdict).toBe('MEASURED');
    expect(rough.stalls?.count).toBe(1);
    expect(rough.reasons).toEqual(['stopped after 300 of 1800 s (peer-left)']);
    const text = formatSummary(rough);
    expect(text).toContain('Result: MEASURED (Max run: no pass or fail, read the numbers)');
    expect(text).toMatch(/Average received: [\d.]+ Mbps \(measured maximum\)/);
    expect(text).not.toMatch(/PASS|FAIL/);
  });

  it('the sender side has no verdict of its own', () => {
    const sent = samples({ seconds: 60, mbps: () => 0 }).map((x) => ({ ...x, sentBytes: 3_675_000, recvBytes: 0 }));
    const s = summarize(input(sent, { role: 'sender', stalls: null, seq: null, plannedS: 60 }));
    expect(s.verdict).toBe('SENDER');
    expect(s.avgMbps).toBeCloseTo(29.4, 2);
    const text = formatSummary(s);
    expect(text).toContain('SENDER');
    expect(text).not.toMatch(/Stalls|Sequence/);
  });

  it('formats a short plain-text summary that separates the target from the paced rate', () => {
    const s = summarize(
      input(samples({ seconds: 1800, mbps: () => 30.24, peerVis: (i) => (i < 600 ? 'hidden' : 'visible') }), { pacedMbps: 30.24 }),
    );
    const text = formatSummary(s);
    expect(text.split('\n').length).toBeLessThanOrEqual(14);
    expect(text).toContain('Result: PASS');
    expect(text).toContain(
      "Target: 28 Mbps. The sender paced at 30.24 Mbps (target + 8%), so the rate below is that paced rate, not the link's capacity",
    );
    expect(text).toContain('Ran 30:00 of 30:00 (completed)');
    expect(text).toContain(
      'Average received: 30.24 Mbps (paced at 30.24); worst 10 s: 30.24 Mbps; seconds at or above the 28 Mbps target: 100%',
    );
    expect(text).toContain('Stalls (over 1 s with no data): 0');
    expect(text).toContain('Connection: direct the whole run; srflx/udp -> prflx/udp, IPv4');
    expect(text).toContain('Tabs hidden: receiver 0 s, sender 600 s (30.24 Mbps while the sender was hidden), both at once 0 s');
    expect(text).not.toContain('slept');
    expect(text).toContain('Sender browser: PeerBrowser/2.0');
  });
});

describe('worstWindowMbps', () => {
  it('matches a brute-force minimum over all 10 s windows', () => {
    const mbps = Array.from({ length: 1800 }, (_, i) => 20 + 10 * Math.abs(Math.sin(i * 0.37)) + (i % 97 === 0 ? -15 : 0));
    const bytes = mbps.map((m) => (m * 1e6) / 8);
    const dur = mbps.map(() => 1000);
    let brute = Infinity;
    for (let k = 0; k + 10 <= mbps.length; k++) {
      brute = Math.min(brute, mbps.slice(k, k + 10).reduce((a, b) => a + b, 0) / 10);
    }
    expect(worstWindowMbps(bytes, dur, 10)).toBeCloseTo(brute, 9);
  });

  it('uses everything when there are fewer than 10 seconds', () => {
    expect(worstWindowMbps([1_000_000, 3_000_000], [1000, 1000], 10)).toBeCloseTo(16, 9);
    expect(worstWindowMbps([], [], 10)).toBe(0);
  });
});
