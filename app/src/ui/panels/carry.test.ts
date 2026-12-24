// The chat history over "Make a new room".
import { describe, expect, it } from 'vitest';
import { withChat } from '../../chat/index.ts';
import { sealOf } from '../../chat/seal.ts';
import { ChatSession } from '../../chat/session.ts';
import { MemoryChatStore, type ChatStore, type StoredMessage } from '../../chat/store.ts';
import { FakeClock } from '../../net/fakeClock.ts';
import { FakeSignalingHub } from '../../net/fakeSignaling.ts';
import { joinRoom } from '../../net/room.ts';
import { generateKey } from '../key.ts';
import { buildInviteLink, parseHash, parsePasted } from '../link.ts';
import { parseRecord, type RoomRecord } from '../record.ts';
import { carriedFrom, carryHistory, carryProof, madeFrom } from './carry.ts';

const ME = 'aaaaaaaaaaaaaaaa';
const FRIEND = 'bbbbbbbbbbbbbbbb';
const STRANGER = 'cccccccccccccccc';
const id = (n: number) => n.toString(16).padStart(32, '0');
const secret = (who: string) => `what ${who} seals with`;
const message = (n: number, from: string, more: Partial<StoredMessage> = {}): StoredMessage => {
  const said = { id: id(n), from, seq: n, ts: 1000 + n, text: `message ${n}`, at: null };
  return { ...said, seal: sealOf(secret(from), said), delivered: true, ...more };
};

async function oldRoom(): Promise<MemoryChatStore> {
  const store = new MemoryChatStore();
  await store.setMeta({ self: ME, seq: 3, lastTs: 1004, cleared: { at: 0, upto: {} }, peer: FRIEND, secret: secret(ME) });
  await store.put([message(1, ME), message(2, FRIEND), message(3, ME, { delivered: false })]);
  return store;
}
const held = (s: MemoryChatStore) => [...s.messages.values()].map((m) => `${m.text}|${m.with ?? ''}|${m.delivered}`).sort();
const moved = ['message 1|bbbbbbbbbbbbbbbb|true', 'message 2|bbbbbbbbbbbbbbbb|true', 'message 3|bbbbbbbbbbbbbbbb|false'];

describe('moving the history', () => {
  it('moves everything, keeps this side’s identity, and marks who it was with', async () => {
    const [from, to] = [await oldRoom(), new MemoryChatStore()];
    expect(await carryHistory(from, to)).toBe(true);
    expect(held(to)).toEqual(moved);
    expect(to.meta).toEqual(from.meta);
    expect(to.meta!.secret).toBe(secret(ME)); // or what this side wrote could not come back later
  });

  it('done twice is done once', async () => {
    const [from, to] = [await oldRoom(), new MemoryChatStore()];
    await carryHistory(from, to);
    expect(await carryHistory(from, to)).toBe(true);
    expect(held(to)).toEqual(moved);
  });

  it('cut off half way, it says so and can be run again', async () => {
    for (const cut of ['setMeta', 'put'] as const) {
      const [from, to] = [await oldRoom(), new MemoryChatStore()];
      const failing: ChatStore = {
        load: () => to.load(), remove: (ids) => to.remove(ids), close: () => {},
        setMeta: cut === 'setMeta' ? async () => { throw new Error('closed'); } : (m) => to.setMeta(m),
        put: cut === 'put' ? async () => { throw new Error('closed'); } : (m) => to.put(m),
      };
      await expect(carryHistory(from, failing)).rejects.toThrow('closed');
      // Whatever got there, the identity came first: what follows is still this side's own.
      if (to.messages.size) expect(to.meta?.self).toBe(ME);
      expect(await carryHistory(from, to)).toBe(true);
      expect(held(to), cut).toEqual(moved);
      expect(to.meta?.self).toBe(ME);
    }
  });

  it('leaves a room with a history of its own alone', async () => {
    const [from, to] = [await oldRoom(), new MemoryChatStore()];
    await to.setMeta({ self: STRANGER, seq: 1, lastTs: 9, cleared: { at: 0, upto: {} }, peer: null });
    await to.put([message(9, STRANGER)]);
    expect(await carryHistory(from, to)).toBe(false);
    expect(to.messages.size).toBe(1);
  });

  it('does not bring back what was deleted', async () => {
    const [from, to] = [await oldRoom(), new MemoryChatStore()];
    await to.setMeta({ self: ME, seq: 2, lastTs: 2000, cleared: { at: 1500, upto: { [ME]: 1, [FRIEND]: 2 } }, peer: FRIEND });
    await carryHistory(from, to);
    expect([...to.messages.values()].map((m) => m.text)).toEqual(['message 3']);
    expect(to.meta).toMatchObject({ seq: 3, lastTs: 2000, cleared: { at: 1500 } });
  });
});

