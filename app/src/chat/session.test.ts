// Chat on two whole rooms over the fake signaling hub and fake channels, with in-memory history.
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { joinRoom, type Room } from '../net/room.ts';
import { withChat } from './index.ts';
import type { ChatMessage } from './messages.ts';
import { ChatSession, KEEP, KEEP_SLACK, TYPING_EXPIRE_MS } from './session.ts';
import { chatDbName, MemoryChatStore, type ChatStore } from './store.ts';

const PASS = 'correct horse battery staple 42';

async function setup() {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, latencyMs: 50 });
  const ro = { signaling: hub.factory, clock, relayUrls: ['wss://relay.example'], extensions: withChat(new Map()), tabs: null };
  const side = async (role: 'host' | 'viewer', store: ChatStore | Promise<ChatStore> = new MemoryChatStore(), clientId?: string) => {
    const room: Room = joinRoom('movie-night', PASS, role === 'host' ? 'Ann' : 'Bo', { role, ...ro, clientId });
    const chat = new ChatSession({ room, store, clock, now: () => 1_700_000_000_000 + clock.now() });
    const popups: string[] = [];
    const cleared: boolean[] = [];
    chat.events.on('popup', (m) => popups.push(m.text));
    chat.events.on('cleared', (c) => cleared.push(c.byPeer));
    await chat.ready;
    return { room, chat, popups, cleared, store: store as MemoryChatStore };
  };
  const host = await side('host', new MemoryChatStore(), 'aaaaaaaaaaaaaaaa');
  const viewer = await side('viewer', new MemoryChatStore(), 'bbbbbbbbbbbbbbbb');
  const linked = async (a = host, b = viewer) => {
    expect(await clock.until(() => a.room.linked && b.room.linked, 60_000)).toBe(true);
    await clock.run(500);
  };
  const cut = async () => {
    hub.cutAll();
    expect(await clock.until(() => !host.room.linked && !viewer.room.linked, 30_000)).toBe(true);
  };
  await linked();
  return { clock, hub, side, host, viewer, linked, cut };
}

const texts = (c: ChatSession) => c.messages().map((m) => m.text);

