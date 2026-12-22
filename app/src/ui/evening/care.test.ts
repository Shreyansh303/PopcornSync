// Battery, the hidden tab and the screen kept awake, on a fake clock.
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../../net/fakeClock.ts';
import { AWAY_MS, HiddenWatch, type AwayInput } from './away.ts';
import { BatteryWatch, type BatteryLike } from './battery.ts';
import { PAUSE_RELEASE_MS, WakeKeeper, type Sentinel } from './wake.ts';

const settle = async () => {
  for (let i = 0; i < 5; i++) await Promise.resolve();
};

function battery(level = 1, charging = false) {
  const listeners = new Set<() => void>();
  const b = { level, charging, addEventListener: (_: string, fn: () => void) => listeners.add(fn), removeEventListener: (_: string, fn: () => void) => listeners.delete(fn) };
  return {
    b: b as unknown as BatteryLike,
    listeners,
    set(to: number, plugged = false) {
      b.level = to;
      b.charging = plugged;
      for (const fn of listeners) fn();
    },
  };
}

describe('the host’s battery', () => {
  it('warns at 15 % unplugged, once, and once more at 5 %', async () => {
    const t = battery(0.4);
    const w = new BatteryWatch(Promise.resolve(t.b), () => {});
    await settle();
    const seen: (number | null)[] = [];
    const at = (level: number, plugged = false) => {
      t.set(level, plugged);
      seen.push(w.warning);
    };
    at(0.16);
    at(0.15);
    at(0.12);
    w.dismiss();
    at(0.11);
    at(0.06);
    at(0.05);
    w.dismiss();
    at(0.03);
    expect(seen).toEqual([null, 15, 12, null, null, 5, null]);
  });

  it('says nothing while plugged in, and keeps to "once" when pulled out again', async () => {
    const t = battery(0.1, true);
    const w = new BatteryWatch(Promise.resolve(t.b), () => {});
    await settle();
    expect(w.warning).toBeNull();
    t.set(0.1);
    expect(w.warning).toBe(10);
    t.set(0.1, true);
    expect(w.warning).toBeNull();
    t.set(0.09);
    expect(w.warning).toBeNull();
    t.set(0.04);
    expect(w.warning).toBe(4);
  });

  it('that is already at 3 % warns once, not twice', async () => {
    const t = battery(0.03);
    let changes = 0;
    const w = new BatteryWatch(Promise.resolve(t.b), () => changes++);
    await settle();
    expect([w.warning, changes]).toEqual([3, 1]);
    w.dismiss();
    t.set(0.02);
    expect(w.warning).toBeNull();
  });

  it('without the API, or refused: nothing; disposed: nothing left listening', async () => {
    for (const none of [Promise.resolve(null), Promise.reject(new Error('no'))]) {
      const w = new BatteryWatch(none, () => {});
      await settle();
      expect(w.warning).toBeNull();
      w.dispose();
    }
    const t = battery(0.5);
    const w = new BatteryWatch(Promise.resolve(t.b), () => {});
    await settle();
    w.dispose();
    expect(t.listeners.size).toBe(0);
  });
});

function away(seenBefore = false) {
  const state = { now: 1000, title: null as string | null, seen: seenBefore, changes: 0 };
  const w = new HiddenWatch(
    { now: () => state.now, title: (t) => (state.title = t), changed: () => state.changes++, seen: () => state.seen, markSeen: () => (state.seen = true) },
    () => 'Bo is watching. Keep this tab open',
  );
  const set = (more: Partial<AwayInput> = {}) => w.update({ hosting: true, theyWatch: true, hidden: false, ...more });
  return { w, state, set };
}

