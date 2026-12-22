import { describe, expect, it } from 'vitest';
import { generateKey } from './key.ts';
import { linkInto, parseHash } from './link.ts';
import { dayOf } from './panels/history.ts';
import { renewedBy, madeFrom } from './panels/carry.ts';
import type { RoomRecord, Store } from './record.ts';
import { forgetRoom, loadRooms, MAX_ROOMS, rememberRoom, ROOMS_KEY } from './rooms.ts';
import { dropSpot, MAX_SPOTS, moveSpots, saveSpot, SPOTS_KEY, spotsOf, worthKeeping, type Spot } from './spots.ts';

function memory(): Store & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}
const refuse = () => {
  throw new Error('blocked');
};
const blocked: Store = { getItem: refuse, setItem: refuse, removeItem: refuse };
const room = (them: string, more: Partial<RoomRecord> = {}): RoomRecord => ({ v: 1, key: generateKey(), me: 'Ann', them, role: 'maker', note: '', ...more });

describe('the list of rooms', () => {
  it('has the last used first, and each once, as it was last saved', () => {
    const store = memory();
    const [bo, cy] = [room('Bo'), room('Cy')];
    rememberRoom(store, bo, 1);
    rememberRoom(store, cy, 2);
    expect(loadRooms(store).map((r) => r.them)).toEqual(['Cy', 'Bo']);
    expect(rememberRoom(store, { ...bo, them: 'Bobby' }, 3)).toEqual(loadRooms(store));
    expect(loadRooms(store).map((r) => [r.them, r.usedAt])).toEqual([['Bobby', 3], ['Cy', 2]]);
    forgetRoom(store, bo.key);
    expect(loadRooms(store).map((r) => r.them)).toEqual(['Cy']);
  });

  it('has the room in use also when it was saved before there was a list', () => {
    const [bo, cy] = [room('Bo'), room('Cy')];
    expect(loadRooms(memory(), bo, 5)).toEqual([{ ...bo, usedAt: 5 }]);
    expect(loadRooms(null, bo, 5)).toHaveLength(1);
    const store = memory();
    rememberRoom(store, cy, 1);
    expect(loadRooms(store, bo, 5).map((r) => r.them)).toEqual(['Bo', 'Cy']);
    expect(loadRooms(store, cy, 5).map((r) => r.them)).toEqual(['Cy']);
  });

  it('leaves out what is broken, and lives with storage that is blocked', () => {
    const store = memory();
    const bo = room('Bo');
    for (const raw of ['', '{', 'null', '[]', '{"v":2,"rooms":[]}', '{"v":1,"rooms":{}}']) {
      store.map.set(ROOMS_KEY, raw);
      expect(loadRooms(store)).toEqual([]);
    }
    store.map.set(ROOMS_KEY, JSON.stringify({ v: 1, rooms: [null, 5, { ...bo, key: 'nope' }, { ...bo, usedAt: 'x', extra: 1 }, { ...bo, usedAt: 9 }] }));
    expect(loadRooms(store)).toEqual([{ ...bo, usedAt: 0 }]);
    expect(loadRooms(blocked, bo, 1)).toHaveLength(1);
    expect(rememberRoom(blocked, bo, 1)).toHaveLength(1);
    forgetRoom(null, bo.key);
  });

  it('drops the one not used for longest when there are too many', () => {
    const store = memory();
    for (let i = 0; i <= MAX_ROOMS; i++) rememberRoom(store, room(`P${i}`), i);
    expect(loadRooms(store)).toHaveLength(MAX_ROOMS);
    expect(loadRooms(store).some((r) => r.them === 'P0')).toBe(false);
  });

  it('says the day it was last used', () => {
    const now = Date.UTC(2026, 0, 2, 10);
    const day = (d: number, h = 23) => dayOf(Date.UTC(2026, 0, d, h), now, 'UTC');
    expect([day(2, 1), day(1), day(0), dayOf(Date.UTC(2026, 0, 1), Date.UTC(2026, 5, 1), 'UTC')]).toEqual(['today', 'yesterday', '31 December 2025', '1 January']);
  });
});

