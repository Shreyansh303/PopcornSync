// Chat under rough treatment: random sends, deletes, drops and reloads; slow storage; long histories.
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { joinRoom, type Room } from '../net/room.ts';
import { withChat } from './index.ts';
import { ChatSession } from './session.ts';
import { MemoryChatStore, type ChatMeta, type StoredMessage } from './store.ts';

const PASS = 'correct horse battery staple 42';
const ID = { host: 'aaaaaaaaaaaaaaaa', viewer: 'bbbbbbbbbbbbbbbb' } as const;
type Role = keyof typeof ID;

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Writes that never land once `dead`, as when the tab is gone before IndexedDB commits. */
class DyingStore extends MemoryChatStore {
  dead = false;
  override put(m: StoredMessage[]) { return this.dead ? new Promise<void>(() => {}) : super.put(m); }
  override remove(ids: string[]) { return this.dead ? new Promise<void>(() => {}) : super.remove(ids); }
  override setMeta(m: ChatMeta) { return this.dead ? new Promise<void>(() => {}) : super.setMeta(m); }
}

function world() {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, latencyMs: 40 });
  const side = async (role: Role, store: MemoryChatStore) => {
    const room: Room = joinRoom('movie-night', PASS, role, { role, signaling: hub.factory, clock, relayUrls: ['wss://relay.example'], extensions: withChat(new Map()), tabs: null, clientId: ID[role] });
    const chat = new ChatSession({ room, store, clock, now: () => 1_700_000_000_000 + clock.now() });
    const popups: string[] = [];
    chat.events.on('popup', (m) => popups.push(m.id));
    await chat.ready;
    return { room, chat, store, popups };
  };
  return { clock, hub, side };
}
const texts = (c: ChatSession) => c.messages().map((m) => m.text);

