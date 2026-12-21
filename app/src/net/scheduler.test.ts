import { afterAll, describe, expect, it } from 'vitest';
import type { Clock } from './channel.ts';
import { FakeClock } from './fakeClock.ts';
import { FakeWire } from './fakeChannel.ts';
import { decodeFrame, type FrameHeader } from './protocol.ts';
import { SendScheduler, type DoneInfo, type SchedulerConfig } from './scheduler.ts';

const MiB = 1024 * 1024;

interface ReceiverModel {
  /** The receiver confirms at most this many bytes per second (models a slow receiver or a queue the sender cannot see). Default: no limit. */
  confirmBps?: number;
  /** No confirmations at all between these times (ms). */
  silentFrom?: number;
  silentTo?: number;
  /** Bytes the receiver wrongly adds to its totals (junk on the channel), from the given time (ms). */
  extraBytes?: number;
  extraFrom?: number;
}

/**
 * The sender's clock in a hidden tab from `hiddenFrom` (ms) on: its timers fire only on whole seconds
 * (Chrome's throttling of background tabs). Its messages (progress) are not delayed.
 */
function hiddenTabClock(clock: FakeClock, hiddenFrom: number): Clock {
  return {
    now: () => clock.now(),
    setTimeout: (fn: () => void, ms: number) => {
      const now = clock.now();
      if (now < hiddenFrom) return clock.setTimeout(fn, ms);
      const due = Math.ceil((now + Math.max(ms, 1)) / 1000) * 1000;
      return clock.setTimeout(fn, due - now);
    },
    clearTimeout: (h: unknown) => clock.clearTimeout(h),
  };
}

/**
 * A scheduler on a fake wire, with a receiver that sends progress back like Link does (every 50 ms,
 * after the wire's latency). With `hiddenFrom`, the sender's tab is hidden from then on.
 */
function setup(bandwidthBytesPerSec: number, latencyMs: number, config: Partial<SchedulerConfig> = {}, rxModel: ReceiverModel = {}, hiddenFrom?: number) {
  const clock = new FakeClock();
  const wire = new FakeWire({ bandwidthBytesPerSec, latencyMs, clock });
  const [tx, rx] = wire.channelPair('bulk');
  rx.binaryType = 'arraybuffer';
  const frames: (FrameHeader & { at: number; size: number })[] = [];
  let arrived = 0;
  let confirmed = 0;
  let lastConfirmAt = 0;
  const holder: { s: SendScheduler | null } = { s: null };
  const confirm = () => {
    const now = clock.now();
    if (rxModel.silentFrom !== undefined && now >= rxModel.silentFrom && now < (rxModel.silentTo ?? Infinity)) return;
    const allowed = rxModel.confirmBps === undefined ? arrived : Math.min(arrived, confirmed + (rxModel.confirmBps * (now - lastConfirmAt)) / 1000);
    lastConfirmAt = now;
    if (allowed <= confirmed) return;
    confirmed = Math.floor(allowed);
    const total = confirmed + (rxModel.extraBytes !== undefined && now >= (rxModel.extraFrom ?? 0) ? rxModel.extraBytes : 0);
    clock.setTimeout(() => holder.s?.onProgress(total), latencyMs);
  };
  rx.addEventListener('message', (e) => {
    const data = (e as MessageEvent).data as ArrayBuffer;
    const r = decodeFrame(data);
    if (!r.ok) throw new Error(r.reason);
    frames.push({ ...r.header, at: clock.now(), size: data.byteLength });
    arrived += data.byteLength;
  });
  const tick = () => {
    confirm();
    clock.setTimeout(tick, 50);
  };
  clock.setTimeout(tick, 50);
  clock.advance(0); // channels open
  const done: DoneInfo[] = [];
  const senderClock = hiddenFrom === undefined ? clock : hiddenTabClock(clock, hiddenFrom);
  const s = new SendScheduler(tx, { session: 77, clock: senderClock, config, onDone: (d) => done.push(d) });
  holder.s = s;
  const bytesBetween = (from: number, to: number) => frames.filter((f) => f.at > from && f.at <= to).reduce((n, f) => n + f.size, 0);
  return { clock, wire, tx, rx, frames, done, s, bytesBetween };
}

const windowOf = (n: number, fill = 1) => new Uint8Array(n).fill(fill);
const results: string[] = [];

