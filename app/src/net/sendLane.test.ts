// The sender's arithmetic over the lanes, on its own (lanes.test.ts runs it through two Links).
import { describe, expect, it } from 'vitest';
import type { ChannelLike } from './channel.ts';
import { MAX_FRAME_BYTES } from './protocol.ts';
import { LANE_STALL_MS, SendLane, SendLanes } from './sendLane.ts';

const F = MAX_FRAME_BYTES;
const channel = (o: { open?: boolean } = {}) => ({ readyState: o.open === false ? 'closed' : 'open', bufferedAmount: 0 }) as unknown as ChannelLike;

/** Lanes that each deliver `bps` bytes per second, `rtt` ms apart, with the ping given by `ping`. */
function run(o: { lanes: number; bps: number; rtt: number; ms: number; ceiling?: number; ping?: (now: number, onTheWay: number) => number }) {
  const s = new SendLanes<number>(0);
  const line = Array.from({ length: o.lanes }, (_, i) => ({ id: i + 1, busyUntil: 0, arrived: 0, due: [] as { at: number; len: number }[] }));
  for (const l of line) s.add(l.id, channel(), 0);
  s.ping(o.rtt, 0);
  let sent = 0;
  let most = 0;
  const marks: number[] = [];
  for (let now = 0; now < o.ms; now += 5) {
    for (const l of line) {
      while (l.due.length && l.due[0].at <= now) l.arrived += l.due.shift()!.len;
      if (now % 50 === 0) s.confirm(l.id, l.arrived, now);
    }
    if (now % 100 === 0) s.ping(o.ping?.(now, s.onTheWay(now)) ?? o.rtt, now);
    s.adjust(now, o.ceiling ?? 15e6, 0);
    for (;;) {
      const lane = s.pick(F, now);
      if (lane === null || typeof lane === 'number') break;
      s.sent(lane, sent, F, now);
      const l = line[lane.id - 1];
      l.busyUntil = Math.max(now, l.busyUntil) + (F * 1000) / o.bps;
      l.due.push({ at: l.busyUntil + o.rtt, len: F });
      sent++;
    }
    most = Math.max(most, s.onTheWay(now));
    if (now % 1000 === 0) marks.push(sent);
  }
  return { s, sent, most, marks };
}

describe('SendLane', () => {
  it('always takes a frame when idle, and no more than its rate needs', () => {
    const l = new SendLane<string>(1, channel(), 0);
    expect(l.takes(F, 0, 40)).toBe(true);
    l.push('a', F, 0);
    expect(l.takes(F, 0, 40)).toBe(true); // one leaving, one waiting
    l.push('b', F, 0);
    expect(l.takes(F, 0, 40)).toBe(false);
    expect(l.confirm(F, 150)).toBe(F);
    expect(l.takes(F, 150, 40)).toBe(true);
    expect(new SendLane<string>(2, channel({ open: false }), 0).takes(F, 0, 40)).toBe(false);
  });

  it('confirms in order, never beyond what was sent, never backwards', () => {
    const l = new SendLane<string>(1, channel(), 0);
    for (const n of ['a', 'b', 'c']) l.push(n, 100, 0);
    expect(l.confirm(150, 10)).toBe(150);
    expect(l.frames.map((f) => f.what)).toEqual(['b', 'c']); // half of b is there: not yet
    expect(l.confirm(120, 20)).toBe(0);
    expect(l.confirm(9999, 30)).toBe(150);
    expect(l.outstanding).toBe(0);
    expect(l.frames).toEqual([]);
  });

  it('counts as stalled when nothing is confirmed for a while, and not when it had nothing to do', () => {
    const l = new SendLane<string>(1, channel(), 0);
    const wait = LANE_STALL_MS + 4 * 40;
    expect(l.stalled(60_000, 40)).toBe(false);
    l.push('a', F, 60_000);
    expect(l.stalled(60_000 + wait, 40)).toBe(false);
    expect(l.stalled(60_000 + wait + 1, 40)).toBe(true);
    expect(l.takes(F, 60_000 + wait + 1, 40)).toBe(false);
    l.confirm(F, 61_000);
    expect(l.stalled(61_000, 40)).toBe(false);
  });
});

