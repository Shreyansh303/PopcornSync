import { describe, expect, it } from 'vitest';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { FakeBrowser } from '../net/fakeTabs.ts';
import { watchCrossing } from './crossing.ts';
import { deriveCrossing, generateKey } from './key.ts';

function world() {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock });
  const wait = (browser: FakeBrowser | null, here: string, others: string[]) => {
    const moves: string[] = [];
    const stop = watchCrossing({ here, others, onMove: (k) => moves.push(k), signaling: hub.factory, relayUrls: ['wss://relay.example'], locks: browser ? browser.locks.manager({}) : null, clock });
    return { moves, stop };
  };
  // Working out the names takes real time; the rest runs on the fake clock.
  const run = async (ms: number) => {
    for (let t = 0; t < ms; t += 1000) {
      await clock.run(1000);
      await new Promise((r) => setTimeout(r, 3));
    }
  };
  return { clock, hub, wait, run };
}
const [first, second, third, fourth] = Array.from({ length: 4 }, generateKey).sort() as [string, string, string, string];

describe('two who wait in each other’s rooms', () => {
  it.each([[first, second], [second, first]])('exactly one of them moves, to the room of the other', async (a, b) => {
    const w = world();
    const [ann, bo] = [w.wait(new FakeBrowser(), a, [b]), w.wait(new FakeBrowser(), b, [third, a])];
    await w.run(12_000);
    expect(ann.moves).toEqual(a === first ? [] : [first]);
    expect(bo.moves).toEqual(b === first ? [] : [first]);
    await Promise.all([ann.stop(), bo.stop()]);
    expect(w.hub.memberCount).toBe(0);
  });

  it('not before a while alone, and not once stopped', async () => {
    const w = world();
    const [ann, bo] = [w.wait(null, first, [second]), w.wait(null, second, [first])];
    await w.run(4000);
    expect(w.hub.memberCount).toBe(0);
    await bo.stop();
    await w.run(20_000);
    expect(w.hub.memberCount).toBe(1);
    expect([...ann.moves, ...bo.moves]).toEqual([]);
    await ann.stop();
    expect(w.hub.memberCount).toBe(0);
  });

  it('two tabs of one browser do not take each other for the friend, who is still found', async () => {
    const w = world();
    const browser = new FakeBrowser();
    const [one, two] = [w.wait(browser, first, [second]), w.wait(browser, second, [first])];
    await w.run(20_000);
    expect([...one.moves, ...two.moves]).toEqual([]);
    const friend = w.wait(new FakeBrowser(), second, [first]);
    await w.run(12_000);
    expect(friend.moves).toEqual([first]);
    await Promise.all([one.stop(), two.stop(), friend.stop()]);
  });

  it('who knows only one of the two rooms is nobody’s crossing', async () => {
    const w = world();
    const [ann, bo] = [w.wait(null, first, [second]), w.wait(null, second, [fourth])];
    await w.run(15_000);
    expect([...ann.moves, ...bo.moves]).toEqual([]);
    await Promise.all([ann.stop(), bo.stop()]);
  });

  it('the meeting point says nothing about the rooms, and is the same from both', async () => {
    const [x, y] = [await deriveCrossing(first, second), await deriveCrossing(second, first)];
    expect(x).toEqual(y);
    expect(x.roomName + x.passphrase).not.toContain(first);
    expect((await deriveCrossing(first, third)).roomName).not.toBe(x.roomName);
  });
});