describe('the host’s hidden tab', () => {
  it('has the title only while hidden and the other is watching', () => {
    const t = away(true);
    t.set({ hidden: true });
    expect(t.state.title).toBe('Bo is watching. Keep this tab open');
    t.set({ hidden: true, theyWatch: false }); // they left meanwhile: no claim
    expect(t.state.title).toBeNull();
    t.set({ hidden: true });
    t.set();
    expect(t.state.title).toBeNull();
    t.set({ hidden: true, hosting: false });
    expect(t.state.title).toBeNull();
  });

  it('says why on return after more than a minute, not sooner', () => {
    const t = away(true);
    t.set();
    t.set({ hidden: true });
    t.state.now += AWAY_MS;
    t.set({ hidden: true }); // the page's own ticks don't start the count again
    t.set();
    expect(t.w.note).toBeNull();
    t.set({ hidden: true });
    t.state.now += AWAY_MS + 1;
    t.set();
    expect(t.w.note).toBe('back');
    t.w.dismiss();
    t.set();
    expect(t.w.note).toBeNull();
  });

  it('the first movie brings the one-time note, never again, and never to a viewer', () => {
    const t = away();
    t.set({ hosting: false });
    expect([t.w.note, t.state.seen]).toEqual([null, false]);
    t.set();
    expect([t.w.note, t.state.seen]).toEqual(['start', true]);
    t.w.dismiss();
    t.set({ hosting: false });
    t.set();
    expect(t.w.note).toBeNull();
  });
});

function locks(refuse = false) {
  const made: { released: boolean; drop(): void }[] = [];
  let asked = 0;
  const request = (): Promise<Sentinel> => {
    asked++;
    if (refuse) return Promise.reject(new DOMException('no', 'NotAllowedError'));
    let onRelease = () => {};
    const lock = { released: false, drop: () => ((lock.released = true), onRelease()) };
    made.push(lock);
    return Promise.resolve({ release: async () => lock.drop(), addEventListener: (_: string, fn: () => void) => (onRelease = fn) });
  };
  return { request, made, asked: () => asked, held: () => made.filter((l) => !l.released).length };
}

describe('the screen kept awake', () => {
  const on = { on: true, moving: true, visible: true };

  it('is taken for the movie and let go in the lobby and at the end', async () => {
    const t = locks();
    const w = new WakeKeeper(t.request, new FakeClock());
    w.update({ ...on, on: false });
    expect(t.asked()).toBe(0);
    for (let i = 0; i < 3; i++) w.update(on);
    await settle();
    expect([t.asked(), t.held(), w.held]).toEqual([1, 1, true]);
    w.update({ ...on, on: false });
    await settle();
    expect([t.held(), w.held]).toEqual([0, false]);
  });

  it('stays through a short pause and is let go after a long one, then taken again', async () => {
    const t = locks();
    const clock = new FakeClock();
    const w = new WakeKeeper(t.request, clock);
    w.update(on);
    await settle();
    const still = { ...on, moving: false };
    w.update(still);
    await clock.run(PAUSE_RELEASE_MS - 1000);
    w.update(still);
    expect(t.held()).toBe(1);
    await clock.run(1000);
    w.update(still);
    await settle();
    expect(t.held()).toBe(0);
    w.update(on);
    await settle();
    expect(t.held()).toBe(1);
  });

  it('is taken again after the tab was hidden', async () => {
    const t = locks();
    const w = new WakeKeeper(t.request, new FakeClock());
    w.update(on);
    await settle();
    t.made[0]!.drop(); // the browser lets it go
    w.update({ ...on, visible: false });
    w.update(on);
    await settle();
    expect([t.asked(), t.held()]).toEqual([2, 1]);
  });

  it('that arrives after it stopped being wanted is let go at once', async () => {
    const t = locks();
    const w = new WakeKeeper(t.request, new FakeClock());
    w.update(on);
    w.dispose();
    await settle();
    expect(t.held()).toBe(0);
  });

  it('refused, or not there: nothing fails and it is not asked over and over', async () => {
    const t = locks(true);
    const w = new WakeKeeper(t.request, new FakeClock());
    for (let i = 0; i < 5; i++) {
      w.update(on);
      await settle();
    }
    expect([t.asked(), w.held]).toEqual([1, false]);
    const none = new WakeKeeper(null, new FakeClock());
    none.update(on);
    none.dispose();
    const throws = new WakeKeeper(() => {
      throw new Error('no');
    }, new FakeClock());
    expect(() => throws.update(on)).not.toThrow();
  });
});
