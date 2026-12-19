import { describe, expect, it } from 'vitest';
import { DEFAULT_PACER, Pacer, pacedBytesPerMs, validatePacerConfig, type PacerConfig } from './pacer.ts';

const MSG = 64 * 1024;
// Decision tests pin headroom at 1.05 so the byte counts below stay readable (28 Mbps -> 3675 B/ms).
const cfg = (targetMbps: number | null, extra: Partial<PacerConfig> = {}): PacerConfig => ({ ...DEFAULT_PACER, headroom: 1.05, targetMbps, ...extra });

describe('Pacer decisions', () => {
  it('paces at target times headroom', () => {
    expect(pacedBytesPerMs(cfg(28))).toBeCloseTo((28e6 * 1.05) / 8 / 1000, 6); // 3675 B/ms
    expect(pacedBytesPerMs(cfg(null))).toBeNull();
  });

  it('sends one message at once, then waits for credit', () => {
    const p = new Pacer(cfg(28), 0);
    const d = p.decide(0, 0);
    expect(d).toEqual({ count: 1, blockedBy: 'credit', waitMs: 20 });
    p.commit(1);
    // 100 ms later: 367500 bytes of credit = 5 messages, 39820 left over; next message in 7 ms, but at least minWaitMs.
    const d2 = p.decide(100, 0);
    expect(d2.count).toBe(5);
    expect(d2.blockedBy).toBe('credit');
    expect(d2.waitMs).toBe(20);
  });

  it('reports the exact credit wait when it is longer than minWaitMs', () => {
    const p = new Pacer(cfg(28, { minWaitMs: 1 }), 0);
    p.commit(p.decide(0, 0).count);
    const d = p.decide(0, 0);
    expect(d.count).toBe(0);
    expect(d.waitMs).toBe(Math.ceil(MSG / 3675)); // 18 ms per message at 29.4 Mbps
  });

  it('caps unused credit so a long pause gives a bounded burst', () => {
    const p = new Pacer(cfg(28, { highWaterBytes: 64 * 1024 * 1024 }), 0);
    p.commit(p.decide(0, 0).count);
    const d = p.decide(60_000, 0); // a minute of silence
    // maxCreditMs = 2 s at 3675 B/ms = 7.35 MB = 112 messages, not 3364.
    expect(d.count).toBe(Math.floor((2000 * 3675) / MSG));
  });

  it('never fills past the high-water mark and then waits for bufferedamountlow', () => {
    const p = new Pacer(cfg(70), 0);
    p.commit(p.decide(0, 0).count);
    const d = p.decide(1500, 3.5 * 1024 * 1024); // plenty of credit, buffer nearly full
    expect(d).toEqual({ count: 8, blockedBy: 'buffer', waitMs: null }); // 0.5 MiB of room
    const full = p.decide(1500, 4 * 1024 * 1024 - 100);
    expect(full).toEqual({ count: 0, blockedBy: 'buffer', waitMs: null });
  });

  it('Max mode is flow control only', () => {
    const p = new Pacer(cfg(null), 0);
    expect(p.decide(0, 0)).toEqual({ count: 64, blockedBy: 'buffer', waitMs: null });
    expect(p.decide(0, 3 * 1024 * 1024)).toEqual({ count: 16, blockedBy: 'buffer', waitMs: null });
  });

  it('commit only spends what was sent and never goes negative', () => {
    const p = new Pacer(cfg(28), 0);
    p.decide(0, 0);
    p.commit(5);
    expect(p.decide(0, 0).count).toBe(0);
    expect(p.decide(18, 0).count).toBe(1);
  });

  it('rejects a low-water mark that a full buffer would not cross', () => {
    expect(() => validatePacerConfig(cfg(28, { lowWaterBytes: 4 * 1024 * 1024 - MSG }))).toThrow();
    expect(() => validatePacerConfig(cfg(0))).toThrow();
  });
});

interface SimOptions {
  targetMbps: number | null;
  linkMbps: number;
  seconds: number;
  rttMs: number;
  /** Sender tab hidden: its credit timer only fires on whole seconds, like Chrome's hidden-tab timers. */
  senderHidden: boolean;
  /** Receiver tab hidden: its 25 ms ticks are cut to one a second too. */
  receiverHidden: boolean;
}

/**
 * Millisecond-step simulation of one data channel with every wake-up source the session uses: the
 * buffer drains at the link rate, bufferedamountlow fires on the downward crossing of the low-water
 * mark, the receiver acks each message one round trip after it left the buffer and ticks every 25 ms
 * during paced tests, and the pacer's credit timer is the only sender-side timer.
 */
