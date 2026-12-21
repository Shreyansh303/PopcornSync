// Room.limitRate: named ceilings (voice uses one) on top of setMaxRate's, kept across links.
import { describe, expect, it } from 'vitest';
import { FakeClock } from './fakeClock.ts';
import { FakeSignalingHub } from './fakeSignaling.ts';
import { joinRoom } from './room.ts';
import { DEFAULT_SCHEDULER } from './scheduler.ts';

const PASS = 'correct horse battery staple 42';

async function pair() {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, bandwidthBytesPerSec: 20e6, latencyMs: 10 });
  const opts = { signaling: hub.factory, clock, relayUrls: ['wss://relay.example'], tabs: null };
  const host = joinRoom('r', PASS, 'Ann', { role: 'host', ...opts });
  const viewer = joinRoom('r', PASS, 'Bo', { role: 'viewer', ...opts });
  expect(await clock.until(() => host.linked && viewer.linked, 10_000)).toBe(true);
  return { clock, hub, host, viewer };
}

describe('Room.limitRate', () => {
  it('uses the lowest of the base ceiling and the named limits, and removes a limit with null', async () => {
    const { host, viewer } = await pair();
    expect(host.baseMaxRate()).toBe(DEFAULT_SCHEDULER.maxRateBps);
    expect(host.effectiveMaxRate()).toBe(DEFAULT_SCHEDULER.maxRateBps);
    host.limitRate('voice', 2_000_000);
    expect(host.effectiveMaxRate()).toBe(2_000_000);
    host.setMaxRate(1_000_000); // a lower base wins
    expect(host.effectiveMaxRate()).toBe(1_000_000);
    host.setMaxRate(null); // no base ceiling at all: the limit still holds
    expect(host.effectiveMaxRate()).toBe(2_000_000);
    host.limitRate('voice', null);
    expect(host.effectiveMaxRate()).toBeNull();
    host.limitRate('nothing-there', null); // removing an unknown limit is a no-op
    expect(() => host.limitRate('voice', 0)).toThrow(RangeError);
    expect(() => host.limitRate('voice', Number.NaN)).toThrow(RangeError);
    void host.leave();
    void viewer.leave();
  });

  it('keeps the limit for the next link, and the link paces under it', async () => {
    const { clock, hub, host, viewer } = await pair();
    host.limitRate('voice', 600_000);
    hub.cutAll();
    expect(await clock.until(() => host.phase === 'reconnecting', 30_000)).toBe(true);
    expect(await clock.until(() => host.linked && viewer.linked, 60_000)).toBe(true);
    host.events.on('request', (r) => host.supply(r, new Uint8Array(4 * 1024 * 1024)));
    viewer.request([0]);
    await clock.run(3000, 20);
    const s = host.stats().link!;
    expect(s.pacingBps).not.toBeNull();
    expect(s.pacingBps!).toBeLessThanOrEqual(600_000);
    void host.leave();
    void viewer.leave();
  });
});