describe('a link', () => {
  const linkOf = (r: RoomRecord) => parseHash(new URL(linkInto('http://x/', r)).hash)!;

  it('names the one who made the room as the inviter, whoever copies it', () => {
    const made = room('Bo', { note: 'hi' });
    const joined: RoomRecord = { ...made, me: 'Bo', them: 'Ann', role: 'joiner' };
    expect(linkInto('http://x/', joined)).toBe(linkInto('http://x/', made));
    expect(linkOf(made)).toMatchObject({ key: made.key, name: 'Ann', you: 'Bo', note: 'hi' });
  });

  it('that takes the place of a room is told from one into another room, whichever room is in use', async () => {
    const [ann, cy] = [room('Ann', { role: 'joiner' }), room('Cy')];
    const key = generateKey();
    const renewed = linkOf(room('Bo', { key, ...(await madeFrom(ann, key)) }));
    expect((await renewedBy([cy, ann], renewed))?.room).toBe(ann);
    expect((await renewedBy([cy, ann], renewed))?.past).toEqual([ann.key]);
    expect(await renewedBy([cy], renewed)).toBeNull();
    expect(await renewedBy([cy, ann], linkOf(room('Bo')))).toBeNull();
  });
});

describe('where a movie was left', () => {
  const movie = (n: number) => n.toString(16).padStart(32, '0');
  const spot = (n: number, more: Partial<Spot> = {}): Spot => ({ movie: movie(n), title: `Movie ${n}`, sec: 100 * n, durationSec: 7200, at: 1000 + n, mine: true, togetherSec: 60, ...more });
  const [a, b] = [generateKey(), generateKey()];

  it('is kept for each room and movie, the last watched first', () => {
    const store = memory();
    saveSpot(store, a, spot(1));
    saveSpot(store, a, spot(2));
    saveSpot(store, b, spot(3));
    saveSpot(store, a, spot(1, { sec: 700 }));
    expect(spotsOf(store, a).map((s) => [s.title, s.sec])).toEqual([['Movie 1', 700], ['Movie 2', 200]]);
    dropSpot(store, a, movie(1));
    dropSpot(store, a, movie(9));
    expect(spotsOf(store, a).map((s) => s.title)).toEqual(['Movie 2']);
    dropSpot(store, b, movie(3));
    expect(JSON.parse(store.map.get(SPOTS_KEY)!).rooms).not.toHaveProperty(b);
    for (let i = 0; i < MAX_SPOTS + 5; i++) saveSpot(store, a, spot(100 + i));
    expect(spotsOf(store, a)).toHaveLength(MAX_SPOTS);
  });

  it('goes along to the room in the place of an old one, and away with a room that is removed', () => {
    const store = memory();
    saveSpot(store, a, spot(1));
    moveSpots(store, a, b);
    expect([spotsOf(store, a), spotsOf(store, b)]).toEqual([[], [spot(1)]]);
    moveSpots(store, b);
    expect(spotsOf(store, b)).toEqual([]);
  });

  it('is not trusted as it was stored', () => {
    const store = memory();
    const bad = [null, 5, { ...spot(1), movie: 'x' }, { ...spot(1), title: '' }, { ...spot(1), sec: -1 }, { ...spot(1), sec: '5' }, { ...spot(1), durationSec: null }];
    store.map.set(SPOTS_KEY, JSON.stringify({ v: 1, rooms: { [a]: [...bad, { ...spot(4), extra: 1 }], nope: [spot(1)], [b]: 7 } }));
    expect(spotsOf(store, a)).toEqual([spot(4)]);
    expect(spotsOf(store, b)).toEqual([]);
    for (const raw of ['{', '[]', '{"v":1}', '{"v":1,"rooms":null}']) {
      store.map.set(SPOTS_KEY, raw);
      expect(spotsOf(store, a)).toEqual([]);
    }
    saveSpot(blocked, a, spot(1));
    saveSpot(null, a, spot(1));
    dropSpot(blocked, a, movie(1));
  });

  it('is worth keeping after the first minute and before the credits', () => {
    expect([59, 60, 3600, 6839, 6840, 7200].map((sec) => worthKeeping(sec, 7200))).toEqual([false, true, true, true, false, false]);
  });
});