describe('SendScheduler', () => {
  it('never lets bufferedAmount exceed the cap, on a slow link', async () => {
    const t = setup(5e6, 20);
    for (let i = 1; i <= 3; i++) {
      expect(t.s.request(i, i, false)).toBe('ok');
      expect(t.s.supply(i, windowOf(6 * MiB, i))).toBe('ok');
    }
    let maxSeen = 0;
    const ok = await t.clock.until(() => {
      maxSeen = Math.max(maxSeen, t.tx.bufferedAmount);
      return t.done.length === 3;
    }, 20_000, 5);
    expect(ok).toBe(true);
    expect(t.tx.maxBufferedAmount).toBeLessThanOrEqual(MiB);
    expect(t.s.stats().maxBufferedSeen).toBeLessThanOrEqual(MiB);
    expect(maxSeen).toBeLessThanOrEqual(MiB);
    // Every frame arrived, in order per window.
    for (let i = 1; i <= 3; i++) {
      const mine = t.frames.filter((f) => f.requestId === i);
      expect(mine.map((f) => f.chunkIndex)).toEqual(mine.map((_, k) => k));
      expect(mine.every((f) => f.session === 77 && f.windowIndex === i)).toBe(true);
    }
    expect(t.done.map((d) => d.id)).toEqual([1, 2, 3]);
  });

  it('starts at a modest rate and ramps up to the link rate', async () => {
    const t = setup(10e6, 10);
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(48 * MiB));
    await t.clock.until(() => t.done.length === 1, 20_000, 5);
    const first = t.frames[0].at;
    // First 200 ms: about the start rate (1 MB/s), so at most a few frames.
    const early = t.bytesBetween(first - 1, first + 200);
    expect(early).toBeLessThan(400_000);
    // Later the link (10 MB/s, below the default 15 MB/s ceiling) is the limit, and the sender keeps it full.
    const steady = t.bytesBetween(first + 2000, first + 3000);
    expect(steady).toBeGreaterThan(0.9 * 10e6);
    expect(t.tx.maxBufferedAmount).toBeLessThanOrEqual(MiB);
    // Ramp time: from 1 MB/s to 10 MB/s in under 2 s.
    let reachedAt = Infinity;
    for (let at = first; at < first + 4000; at += 100) {
      if (t.bytesBetween(at, at + 200) >= 0.85 * 10e6 * 0.2) {
        reachedAt = at - first;
        break;
      }
    }
    expect(reachedAt).toBeLessThan(2000);
  });

  it('ramps up to the rate ceiling on a fast link and starts gently again after idle time', async () => {
    const t = setup(Infinity, 1);
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(32 * MiB));
    await t.clock.until(() => t.done.length === 1, 20_000, 5);
    expect(t.s.stats().pacingBps).toBe(15e6);
    const steady = t.bytesBetween(1500, 2000) * 2;
    expect(steady).toBeGreaterThan(0.9 * 15e6);
    expect(steady).toBeLessThan(1.1 * 15e6);
    await t.clock.run(6000, 100);
    const before = t.frames.length;
    t.s.request(2, 1, false);
    t.s.supply(2, windowOf(8 * MiB));
    const start = t.clock.now();
    await t.clock.run(200, 5);
    const sent = t.frames.slice(before).filter((f) => f.at <= start + 200).reduce((n, f) => n + f.size, 0);
    expect(sent).toBeLessThan(400_000);
  });

  const urgentAfterIdle = async (config: Partial<SchedulerConfig>) => {
    const t = setup(Infinity, 1, config);
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(32 * MiB));
    await t.clock.until(() => t.done.length === 1, 20_000, 5);
    await t.clock.run(6000, 100);
    t.s.request(2, 1, true);
    t.s.supply(2, windowOf(10 * 1e6));
    const start = t.clock.now();
    await t.clock.until(() => t.done.length === 2, 20_000, 5);
    return t.clock.now() - start;
  };

  it('a 10 MB seek window after a pause: gentle start vs resuming at half the bandwidth', async () => {
    const gentle = await urgentAfterIdle({ urgentResumeShare: 0 });
    const resumed = await urgentAfterIdle({});
    console.log(`[metrics] 10 MB urgent window after 6 s idle at the 120 Mbps ceiling: ${gentle} ms from the gentle start, ${resumed} ms resuming at half the bandwidth`);
    expect(resumed).toBeLessThan(gentle - 300);
  });

  it('starts an urgent window after idle time at half the bandwidth measured before, not from the gentle start', async () => {
    const t = setup(Infinity, 1);
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(32 * MiB));
    await t.clock.until(() => t.done.length === 1, 20_000, 5);
    await t.clock.run(6000, 100);
    const before = t.frames.length;
    t.s.request(2, 1, true);
    t.s.supply(2, windowOf(8 * MiB));
    const start = t.clock.now();
    await t.clock.until(() => t.done.length === 2, 20_000, 5);
    const sent = t.frames.slice(before).filter((f) => f.at <= start + 200).reduce((n, f) => n + f.size, 0);
    // 200 ms at 60 Mbps is 1.5 MB (at the gentle 8 Mbps start it would be 0.2 MB).
    expect(sent).toBeGreaterThan(1_200_000);
    expect(sent).toBeLessThan(1_800_000);
    const tookMs = t.clock.now() - start;
    console.log(`[metrics] urgent 8 MiB window after 6 s idle on a 120 Mbps link: ${tookMs} ms`);
    expect(tookMs).toBeLessThan(800);
  });

  it('starts gently after a long idle time even for an urgent window (the link may have changed)', async () => {
    const t = setup(Infinity, 1);
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(32 * MiB));
    await t.clock.until(() => t.done.length === 1, 20_000, 5);
    await t.clock.run(61_000, 500);
    const before = t.frames.length;
    t.s.request(2, 1, true);
    t.s.supply(2, windowOf(8 * MiB));
    const start = t.clock.now();
    await t.clock.run(200, 5);
    const sent = t.frames.slice(before).filter((f) => f.at <= start + 200).reduce((n, f) => n + f.size, 0);
    expect(sent).toBeLessThan(400_000);
  });

  it('lets urgent requests jump the queue, even ahead of a half-sent window', async () => {
    const t = setup(4e6, 5);
    t.s.request(1, 10, false);
    t.s.supply(1, windowOf(4 * MiB));
    t.s.request(2, 11, false);
    t.s.supply(2, windowOf(2 * MiB));
    await t.clock.run(300, 5);
    const sentOf1 = t.frames.filter((f) => f.requestId === 1).length;
    expect(sentOf1).toBeGreaterThan(0);
    t.s.request(3, 500, true);
    t.s.supply(3, windowOf(MiB));
    await t.clock.until(() => t.done.length === 3, 20_000, 5);
    const order = t.frames.map((f) => f.requestId);
    const firstUrgent = order.indexOf(3);
    const lastUrgent = order.lastIndexOf(3);
    // Window 1 was interrupted (it has frames after the urgent one) and window 2 waited for both.
    expect(order.lastIndexOf(1)).toBeGreaterThan(lastUrgent);
    expect(order.indexOf(2)).toBeGreaterThan(lastUrgent);
    // At most the ~1 MiB already handed to the channel went out between the urgent request and its first frame.
    const framesBetween = order.slice(0, firstUrgent).length - sentOf1;
    expect(framesBetween * 64 * 1024).toBeLessThanOrEqual(MiB + 64 * 1024);
    expect(t.done.map((d) => d.id)).toEqual([3, 1, 2]);
  });

  it('removes queued frames on cancel; only what was already buffered still arrives', async () => {
    const t = setup(4e6, 5);
    // Every frame handed to the channel, by request id.
    const sentOf: number[] = [];
    const send = t.tx.send.bind(t.tx);
    t.tx.send = (data) => {
      const r = decodeFrame(data as ArrayBuffer);
      if (r.ok) sentOf.push(r.header.requestId);
      send(data);
    };
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(8 * MiB));
    t.s.request(2, 1, false);
    t.s.supply(2, windowOf(MiB));
    await t.clock.run(500, 5);
    const sentBefore = sentOf.length;
    const before = t.frames.length;
    const unarrivedOf1 = (sentOf.filter((id) => id === 1).length - t.frames.filter((f) => f.requestId === 1).length) * (64 * 1024);
    expect(t.s.cancel([1])).toBe(1);
    expect(t.s.has(1)).toBe(false);
    await t.clock.until(() => t.done.length === 1, 20_000, 5);
    // Nothing of request 1 was sent after the cancel; what still arrived was already in the channel or on the wire.
    expect(sentOf.slice(sentBefore).filter((id) => id === 1)).toEqual([]);
    const lateOf1 = t.frames.slice(before).filter((f) => f.requestId === 1).reduce((n, f) => n + f.size, 0);
    expect(lateOf1).toBeLessThanOrEqual(unarrivedOf1);
    expect(lateOf1).toBeLessThanOrEqual(MiB);
    expect(t.done.map((d) => d.id)).toEqual([2]);
    expect(t.s.stats().queueLength).toBe(0);
  });

  it('honours an optional max rate', async () => {
    const t = setup(Infinity, 1, { maxRateBps: 2e6 });
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(16 * MiB));
    await t.clock.run(4000, 5);
    const rate = t.bytesBetween(2000, 4000) / 2;
    expect(rate).toBeGreaterThan(1.8e6);
    expect(rate).toBeLessThan(2.2e6);
  });

  it('skips a window whose bytes are not ready and refuses duplicates, overflows and oversized windows', async () => {
    const t = setup(Infinity, 1, { maxQueuedRequests: 3 });
    expect(t.s.request(1, 0, false)).toBe('ok');
    expect(t.s.request(1, 0, false)).toBe('duplicate');
    expect(t.s.request(2, 1, false)).toBe('ok');
    expect(t.s.request(3, 2, false)).toBe('ok');
    expect(t.s.request(4, 3, false)).toBe('queue-full');
    expect(t.s.supply(9, windowOf(10))).toBe('unknown');
    expect(t.s.supply(3, new Uint8Array(64 * MiB + 1))).toBe('too-large');
    t.s.supply(2, windowOf(4 * MiB));
    expect(t.s.supply(2, windowOf(1000))).toBe('already-supplied');
    await t.clock.until(() => t.done.length === 1, 5000, 5);
    expect(t.done[0].id).toBe(2);
  });

  it('slows down to what the receiver confirms when the channel drains faster than the network (no runaway queue)', async () => {
    // The channel takes everything at once (as Chrome moves data into SCTP), but only 5 MB/s is confirmed.
    const t = setup(Infinity, 10, {}, { confirmBps: 5e6 });
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(48 * MiB));
    let maxInFlight = 0;
    const start = t.clock.now();
    while (t.clock.now() - start < 6000) {
      await t.clock.run(50, 10);
      maxInFlight = Math.max(maxInFlight, t.s.stats().inFlightBytes);
    }
    // Bytes in flight stay bounded in time: under 400 ms at the confirmed rate, startup included.
    expect(maxInFlight).toBeLessThanOrEqual(0.4 * 5e6);
    // The send rate settles near the confirmed rate instead of running away.
    const rate = t.bytesBetween(start + 3000, start + 6000) / 3;
    expect(rate).toBeGreaterThan(0.8 * 5e6);
    expect(rate).toBeLessThan(1.2 * 5e6);
    expect(t.s.stats().pacingBps).toBeLessThan(8e6);
  });

  // A link slower than the movie keeps the queue full for minutes: the in-flight bound must not creep up.
  for (const [label, confirmBps] of [['28 Mbps', 3.5e6], ['100 Mbps', 12.5e6]] as const) {
    it(`keeps bytes in flight bounded over 60 s of sustained sending at ${label} (a queue the sender cannot see)`, async () => {
      // As in Chrome: the channel takes everything at once; only the receiver's confirmations show the link rate.
      const t = setup(Infinity, 15, {}, { confirmBps });
      const win = windowOf(8 * MiB, 3);
      let id = 1;
      const feed = () => {
        while (t.s.stats().queueLength < 3) {
          t.s.request(id, id, false);
          t.s.supply(id, win);
          id++;
        }
      };
      feed();
      const perSecond: number[] = [];
      for (let sec = 0; sec < 60; sec++) {
        let max = 0;
        for (let k = 0; k < 20; k++) {
          await t.clock.run(50, 10);
          feed();
          max = Math.max(max, t.s.stats().inFlightBytes);
        }
        perSecond.push(max);
      }
      const ms = (bytes: number) => (bytes * 1000) / confirmBps;
      const afterStartup = Math.max(...perSecond.slice(3));
      const firstHalf = Math.max(...perSecond.slice(3, 30));
      const secondHalf = Math.max(...perSecond.slice(30));
      // In time at the link rate: the minimum RTT (~30-50 ms here) plus the 150 ms headroom, never seconds.
      expect(ms(Math.max(...perSecond))).toBeLessThan(300);
      expect(ms(afterStartup)).toBeLessThan(250);
      // No creep: the second half is no worse than the first.
      expect(secondHalf).toBeLessThanOrEqual(firstHalf * 1.15);
      // And the link stays busy.
      const delivered = t.bytesBetween(5000, 60_000) / 55;
      expect(delivered).toBeGreaterThan(0.9 * confirmBps);
    }, 60_000);
  }

  it('validates the max rate and never busy-loops on a tiny one', async () => {
    const t = setup(Infinity, 1);
    for (const bad of [0, -1, NaN, Infinity]) expect(() => t.s.setMaxRate(bad)).toThrow(RangeError);
    expect(() => setup(Infinity, 1, { maxRateBps: 0 })).toThrow(RangeError);
    // Count the timers a scheduler with a tiny ceiling arms.
    const clock = new FakeClock();
    let armed = 0;
    const counting = {
      now: () => clock.now(),
      setTimeout: (fn: () => void, ms: number) => {
        armed++;
        return clock.setTimeout(fn, ms);
      },
      clearTimeout: (h: unknown) => clock.clearTimeout(h),
    };
    const wire = new FakeWire({ clock });
    const [tx] = wire.channelPair('bulk');
    clock.advance(0);
    const done: DoneInfo[] = [];
    const s = new SendScheduler(tx, { session: 1, clock: counting, config: { maxRateBps: 1000 }, onDone: (d) => done.push(d) });
    s.request(1, 0, false);
    s.supply(1, windowOf(MiB));
    armed = 0;
    for (let i = 0; i < 1000; i++) clock.advance(1);
    // One second: the 200 ms ramp timer and a paced wait of about a minute per frame, not one timer per millisecond.
    expect(armed).toBeLessThanOrEqual(8);
    s.close();
  });

  it('stops sending when confirmations stop (a stall) and starts gently afterwards', async () => {
    const t = setup(20e6, 10, {}, { silentFrom: 2000, silentTo: 4000 });
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(64 * MiB));
    await t.clock.run(1990, 10);
    const before = t.frames.length;
    await t.clock.run(2000, 10);
    const during = t.frames.slice(before).reduce((n, f) => n + f.size, 0);
    // Nothing confirmed for 2 s: at most the in-flight cap more went out.
    expect(during).toBeLessThanOrEqual(t.s.stats().inFlightBytes + 64 * 1024);
    expect(during).toBeLessThan(8 * MiB);
    await t.clock.until(() => t.done.length === 1, 30_000, 10);
  });

  for (const [label, wireBps, confirmBps] of [['28 Mbps, hidden queue', Infinity, 3.5e6], ['100 Mbps, hidden queue', Infinity, 12.5e6], ['100 Mbps, on the wire', 12.5e6, undefined]] as const) {
    it(`never hands the channel a burst, also when probe-rtt ends (${label})`, async () => {
      const t = setup(wireBps, 15, {}, { confirmBps });
      // Bytes handed to send() at each instant.
      const batches = new Map<number, number>();
      const send = t.tx.send.bind(t.tx);
      t.tx.send = (data) => {
        const now = t.clock.now();
        batches.set(now, (batches.get(now) ?? 0) + (data as ArrayBuffer).byteLength);
        send(data);
      };
      const win = windowOf(8 * MiB, 3);
      let id = 1;
      const feed = () => {
        while (t.s.stats().queueLength < 3) {
          t.s.request(id, id, false);
          t.s.supply(id, win);
          id++;
        }
      };
      feed();
      let probes = 0;
      let prevMode = t.s.stats().mode;
      for (let k = 0; k < 35_000 / 20; k++) {
        await t.clock.run(20, 5);
        feed();
        const mode = t.s.stats().mode;
        if (mode === 'probe-rtt' && prevMode !== 'probe-rtt') probes++;
        prevMode = mode;
      }
      const largest = Math.max(...[...batches.values()]);
      expect(probes).toBeGreaterThanOrEqual(2);
      // A frame is 64 KiB: a couple at once, never 100 ms of the rate (1.2 MiB at 100 Mbps).
      expect(largest).toBeLessThanOrEqual(3 * 64 * 1024);
    });
  }

  // A hidden sender tab (timers once a second) must still send at the link rate: progress messages clock
  // it. Measured from 10 s to 60 s; also the largest batch handed to the channel at one instant.
  for (const mbps of [28, 100]) {
    for (const latency of [5, 15]) {
      for (const [view, hiddenFrom] of [['visible', undefined], ['hidden from the start', 0], ['hidden after 10 s', 10_000]] as const) {
        it(`keeps the link rate in a ${view} sender tab (${mbps} Mbps, one-way ${latency} ms)`, async () => {
          const rate = (mbps * 1e6) / 8;
          const t = setup(Infinity, latency, {}, { confirmBps: rate }, hiddenFrom);
          const batches = new Map<number, number>();
          const send = t.tx.send.bind(t.tx);
          t.tx.send = (data) => {
            const now = t.clock.now();
            if (now >= 10_000) batches.set(now, (batches.get(now) ?? 0) + (data as ArrayBuffer).byteLength);
            send(data);
          };
          const win = windowOf(8 * MiB, 5);
          let id = 1;
          const feed = () => {
            while (t.s.stats().queueLength < 3) {
              t.s.request(id, id, false);
              t.s.supply(id, win);
              id++;
            }
          };
          const runFor = async (ms: number) => {
            for (let k = 0; k < ms / 100; k++) {
              await t.clock.run(100, 10);
              feed();
            }
          };
          feed();
          await runFor(10_000);
          const from = t.clock.now();
          await runFor(50_000);
          const got = (t.bytesBetween(from, t.clock.now()) * 8) / 50 / 1e6;
          const largest = Math.max(...[...batches.values()]);
          results.push(`${view.padEnd(21)} ${mbps} Mbps, ${latency} ms: ${got.toFixed(1)} Mbps (${Math.round((got / mbps) * 100)}%), largest batch ${Math.round(largest / 1024)} KiB`);
          expect(got).toBeGreaterThanOrEqual(0.9 * mbps);
          // Visible: N1's bound (a few frames, never 100 ms of the rate). Hidden: sending happens only
          // when a progress message arrives (every 50 ms), so a batch is about what that one confirmed.
          if (hiddenFrom === undefined) expect(largest).toBeLessThanOrEqual(3 * 64 * 1024);
          else expect(largest).toBeLessThanOrEqual(Math.max(3 * 64 * 1024, rate * 0.1));
        }, 120_000);
      }
    }
  }
  afterAll(() => {
    if (process.env.SCHED_SIM_LOG) console.log(results.join('\n'));
  });

  it('one absurd progress total does not stop sending', async () => {
    const t = setup(20e6, 10);
    const errors: string[] = [];
    const s = new SendScheduler(t.tx, { session: 77, clock: t.clock, onDone: (d) => t.done.push(d), onError: (w) => errors.push(w) });
    // The setup's receiver confirms to the setup's scheduler; this one gets its own honest confirmations.
    t.s.close();
    let arrived = 0;
    t.rx.addEventListener('message', (e) => (arrived += ((e as MessageEvent).data as ArrayBuffer).byteLength));
    const tick = () => {
      const total = arrived;
      t.clock.setTimeout(() => s.onProgress(total), 10);
      t.clock.setTimeout(tick, 50);
    };
    tick();
    s.request(1, 0, false);
    s.supply(1, windowOf(16 * MiB));
    await t.clock.run(300, 10);
    s.onProgress(2 ** 50);
    expect(await t.clock.until(() => t.done.length === 1, 10_000, 10)).toBe(true);
    s.request(2, 1, false);
    s.supply(2, windowOf(8 * MiB));
    expect(await t.clock.until(() => t.done.length === 2, 10_000, 10)).toBe(true);
    expect(errors).toEqual(['progress']);
    expect(s.stats().inFlightBytes).toBeGreaterThanOrEqual(0);
  });

  it('keeps going when the receiver reports more bytes than were sent', async () => {
    // A peer that also counted junk it received: its totals run ahead of what this side sent.
    const t = setup(20e6, 10, {}, { extraBytes: 5 * MiB, extraFrom: 300 });
    t.s.request(1, 0, false);
    t.s.supply(1, windowOf(16 * MiB));
    expect(await t.clock.until(() => t.done.length === 1, 10_000, 10)).toBe(true);
    t.s.request(2, 1, false);
    t.s.supply(2, windowOf(8 * MiB));
    expect(await t.clock.until(() => t.done.length === 2, 10_000, 10)).toBe(true);
    expect(t.s.stats().inFlightBytes).toBeGreaterThanOrEqual(0);
  });
});
