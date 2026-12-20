import { describe, expect, it } from 'vitest';
import { FakeClock } from './fakeClock.ts';
import { FakeBrowser } from './fakeTabs.ts';
import { roomKey, roomTag } from './tabs.ts';

const CLIENT_RE = /^[0-9a-f]{16}$/;
const settle = () => new Promise((r) => setTimeout(r, 0));

describe('Tabs: client ids', () => {
  for (const withLocks of [true, false]) {
    const how = withLocks ? 'Web Locks' : 'BroadcastChannel probe';
    it(`a reload keeps the client id; a duplicated tab gets its own (${how})`, async () => {
      const clock = new FakeClock();
      const browser = new FakeBrowser(clock, withLocks);
      const tab = browser.openTab();
      const claimFirst = tab.tabs.claimClient();
      await clock.run(1000, 10);
      const first = await claimFirst;
      expect(first.id).toMatch(CLIENT_RE);
      expect(first.kept).toBe(false);
      tab.tabs.setSeat('movie-night', { client: 'bbbbbbbbbbbbbbbb', role: 'viewer', name: 'Bo' });

      // Duplicate while the first tab is live: the copied sessionStorage has the same id, which is taken.
      const copy = browser.duplicate(tab);
      const claimCopy = copy.tabs.claimClient();
      await clock.run(1000, 10);
      const dup = await claimCopy;
      expect(dup.kept).toBe(false);
      expect(dup.id).not.toBe(first.id);
      expect(copy.storage.getItem('popcornsync.client')).toBe(dup.id);
      expect(copy.tabs.seat('movie-night')).toBeNull(); // that seat was the other tab's person's
      expect(tab.storage.getItem('popcornsync.client')).toBe(first.id);

      // Reload of the first tab: the old page is gone; the id and the seat are kept.
      const again = browser.reload(tab);
      const claimAgain = again.tabs.claimClient();
      await clock.run(1000, 10);
      expect(await claimAgain).toEqual({ id: first.id, kept: true });
      expect(again.tabs.seat('movie-night')).toEqual({ client: 'bbbbbbbbbbbbbbbb', role: 'viewer', name: 'Bo' });
      expect(again.tabs.seat('another room')).toBeNull();
    });
  }

  it('a reload whose old page lets go a moment late still keeps the id', async () => {
    const clock = new FakeClock();
    const browser = new FakeBrowser(clock);
    const tab = browser.openTab();
    const { id } = await tab.tabs.claimClient();
    const again = browser.openTab(tab.storage); // the new page starts before the old one is gone
    const claim = again.tabs.claimClient();
    await clock.run(200, 10);
    tab.close();
    await clock.run(1000, 10);
    expect(await claim).toEqual({ id, kept: true });
  });

  it('stores a tag of the room name, never the name itself', () => {
    const tab = new FakeBrowser().openTab();
    tab.tabs.setSeat('our secret room', { client: 'bbbbbbbbbbbbbbbb', role: 'host', name: 'Ann' });
    const stored = [...tab.storage.map.values()].join(' ');
    expect(stored).not.toContain('secret');
    expect(stored).toContain(roomTag('our secret room'));
    expect(roomTag('a')).not.toBe(roomTag('b'));
  });
});

describe('Tabs: one tab per room', () => {
  it('a room is its name and passphrase together; the key gives away neither', async () => {
    const key = await roomKey('movie-night', 'correct horse battery');
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(await roomKey('movie-night', 'correct horse battery')).toBe(key);
    expect(await roomKey('movie-night', 'another passphrase')).not.toBe(key);
    expect(await roomKey('movie-nigh', 't\u0000correct horse battery')).not.toBe(key);
    const browser = new FakeBrowser();
    const tab = browser.openTab();
    const hold = await tab.tabs.holdRoom(key, () => {});
    tab.tabs.setSeat(key, { client: 'bbbbbbbbbbbbbbbb', role: 'viewer', name: 'Bo' });
    expect(browser.locks.heldNames()).toEqual([`popcornsync.room.${roomTag(key)}`]);
    const exposed = [...tab.storage.map.values(), ...browser.locks.heldNames()].join(' ');
    expect(exposed).not.toContain('horse');
    expect(exposed).not.toContain('movie');
    hold?.release();
  });

  it('a second tab is told the room is open elsewhere; it can wait for it, or take it over', async () => {
    const browser = new FakeBrowser();
    const a = browser.openTab();
    const b = browser.openTab();
    let aTakenOver = 0;
    const holdA = await a.tabs.holdRoom('r', () => aTakenOver++);
    expect(holdA).not.toBeNull();
    expect(await b.tabs.holdRoom('r', () => {})).toBeNull();
    expect(await b.tabs.holdRoom('another room', () => {})).not.toBeNull();

    let held = 0;
    b.tabs.waitRoom('r', () => {}, () => held++);
    await settle();
    expect(held).toBe(0);
    holdA!.release();
    await settle();
    expect(held).toBe(1);
    expect(aTakenOver).toBe(0);

    let bTakenOver = 0;
    expect(await b.tabs.holdRoom('r2', () => bTakenOver++)).not.toBeNull();
    await browser.openTab().tabs.takeRoom('r2', () => {});
    await settle();
    expect(bTakenOver).toBe(1);
  });

  it('a closed tab frees its rooms', async () => {
    const browser = new FakeBrowser();
    const a = browser.openTab();
    expect(await a.tabs.holdRoom('r', () => {})).not.toBeNull();
    a.close();
    expect(await browser.openTab().tabs.holdRoom('r', () => {})).not.toBeNull();
  });
});