function simulate(o: SimOptions) {
  const c: PacerConfig = { ...DEFAULT_PACER, targetMbps: o.targetMbps };
  const paced = o.targetMbps !== null;
  const pacer = new Pacer(c, 0);
  const drainPerMs = (o.linkMbps * 1e6) / 8 / 1000;
  const perSecond = new Array<number>(o.seconds).fill(0);
  const acks: number[] = [];
  let ackIdx = 0;
  let buffered = 0;
  let maxBuffered = 0;
  let drained = 0;
  let timerDue: number | null = null;
  let timerFires = 0;

  const pump = (now: number) => {
    const d = pacer.decide(now, buffered);
    buffered += d.count * MSG;
    pacer.commit(d.count);
    maxBuffered = Math.max(maxBuffered, buffered);
    if (d.blockedBy === 'credit' && d.waitMs !== null) {
      const due = now + d.waitMs;
      const aligned = o.senderHidden ? Math.ceil(due / 1000) * 1000 : due;
      // The session keeps one pending timer, the earlier one.
      if (timerDue === null || aligned < timerDue) timerDue = aligned;
    }
  };

  pump(0);
  const tickEvery = o.receiverHidden ? 1000 : 25;
  for (let now = 1; now <= o.seconds * 1000; now++) {
    const before = buffered;
    const out = Math.min(buffered, drainPerMs);
    buffered -= out;
    const arrive = Math.floor((now - 1 + o.rttMs / 2) / 1000);
    if (arrive < o.seconds) perSecond[arrive] += out;
    const msgsBefore = Math.floor(drained / MSG);
    drained += out;
    if (paced) for (let k = msgsBefore; k < Math.floor(drained / MSG); k++) acks.push(now + o.rttMs);

    let wake = before > c.lowWaterBytes && buffered <= c.lowWaterBytes;
    if (timerDue !== null && now >= timerDue) {
      timerDue = null;
      timerFires++;
      wake = true;
    }
    while (ackIdx < acks.length && acks[ackIdx] <= now) {
      ackIdx++;
      wake = true;
    }
    if (paced && now % tickEvery === 0) wake = true;
    if (wake) pump(now);
  }
  const mbps = perSecond.map((b) => (b * 8) / 1e6);
  const avg = mbps.reduce((a, b) => a + b, 0) / mbps.length;
  // The first and last seconds are partial (ramp-up, data still in flight at the end).
  const inner = mbps.slice(1, -1);
  return { mbps, avg, minInner: Math.min(...inner), maxBuffered, timerFires };
}

const base = { linkMbps: 100, seconds: 120, rttMs: 30, senderHidden: false, receiverHidden: false };

describe('Pacer in a simulated link', () => {
  it('holds 28 Mbps with both tabs visible, every second at or above target', () => {
    const r = simulate({ ...base, targetMbps: 28 });
    expect(r.avg).toBeGreaterThanOrEqual(28);
    expect(r.avg).toBeLessThan(28 * (DEFAULT_PACER.headroom + 0.01));
    expect(r.minInner).toBeGreaterThanOrEqual(28);
    expect(r.maxBuffered).toBeLessThanOrEqual(DEFAULT_PACER.highWaterBytes);
    expect(r.timerFires).toBeLessThanOrEqual(120 * 50);
  });

  it('holds 70 Mbps with the sender hidden: receiver ticks replace the throttled timer', () => {
    const r = simulate({ ...base, targetMbps: 70, rttMs: 1, senderHidden: true });
    expect(r.avg).toBeGreaterThanOrEqual(70);
    expect(r.minInner).toBeGreaterThanOrEqual(70);
    expect(r.maxBuffered).toBeLessThanOrEqual(DEFAULT_PACER.highWaterBytes);
  });

  it('holds 28 and 70 Mbps with both tabs hidden when the round trip is 30 ms (acks keep it going)', () => {
    for (const targetMbps of [28, 70]) {
      const r = simulate({ ...base, targetMbps, senderHidden: true, receiverHidden: true });
      expect(r.avg).toBeGreaterThanOrEqual(targetMbps);
      expect(r.minInner).toBeGreaterThanOrEqual(targetMbps);
    }
  });

  it('both tabs hidden on one machine (1 ms round trip): the average holds, single seconds may dip', () => {
    const r = simulate({ ...base, targetMbps: 70, rttMs: 1, senderHidden: true, receiverHidden: true });
    expect(r.avg).toBeGreaterThanOrEqual(70 * 0.99);
    expect(r.maxBuffered).toBeLessThanOrEqual(DEFAULT_PACER.highWaterBytes);
  });

  it('Max fills the link without exceeding the buffer cap', () => {
    const r = simulate({ ...base, targetMbps: null, linkMbps: 300, seconds: 30, senderHidden: true, receiverHidden: true });
    expect(r.minInner).toBeGreaterThan(299);
    expect(r.maxBuffered).toBeLessThanOrEqual(DEFAULT_PACER.highWaterBytes);
  });

  it('a link slower than the target gets its own rate and the buffer stays capped', () => {
    const r = simulate({ ...base, targetMbps: 70, linkMbps: 40, seconds: 60 });
    expect(r.avg).toBeGreaterThan(39.5);
    expect(r.avg).toBeLessThan(70);
    expect(r.maxBuffered).toBeLessThanOrEqual(DEFAULT_PACER.highWaterBytes);
  });
});