describe('ChatSession', () => {
  it('claims at the limits do not make this side\'s later messages impossible', async () => {
    const claims = [
      (me: string) => ({ have: {}, cleared: { at: 4e12, upto: {} }, me }),
      (me: string) => ({ have: { [me]: [[1, 0x7fffffff]] }, cleared: { at: 0, upto: {} } }),
      (me: string) => ({ have: {}, cleared: { at: 0, upto: { [me]: 0x7fffffff } } }),
    ];
    for (const claim of claims) {
      const { clock, side, host, viewer, linked } = await setup();
      host.chat.send('before');
      const { have, cleared } = claim(host.chat.selfId);
      viewer.room.send({ t: 'chat', k: 'sync', self: viewer.chat.selfId, have, cleared, need: false });
      viewer.room.send({ t: 'chat', k: 'msg', msgs: [{ id: 'c'.repeat(32), from: host.chat.selfId, seq: 0x7fffffff, ts: 5, text: 'far ahead', at: null }] });
      await clock.run(3000);
      await host.chat.flush();
      void host.room.leave();
      const back = await side('host', host.store, 'aaaaaaaaaaaaaaaa');
      await linked(back, viewer);
      back.chat.send('after');
      await clock.run(3000);
      expect(texts(viewer.chat)).toContain('after');
      expect(texts(back.chat)).toContain('after');
    }
  });

  it('delivers both ways, in the same order, with acknowledgements', async () => {
    const { clock, host, viewer } = await setup();
    host.chat.send('  one  ');
    viewer.chat.send('two');
    host.chat.send('three');
    host.chat.send('<b>four</b>');
    await clock.run(2000);
    expect(texts(host.chat)).toEqual(texts(viewer.chat));
    expect([...texts(host.chat)].sort()).toEqual(['<b>four</b>', 'one', 'three', 'two']);
    expect(host.chat.stats()).toMatchObject({ sent: 3, acked: 3, pending: 0, resent: 0, duplicates: 0 });
    expect(viewer.popups.sort()).toEqual(['<b>four</b>', 'one', 'three', 'two']);
    expect(viewer.store.messages.size).toBe(4);
  });

  it('emojis go as themselves, however they were written', async () => {
    const { clock, host, viewer } = await setup();
    host.chat.send('no way :sob:');
    await clock.run(2000);
    expect(texts(viewer.chat)).toEqual(['no way 😭']);
  });

  it('a drop mid-send: resent after the reconnect, nothing lost or doubled', async () => {
    const { clock, host, viewer, linked, cut } = await setup();
    host.chat.send('in flight');
    await clock.run(70); // there, the acknowledgement not back yet
    await cut();
    host.chat.send('while down');
    viewer.chat.send('from the other side');
    expect(host.chat.stats().pending).toBe(2);
    await linked();
    await clock.run(2000);
    expect(texts(viewer.chat)).toEqual(texts(host.chat));
    expect(texts(host.chat)).toHaveLength(3);
    expect(host.chat.stats().pending).toBe(0);
    expect(viewer.popups.filter((t) => t === 'in flight')).toHaveLength(1);
    expect(viewer.popups).toContain('while down');
  });

  it('pending messages survive a reload', async () => {
    const { clock, side, host, viewer, linked, cut } = await setup();
    await cut();
    host.chat.send('before reload');
    await host.chat.flush();
    host.chat.dispose();
    void host.room.leave();
    const again = await side('host', host.store, 'aaaaaaaaaaaaaaaa');
    expect(texts(again.chat)).toEqual(['before reload']);
    expect(again.chat.stats().pending).toBe(1);
    await linked(again, viewer);
    await clock.run(3000);
    expect(texts(viewer.chat)).toEqual(['before reload']);
    expect(again.chat.stats().pending).toBe(0);
  });

  it('matches the histories after a split, in pages, without popping up old ones', async () => {
    const { clock, side, host, viewer, linked } = await setup();
    for (let i = 0; i < 40; i++) host.chat.send(`${i} ${'x'.repeat(490)}`);
    await clock.run(3000);
    // The viewer's history is gone (another browser profile); both sides have written since.
    viewer.chat.dispose();
    void viewer.room.leave();
    const fresh = await side('viewer', new MemoryChatStore(), 'bbbbbbbbbbbbbbbb');
    fresh.chat.send('new one');
    await linked(host, fresh);
    await clock.run(5000);
    expect(fresh.chat.messages()).toHaveLength(41);
    expect(texts(fresh.chat)).toEqual(texts(host.chat));
    expect(fresh.popups).toEqual(['new one']);
    expect(fresh.chat.stats().rejected).toBe(0);
  });

  it('delete while the other side is offline: applies on reconnect and nothing comes back', async () => {
    const { clock, side, host, viewer, linked, cut } = await setup();
    host.chat.send('old 1');
    viewer.chat.send('old 2');
    await clock.run(1000);
    await cut();
    viewer.chat.send('unseen by the deleter');
    host.chat.send('deleted with the rest');
    host.chat.deleteAll();
    expect(texts(host.chat)).toEqual([]);
    await linked();
    await clock.run(2000);
    expect(texts(host.chat)).toEqual(['unseen by the deleter']);
    expect(texts(viewer.chat)).toEqual(['unseen by the deleter']);
    expect(viewer.cleared).toEqual([true]);
    expect(host.cleared).toEqual([false]);
    expect(viewer.store.messages.size).toBe(1);
    // and after both reload
    host.chat.dispose();
    viewer.chat.dispose();
    void host.room.leave();
    void viewer.room.leave();
    const h = await side('host', host.store, 'aaaaaaaaaaaaaaaa');
    const v = await side('viewer', viewer.store, 'bbbbbbbbbbbbbbbb');
    await linked(h, v);
    await clock.run(2000);
    expect(texts(h.chat)).toEqual(['unseen by the deleter']);
    expect(texts(v.chat)).toEqual(['unseen by the deleter']);
  });

  it('rejects malformed and oversized messages, and keeps the good ones in a page', async () => {
    const { clock, host, viewer } = await setup();
    const good: ChatMessage = { id: '1'.repeat(32), from: 'c'.repeat(16), seq: 1, ts: 1_700_000_000_000, text: 'ok', at: null };
    const bad = [
      { ...good, id: 'short' },
      { ...good, id: '2'.repeat(32), text: '' },
      { ...good, id: '3'.repeat(32), text: ' padded ' },
      { ...good, id: '4'.repeat(32), text: 'x'.repeat(501) },
      { ...good, id: '5'.repeat(32), seq: 0 },
      { ...good, id: '6'.repeat(32), at: -1 },
    ];
    host.room.send({ t: 'chat', k: 'msg', msgs: [good, ...bad] });
    host.room.send({ t: 'chat', k: 'msg', msgs: 'no' });
    host.room.send({ t: 'chat', k: 'msg', msgs: [{ ...good, text: 'x'.repeat(20_000) }] });
    await clock.run(500);
    expect(texts(viewer.chat)).toEqual(['ok']);
    expect(viewer.chat.stats().rejected).toBe(6);
  });

  it('nobody else can write as this side, and what it did write comes back after a loss', async () => {
    const { clock, side, host, viewer, linked } = await setup();
    host.chat.send('really mine');
    host.chat.send('lost here later');
    await clock.run(1000);
    const [real, lost] = [viewer.chat.messages()[0]!, viewer.chat.messages()[1]!];
    expect(real.seal).toMatch(/^[0-9a-f]{32}$/);
    const as = (n: number, more: Partial<ChatMessage>) => ({ id: String(n).repeat(32), from: host.chat.selfId, seq: 100 + n, ts: real.ts + n, text: `forged ${n}`, at: null, fresh: true, ...more });
    viewer.room.send({ t: 'chat', k: 'msg', msgs: [
      as(1, {}), // no seal
      as(2, { seal: 'f'.repeat(32) }), // any seal
      as(3, { seal: real.seal! }), // that of another message
      { ...real, id: '4'.repeat(32), text: 'forged 4' }, // a real message with other words
    ] });
    await clock.run(500);
    expect(texts(host.chat)).toEqual(['really mine', 'lost here later']);
    expect(host.chat.stats().rejected).toBe(4);
    host.chat.send('goes on counting');
    expect(host.chat.messages().at(-1)!.seq).toBe(3);
    await clock.run(500);
    // One message gone from the storage: the other side has it, with the seal.
    await host.chat.flush();
    expect(host.store.messages.delete(lost.id)).toBe(true);
    host.chat.dispose();
    void host.room.leave();
    const again = await side('host', host.store, 'aaaaaaaaaaaaaaaa');
    expect(texts(again.chat)).toEqual(['really mine', 'goes on counting']);
    await linked(again, viewer);
    await clock.run(3000);
    expect(texts(again.chat)).toEqual(['really mine', 'lost here later', 'goes on counting']);
    // The secret stays where it is.
    expect(JSON.stringify([...viewer.store.messages.values(), viewer.store.meta])).not.toContain(host.store.meta!.secret);
  });

  it('a flood stops at a limit, takes nothing of this side’s, and an honest message still comes after it', async () => {
    const { clock, host, viewer } = await setup();
    for (let i = 0; i < 20; i++) host.chat.send(`mine ${i}`);
    await clock.run(2000);
    let n = 0;
    const page = () => Array.from({ length: 16 }, () => ({ id: (++n).toString(16).padStart(32, '0'), from: viewer.chat.selfId, seq: n + 1000, ts: 1_700_000_000_000 + n, text: `spam ${n}`, at: null, fresh: true }));
    const spam = () => texts(host.chat).filter((x) => x.startsWith('spam')).length;
    for (let i = 0; i < 1500; i++) {
      viewer.room.send({ t: 'chat', k: 'msg', msgs: page() });
      if (i % 50 === 49) await clock.run(20);
    }
    await clock.run(500);
    const atOnce = host.popups.length;
    expect(atOnce).toBeGreaterThan(10_000); // a whole history may come at once
    expect(atOnce).toBeLessThan(12_000); // of 24,000
    expect(spam()).toBeLessThanOrEqual(KEEP + KEEP_SLACK);
    expect(texts(host.chat).filter((x) => x.startsWith('mine'))).toHaveLength(20);
    // It goes on: a trickle.
    for (let i = 0; i < 600; i++) {
      viewer.room.send({ t: 'chat', k: 'msg', msgs: page() });
      await clock.run(100);
    }
    expect(host.popups.length - atOnce).toBeLessThan(60 * 50);
    expect(spam()).toBeLessThanOrEqual(KEEP + KEEP_SLACK);
    await host.chat.flush();
    expect(host.store.messages.size).toBe(host.chat.stats().count);
    // Then somebody writes like a person.
    viewer.chat.send('sorry, that was my cat');
    await clock.run(15_000);
    expect(host.popups.at(-1)).toBe('sorry, that was my cat');
    expect(viewer.chat.stats().pending).toBe(0);
  });

  it('so do messages about nothing: typing and hellos over and over', async () => {
    const { clock, host, viewer } = await setup();
    let changes = 0;
    host.chat.events.on('change', () => changes++);
    for (let i = 0; i < 20_000; i++) {
      viewer.room.send(i % 2 ? { t: 'chat', k: 'typing', on: i % 4 === 1 } : { t: 'chat', k: 'sync', self: viewer.chat.selfId, have: {}, cleared: { at: 0, upto: {} }, need: true });
      if (i % 200 === 199) await clock.run(20);
    }
    await clock.run(500);
    expect(changes).toBeLessThan(2000);
  });

  it('what comes before the history has loaded is not hoarded', async () => {
    const { clock, side, host, viewer, linked } = await setup();
    host.chat.dispose();
    void host.room.leave();
    let open!: (s: ChatStore) => void;
    const slow = side('host', new Promise<ChatStore>((r) => (open = r)), 'aaaaaaaaaaaaaaaa');
    await clock.run(5000);
    for (let i = 0; i < 500; i++) viewer.room.send({ t: 'chat', k: 'typing', on: true });
    await clock.run(1000);
    open(host.store);
    const again = await slow;
    await linked(again, viewer);
    viewer.chat.send('there you are');
    await clock.run(5000);
    expect(texts(again.chat)).toEqual(['there you are']);
  });

  it('keeps the history and identity when the two swap roles', async () => {
    const { clock, side, host, viewer, linked } = await setup();
    host.chat.send('first night');
    await clock.run(1000);
    const [hostId, viewerId] = [host.chat.selfId, viewer.chat.selfId];
    for (const s of [host, viewer]) {
      s.chat.dispose();
      void s.room.leave();
    }
    const h = await side('host', viewer.store, 'bbbbbbbbbbbbbbbb');
    const v = await side('viewer', host.store, 'aaaaaaaaaaaaaaaa');
    await linked(h, v);
    v.chat.send('second night');
    await clock.run(1000);
    expect([h.chat.selfId, v.chat.selfId]).toEqual([viewerId, hostId]);
    expect(texts(h.chat)).toEqual(['first night', 'second night']);
    expect(v.chat.messages().every((m) => v.chat.isMine(m))).toBe(true);
  });

  it('holds to 500 characters', async () => {
    const { host } = await setup();
    expect(host.chat.send('   ')).toBeNull();
    expect(host.chat.send('x'.repeat(501))).toBeNull();
    expect(host.chat.send(` ${'x'.repeat(500)} `)?.text).toHaveLength(500);
    expect(host.chat.send('🍿'.repeat(500))).not.toBeNull();
  });

  it('typing: shows after 1 s, goes 3 s after the last key, and at once with the message or the link', async () => {
    const { clock, host, viewer, cut } = await setup();
    host.chat.typingInput('h');
    await clock.run(900);
    expect(viewer.chat.peerTyping).toBe(false);
    await clock.run(300);
    expect(viewer.chat.peerTyping).toBe(true);
    for (let i = 0; i < 8; i++) {
      host.chat.typingInput('hello'); // still typing, well past the safety expiry
      await clock.run(1000);
    }
    expect(TYPING_EXPIRE_MS).toBeLessThan(8000);
    expect(viewer.chat.peerTyping).toBe(true);
    await clock.run(1900);
    expect(viewer.chat.peerTyping).toBe(true); // 2.9 s after the last key
    await clock.run(300);
    expect(viewer.chat.peerTyping).toBe(false);

    host.chat.typingInput('again');
    await clock.run(1200);
    host.chat.send('again');
    await clock.run(100);
    expect(viewer.chat.peerTyping).toBe(false);

    host.chat.typingInput('more');
    await clock.run(1200);
    expect(viewer.chat.peerTyping).toBe(true);
    await cut();
    expect(viewer.chat.peerTyping).toBe(false);
  });

  it('works in memory when history cannot be opened or written', async () => {
    const { clock, side, host, viewer, linked } = await setup();
    host.store.full = true;
    host.chat.send('full');
    await host.chat.flush();
    expect(host.chat.storageFailed).toBe(true);
    viewer.chat.dispose();
    void viewer.room.leave();
    const none = await side('viewer', Promise.reject(new Error('no IndexedDB')), 'bbbbbbbbbbbbbbbb');
    expect(none.chat.storageFailed).toBe(true);
    await linked(host, none);
    await clock.run(3000);
    none.chat.send('still talking');
    await clock.run(1000);
    expect(texts(host.chat)).toEqual(['full', 'still talking']);
    expect(texts(none.chat)).toEqual(['full', 'still talking']);
  });

  it('names the database by a hash, one per room whoever hosts', async () => {
    const name = await chatDbName('movie-night', PASS);
    expect(name).toMatch(/^popcornsync-chat-[0-9a-f]{32}$/);
    expect(await chatDbName('other-room', PASS)).not.toBe(name);
    expect(await chatDbName('movie-night', PASS, 'host')).toBe(`${name}-host`);
  });
});