describe('who it comes along for', () => {
  const [a, b, c, other] = [generateKey(), generateKey(), generateKey(), generateKey()];
  const record = (key: string, more: Partial<RoomRecord> = {}): RoomRecord => ({ v: 1, key, me: 'Bo', them: 'Ann', role: 'joiner', note: '', ...more });
  const linkOf = async (maker: RoomRecord) => parseHash(new URL(buildInviteLink('http://x/', maker.key, 'Ann', 'Bo', 'hi', maker.proofs)).hash)!;

  it('the friend, by a link from someone who had their room, one or two new rooms later', async () => {
    const second = record(b, await madeFrom(record(a), b));
    expect(await carriedFrom(record(a), await linkOf(second))).toEqual([a]);
    const third = record(c, await madeFrom(second, c));
    expect(await carriedFrom(record(a), await linkOf(third))).toEqual([a]); // missed the second one
    expect(await carriedFrom(record(b, { past: [a] }), await linkOf(third))).toEqual([b, a]);
  });

  it('the friend who had just made a new room too: both of their rooms come along', async () => {
    const theirs = await linkOf(record(b, await madeFrom(record(a), b)));
    const own = record(c, { role: 'maker', ...(await madeFrom(record(a), c)) });
    expect(await carriedFrom(own, theirs)).toEqual([c, a]);
  });

  it('not for a stranger’s room, nor for a copied proof, nor for the room already saved', async () => {
    const stranger = await linkOf(record(other));
    expect(stranger.from).toBeUndefined();
    expect(await carriedFrom(record(a), stranger)).toEqual([]);
    // Their own new room's proofs, and a proof made for another key put on this link.
    const theirs = await linkOf(record(other, await madeFrom(record(c), other)));
    expect(await carriedFrom(record(a), theirs)).toEqual([]);
    expect(await carriedFrom(record(a), { ...stranger, from: [await carryProof(a, b)] })).toEqual([]);
    expect(await carriedFrom(record(b), await linkOf(record(b, await madeFrom(record(a), b))))).toEqual([]);
    expect(await carriedFrom(null, stranger)).toEqual([]);
  });

  it('survives the saved record and a pasted link; no earlier key is in the link', async () => {
    const maker = record(b, await madeFrom(record(a), b));
    expect(parseRecord(JSON.stringify(maker))).toEqual(maker);
    const url = buildInviteLink('http://x/', b, 'Ann', 'Bo', '', maker.proofs);
    expect(url).not.toContain(a);
    expect(parsePasted(`here: ${url}`).from).toEqual(maker.proofs);
    expect(parseHash(`#k=${b}&f=nonsense.`)?.from).toBeUndefined();
    expect(parseRecord(JSON.stringify({ ...maker, past: ['nope', 5], proofs: 'x' }))).not.toHaveProperty('past');
  });
});

describe('a moved history in a room', () => {
  async function meet(friendId: string) {
    const clock = new FakeClock();
    const hub = new FakeSignalingHub({ clock, latencyMs: 40 });
    const [mine, moving] = [new MemoryChatStore(), await oldRoom()];
    await carryHistory(moving, mine);
    const theirs = new MemoryChatStore();
    await theirs.setMeta({ self: friendId, seq: 0, lastTs: 0, cleared: { at: 0, upto: {} }, peer: null, secret: secret(friendId) });
    const side = (role: 'host' | 'viewer', store: ChatStore) => {
      const room = joinRoom('new-room', 'correct horse battery staple 42', role, { role, signaling: hub.factory, clock, relayUrls: ['wss://relay.example'], extensions: withChat(new Map()), tabs: null });
      const chat = new ChatSession({ room, store, clock, now: () => 1_700_000_000_000 + clock.now(), movie: () => 'The Quiet Orchard' });
      return { room, chat };
    };
    const me = side('host', mine);
    const friend = side('viewer', theirs);
    await me.chat.ready;
    expect(await clock.until(() => me.room.linked && friend.room.linked, 60_000)).toBe(true);
    await clock.run(3000);
    return { clock, me, friend, mine, theirs };
  }
  const texts = (c: ChatSession) => c.messages().map((m) => m.text);

  it('reaches the person it was with, waiting message and all', async () => {
    const { me, friend } = await meet(FRIEND);
    expect(texts(friend.chat)).toEqual(['message 1', 'message 2', 'message 3']);
    expect(texts(me.chat)).toEqual(texts(friend.chat));
    expect(me.chat.hiddenCount()).toBe(0);
  });

  it('is neither sent to nor shown with anyone else, and can still be deleted', async () => {
    const { clock, me, friend, mine, theirs } = await meet(STRANGER);
    expect(theirs.messages.size).toBe(0);
    expect(texts(me.chat)).toEqual([]);
    expect(me.chat.hiddenCount()).toBe(3);
    friend.chat.send('hello');
    await clock.run(50);
    me.chat.send('hello yourself');
    await clock.run(3000);
    expect(texts(me.chat)).toEqual(['hello', 'hello yourself']);
    expect(texts(friend.chat)).toEqual(['hello', 'hello yourself']);
    // The movie travels with each message, for the history's headings.
    expect(friend.chat.messages().map((m) => m.movie)).toEqual(['The Quiet Orchard', 'The Quiet Orchard']);
    expect(mine.messages.size).toBe(5); // kept
    me.chat.deleteAll();
    await clock.run(3000);
    await me.chat.flush();
    expect(mine.messages.size).toBe(0);
  });
});