describe('chat under rough treatment', () => {
  it('random sends, deletes, drops and reloads: both end the same, nothing lost, doubled or brought back', async () => {
    for (let seed = 1; seed <= 25; seed++) {
      const r = rng(seed);
      const { clock, hub, side } = world();
      const s = { host: await side('host', new MemoryChatStore()), viewer: await side('viewer', new MemoryChatStore()) };
      let n = 0;
      const live = new Set<string>(); // must be there at the end
      const dead = new Set<string>(); // must never be there again
      for (let step = 0; step < 40; step++) {
        const who: Role = r() < 0.5 ? 'host' : 'viewer';
        const x = r();
        if (x < 0.6) {
          const t = `m${++n}`;
          s[who].chat.send(t);
          live.add(t);
        } else if (x < 0.7) {
          for (const t of texts(s[who].chat)) { live.delete(t); dead.add(t); }
          s[who].chat.deleteAll();
        } else if (x < 0.85) {
          hub.cutAll();
        } else if (x < 0.92) {
          const { store, chat, room } = s[who];
          await chat.flush();
          chat.dispose();
          void room.leave();
          s[who] = await side(who, store);
        }
        await clock.run(Math.floor(r() * (r() < 0.2 ? 20_000 : 150)));
      }
      expect(await clock.until(() => s.host.room.linked && s.viewer.room.linked, 120_000)).toBe(true);
      await clock.run(25_000);
      const h = texts(s.host.chat);
      expect(h, `seed ${seed}`).toEqual(texts(s.viewer.chat));
      expect(new Set(h).size, `doubled, seed ${seed}`).toBe(h.length);
      expect(h.filter((t) => dead.has(t)), `came back, seed ${seed}`).toEqual([]);
      expect([...live].filter((t) => !h.includes(t)), `lost, seed ${seed}`).toEqual([]);
      expect(s.host.chat.stats().pending + s.viewer.chat.stats().pending, `pending, seed ${seed}`).toBe(0);
      for (const side_ of [s.host, s.viewer]) expect(new Set(side_.popups).size, `popped twice, seed ${seed}`).toBe(side_.popups.length);
    }
  });

  it('a tab closed before its last message was written: the next message is not lost', async () => {
    const { clock, hub, side } = world();
    const store = new DyingStore();
    const host = await side('host', store);
    const viewer = await side('viewer', new MemoryChatStore());
    await clock.until(() => host.room.linked && viewer.room.linked, 60_000);
    await clock.run(500);
    store.dead = true;
    host.chat.send('sent, then the tab closed');
    await clock.run(300);
    host.chat.dispose();
    void host.room.leave();
    hub.cutAll();
    store.dead = false;
    const again = await side('host', store);
    again.chat.send('written before the link came back');
    await clock.until(() => again.room.linked && viewer.room.linked, 60_000);
    await clock.run(5000);
    expect(texts(viewer.chat)).toContain('written before the link came back');
    expect(texts(again.chat)).toEqual(texts(viewer.chat));
  });

  it('a deleted message sent again on a live link stays deleted', async () => {
    const { clock, side } = world();
    const host = await side('host', new MemoryChatStore());
    const viewer = await side('viewer', new MemoryChatStore());
    await clock.until(() => host.room.linked && viewer.room.linked, 60_000);
    await clock.run(500);
    const m = viewer.chat.send('gone')!;
    await clock.run(500);
    host.chat.deleteAll();
    const { delivered: _, ...raw } = m;
    viewer.room.send({ t: 'chat', k: 'msg', msgs: [{ ...raw, fresh: true }] });
    await clock.run(500);
    expect(texts(host.chat)).toEqual([]);
    // Nor does one left in storage by a crash between the mark and the removal.
    await host.chat.flush();
    host.store.messages.set(m.id, { ...m, delivered: true });
    host.chat.dispose();
    void host.room.leave();
    expect(texts((await side('host', host.store)).chat)).toEqual([]);
  });

  it('after a full disk and a reload, new messages do not reuse numbers the other side has seen', async () => {
    const { clock, side } = world();
    const host = await side('host', new MemoryChatStore());
    const viewer = await side('viewer', new MemoryChatStore());
    await clock.until(() => host.room.linked && viewer.room.linked, 60_000);
    await clock.run(500);
    host.store.full = true;
    host.chat.send('one');
    host.chat.send('two');
    await clock.run(1000);
    host.store.full = false;
    host.chat.dispose();
    void host.room.leave();
    await clock.until(() => !viewer.room.linked, 60_000);
    const again = await side('host', host.store);
    await clock.until(() => again.room.linked && viewer.room.linked, 60_000);
    await clock.run(1000);
    again.chat.send('three');
    await clock.run(3000);
    expect(texts(viewer.chat)).toEqual(['one', 'two', 'three']);
    expect(texts(again.chat)).toEqual(['one', 'two', 'three']);
    expect(new Set(again.chat.messages().map((x) => x.seq)).size).toBe(3);
  });

  it('storage that hangs holds a message back for a second, no longer', async () => {
    const { clock, side } = world();
    const store = new DyingStore();
    const host = await side('host', store);
    const viewer = await side('viewer', new MemoryChatStore());
    await clock.until(() => host.room.linked && viewer.room.linked, 60_000);
    await clock.run(500);
    store.dead = true;
    host.chat.send('slow disk');
    await clock.run(1500);
    expect(texts(viewer.chat)).toEqual(['slow disk']);
  });

  it('a send refused while linked is tried again', async () => {
    const { clock, side } = world();
    const host = await side('host', new MemoryChatStore());
    const viewer = await side('viewer', new MemoryChatStore());
    await clock.until(() => host.room.linked && viewer.room.linked, 60_000);
    await clock.run(500);
    const real = host.room.send.bind(host.room);
    host.room.send = () => false;
    host.chat.send('refused once');
    host.room.send = real;
    await clock.run(15_000);
    expect(texts(viewer.chat)).toEqual(['refused once']);
    host.room.send = () => false;
    host.chat.deleteAll();
    host.room.send = real;
    await clock.run(15_000);
    expect(texts(viewer.chat)).toEqual([]);
  });

  it('a long history goes over in pages while other messages still get through quickly', async () => {
    const { clock, side } = world();
    const store = new MemoryChatStore();
    const from = 'c'.repeat(16);
    for (let i = 1; i <= 5000; i++) {
      const id = i.toString(16).padStart(32, '0');
      store.messages.set(id, { id, from, seq: i, ts: 1_600_000_000_000 + i, text: `old ${i} ${'क'.repeat(100)}`, at: null, delivered: true });
    }
    const host = await side('host', store);
    const viewer = await side('viewer', new MemoryChatStore());
    await clock.until(() => host.room.linked && viewer.room.linked, 60_000);
    await clock.run(1000);
    viewer.chat.send('hello');
    host.chat.send('new from the one with the history');
    const start = clock.now();
    await clock.until(() => texts(host.chat).includes('hello'), 60_000);
    const back = clock.now() - start;
    await clock.until(() => texts(viewer.chat).includes('new from the one with the history'), 300_000);
    const forth = clock.now() - start;
    await clock.until(() => viewer.chat.messages().length === 5002, 300_000);
    console.log(`[metrics] 5000 old messages: whole history ${clock.now() - start} ms; a new message meanwhile ${back} ms one way, ${forth} ms from the side sending history`);
    expect(viewer.chat.messages()).toHaveLength(5002);
    expect(back).toBeLessThan(2000);
    expect(forth).toBeLessThan(2000);
  });
});