describe('SendLanes', () => {
  it('adds the lanes up, and is at speed within three seconds', () => {
    const { marks } = run({ lanes: 16, bps: 400_000, rtt: 40, ms: 10_000 });
    const line = (16 * 400_000) / F; // frames a second
    expect(marks[4] - marks[3]).toBeGreaterThan(0.85 * line);
    expect(marks[9] - marks[5]).toBeGreaterThan(4 * 0.9 * line);
  });

  it('keeps under the ceiling', () => {
    const { marks } = run({ lanes: 16, bps: 2e6, rtt: 20, ms: 10_000, ceiling: 5e6 });
    const perSec = ((marks[9] - marks[4]) * F) / 5;
    expect(perSec).toBeLessThan(5.3e6);
    expect(perSec).toBeGreaterThan(4.5e6);
  });

  it('goes slower when its own queue shows in the ping, and does not pile up', () => {
    // A line of 4 MB/s behind lanes that could each do more: what is on its way beyond it is queue.
    const bps = 4e6;
    const { s, most } = run({ lanes: 16, bps: bps / 16, rtt: 40, ms: 12_000, ping: (_, way) => 40 + Math.max(0, (way * 1000) / bps - 40) });
    expect(s.queueMs(11_900)).toBeLessThan(200);
    expect(most).toBeLessThan(3e6);
  });

  it('a ping that stays longer is a longer way, not a queue: after three cuts it goes on at speed', () => {
    const { marks } = run({ lanes: 16, bps: 400_000, rtt: 40, ms: 20_000, ping: (now) => (now < 5000 ? 40 : 160) });
    const line = (16 * 400_000) / F;
    expect(marks[19] - marks[17]).toBeGreaterThan(2 * 0.8 * line);
  });

  /** 8 lanes at 5 MB/s; the line is dead for `deadMs` from second 6, and the pings of that time come back late. */
  function outage(deadMs: number, after = 1) {
    const s = new SendLanes<number>(0);
    const lanes = Array.from({ length: 8 }, (_, i) => ({ id: i + 1, busyUntil: 0, arrived: 0, due: [] as { at: number; len: number }[] }));
    for (const l of lanes) s.add(l.id, channel(), 0);
    s.ping(40, 0);
    const [dead, back] = [6000, 6000 + deadMs];
    const got: number[] = []; // bytes per second
    let bytes = 0;
    let most = 0;
    for (let now = 5; now <= back + 6000; now += 5) {
      const up = now < dead || now >= back;
      const bps = (5e6 / 8) * (now >= back ? after : 1);
      for (const l of lanes) {
        if (now === back) for (const d of l.due) d.at = (l.busyUntil = Math.max(now, l.busyUntil) + (F * 1000) / bps) + 40;
        while (up && l.due.length && l.due[0].at <= now) {
          l.arrived += F;
          bytes += l.due.shift()!.len;
        }
        if (up && now % 50 === 0) s.confirm(l.id, l.arrived, now);
      }
      if (now === back) for (let sent = dead; sent < back; sent += 1000) s.ping(back - sent + 40, now);
      else if (up && now % 1000 === 0) s.ping(40, now);
      s.adjust(now, 15e6, 125_000);
      for (;;) {
        const lane = s.pick(F, now);
        if (lane === null || typeof lane === 'number') break;
        s.takeAgain();
        s.sent(lane, now, F, now);
        const l = lanes[lane.id - 1];
        l.busyUntil = Math.max(now, l.busyUntil) + (F * 1000) / bps;
        l.due.push({ at: l.busyUntil + 40, len: F });
      }
      if (now > back + 3000) most = Math.max(most, s.paceBps);
      if (now % 1000 === 0) {
        got.push(bytes);
        bytes = 0;
      }
    }
    return { got, most, s };
  }

  it('after the line was dead for a few seconds it is soon back at its old speed', () => {
    for (const ms of [2000, 3000, 5000]) {
      const { got } = outage(ms);
      expect(got[5]).toBeGreaterThan(4e6); // the second before
      expect(Math.min(...got.slice(-4))).toBeGreaterThan(3.2e6); // the third second after it is back: still climbing
      expect(Math.min(...got.slice(-3))).toBeGreaterThan(4.5e6);
    }
  });

  it('and a line that is slower from then on is not pushed again and again', () => {
    const { got, s } = outage(3000, 0.3); // 1.5 MB/s now
    expect(Math.min(...got.slice(-3))).toBeGreaterThan(1.2e6);
    expect(s.onTheWay(15_000)).toBeLessThan(3e6);
  });

  it('sends again what a lost lane carried, before anything new, once', () => {
    const s = new SendLanes<string>(0);
    s.add(1, channel(), 0);
    s.add(2, channel(), 0);
    s.ping(40, 0);
    const lane = s.pick(F, 0);
    if (lane === null || typeof lane === 'number') throw new Error('no lane');
    s.sent(lane, 'a', F, 0);
    s.remove(lane.id);
    s.remove(lane.id);
    expect(s.size).toBe(1);
    expect(s.peekAgain()).toBe('a');
    expect(s.takeAgain()).toBe('a');
    expect(s.takeAgain()).toBeUndefined();
  });

  it('sends a stalled lane’s frames again only while another lane still delivers', () => {
    const s = new SendLanes<string>(0);
    for (const id of [1, 2]) s.add(id, channel(), 0);
    s.ping(40, 0);
    for (const what of ['a', 'b']) {
      s.adjust(100, 15e6, 0);
      const lane = s.pick(F, 100);
      if (lane === null || typeof lane === 'number') throw new Error('no lane');
      s.sent(lane, what, F, 100);
    }
    s.adjust(2000, 15e6, 0); // both stalled: the line itself is stuck, a copy would not help
    expect(s.peekAgain()).toBeUndefined();
    s.confirm(1, F, 2100);
    s.adjust(2200, 15e6, 0);
    expect(s.takeAgain()).toBe('b');
    s.adjust(2400, 15e6, 0);
    expect(s.peekAgain()).toBeUndefined(); // not a second time
  });
});
