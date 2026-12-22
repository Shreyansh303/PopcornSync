// The same room open in two tabs of one browser: one history, one tab at a time.
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { FakeBrowser } from '../net/fakeTabs.ts';
import { joinRoom } from '../net/room.ts';
import { withChat } from './index.ts';
import { ChatSession } from './session.ts';
import { type ChatStore, MemoryChatStore, openLocked } from './store.ts';

function world() {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, latencyMs: 40 });
  /** One person's browser: its tabs share the history. */
  const person = (role: 'host' | 'viewer') => {
    const browser = new FakeBrowser(clock);
    const saved = new MemoryChatStore();
    const open = () => {
      const tab = browser.openTab();
      const room = joinRoom('movie-night', 'pass phrase pass', role, { role, signaling: hub.factory, clock, relayUrls: ['wss://r.example'], extensions: withChat(new Map()), tabs: tab.tabs });
      // Each tab its own handle on the shared data, as with IndexedDB.
      const handle = async (): Promise<ChatStore> => ({
        load: () => saved.load(),
        put: (m) => saved.put(m),
        remove: (ids) => saved.remove(ids),
        setMeta: (m) => saved.setMeta(m),
        close() {},
      });
      const chat = new ChatSession({ room, store: openLocked(browser.locks.manager(tab), 'chat', handle), clock, now: () => 1_700_000_000_000 + clock.now() });
      const close = async () => {
        chat.dispose();
        void room.leave();
        await clock.run(200);
        tab.close();
        browser.locks.closeOwner(tab);
        await clock.run(2000);
      };
      return { room, chat, close };
    };
    return { open, saved };
  };
  return { clock, me: person('host'), friend: person('viewer') };
}
const texts = (c: ChatSession) => c.messages().map((m) => m.text);
type Tab = { room: { linked: boolean } };

async function paired() {
  const w = world();
  const a = w.me.open();
  const v = w.friend.open();
  const linked = async (x: Tab, y: Tab) => {
    expect(await w.clock.until(() => x.room.linked && y.room.linked, 120_000)).toBe(true);
    await w.clock.run(5000);
  };
  await linked(a, v);
  a.chat.send('first');
  await w.clock.run(1000);
  await v.close();
  const b = w.me.open(); // the second tab, waiting
  await w.clock.run(1000);
  expect(b.room.phase).toBe('elsewhere');
  expect(b.chat.send('not from here')).toBeNull();
  return { ...w, a, b, linked };
}

describe('chat with the room open in two tabs', () => {
  it('delete in the first tab, then close it: the waiting tab does not bring it back', async () => {
    const { a, b, friend, linked } = await paired();
    a.chat.deleteAll();
    await a.close();
    const v = friend.open();
    await linked(b, v);
    expect(texts(b.chat)).toEqual([]);
    expect(texts(v.chat)).toEqual([]);
  });

  it('written offline in the first tab: still delivered after the second takes the room over', async () => {
    const { clock, me, a, b, friend, linked } = await paired();
    a.chat.send('written in the first tab');
    await b.room.useThisTab();
    await clock.run(1000);
    expect(a.chat.send('the first tab is out')).toBeNull();
    b.chat.send('written in the second');
    const v = friend.open();
    await linked(b, v);
    const all = ['first', 'written in the first tab', 'written in the second'];
    expect(texts(v.chat)).toEqual(all);
    await b.close();
    const c = me.open();
    await linked(c, v);
    expect(texts(c.chat)).toEqual(all);
    expect(texts(v.chat)).toEqual(all);
  });

  it('a history that cannot be read is not written over', async () => {
    const { clock, me, a, b } = await paired();
    await b.close();
    await a.close();
    const before = structuredClone(me.saved.meta);
    me.saved.load = () => Promise.reject(new Error('read failed'));
    const c = me.open();
    await clock.run(1000);
    expect(c.chat.storageFailed).toBe(true);
    c.chat.send('in memory');
    await c.chat.flush();
    expect(me.saved.meta).toEqual(before);
    expect(me.saved.messages.size).toBe(1);
  });
});
