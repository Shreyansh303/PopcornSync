import { describe, expect, it } from 'vitest';
import { browserSupported, isPhone } from './browser.ts';
import { useDesignedUi } from './flag.ts';
import { generateKey } from './key.ts';
import { parseHash, type InviteLink } from './link.ts';
import type { RoomRecord } from './record.ts';
import { decideScreen, type ScreenId, type ScreenInput } from './screen.ts';

const mine = generateKey();
const other = generateKey();
const saved: RoomRecord = { v: 1, key: mine, me: 'Sam', them: 'Alex', role: 'maker', note: '' };
const LINKS = {
  none: null,
  same: parseHash(`#k=${mine}`),
  other: parseHash(`#k=${other}`),
  broken: parseHash('#k=ABC'),
} satisfies Record<string, InviteLink | null>;

describe('which screen', () => {
  // Saved room x link x browser x codec: every combination.
  const rows: [boolean, keyof typeof LINKS, boolean | null, ScreenId][] = [
    [false, 'none', null, 'setup'], [false, 'none', true, 'setup'], [false, 'none', false, 'setup'],
    [false, 'same', null, 'checking'], [false, 'same', true, 'invite'], [false, 'same', false, 'codec'],
    [false, 'other', null, 'checking'], [false, 'other', true, 'invite'], [false, 'other', false, 'codec'],
    [false, 'broken', null, 'key'], [false, 'broken', true, 'key'], [false, 'broken', false, 'key'],
    [true, 'none', null, 'lobby'], [true, 'none', true, 'lobby'], [true, 'none', false, 'lobby'],
    [true, 'same', null, 'lobby'], [true, 'same', true, 'lobby'], [true, 'same', false, 'lobby'],
    [true, 'other', null, 'checking'], [true, 'other', true, 'invite'], [true, 'other', false, 'codec'],
    [true, 'broken', null, 'key'], [true, 'broken', true, 'key'], [true, 'broken', false, 'key'],
  ];
  const input = (hasSaved: boolean, link: keyof typeof LINKS, playable: boolean | null): ScreenInput =>
    ({ browserOk: true, saved: hasSaved ? saved : null, link: LINKS[link], playable, joinAnyway: false, rooms: hasSaved, inside: true, known: false, created: false, elsewhere: false });

  it.each(rows)('saved %s, link %s, playable %s: %s', (hasSaved, link, playable, screen) => {
    expect(decideScreen(input(hasSaved, link, playable))).toBe(screen);
    // Safari and Firefox are told first, whatever else.
    expect(decideScreen({ ...input(hasSaved, link, playable), browserOk: false })).toBe('browser');
  });

  it('lets a laptop that cannot play join anyway', () => {
    expect(decideScreen({ ...input(false, 'other', false), joinAnyway: true })).toBe('invite');
  });

  it('starts with the rooms, unless this tab was in one or there is a link', () => {
    const outside = (link: keyof typeof LINKS) => decideScreen({ ...input(true, link, true), inside: false });
    expect([outside('none'), outside('same'), outside('other'), outside('broken')]).toEqual(['home', 'lobby', 'invite', 'key']);
    // The room in use was removed, or its record is broken: the others are still there.
    for (const inside of [true, false]) expect(decideScreen({ ...input(false, 'none', true), rooms: true, inside })).toBe('home');
    expect(decideScreen({ ...input(false, 'none', true), inside: false })).toBe('setup');
    expect(decideScreen({ ...input(true, 'none', true), inside: false, browserOk: false })).toBe('browser');
  });

  it('asks nothing for a link into another room of this laptop', () => {
    for (const playable of [null, true, false]) expect(decideScreen({ ...input(true, 'other', playable), known: true })).toBe('checking');
    expect(decideScreen({ ...input(true, 'other', true), known: true, browserOk: false })).toBe('browser');
  });

  it('shows the new room, and the other tab, only for a saved room', () => {
    expect(decideScreen({ ...input(true, 'none', true), created: true })).toBe('created');
    expect(decideScreen({ ...input(true, 'none', true), elsewhere: true })).toBe('elsewhere');
    expect(decideScreen({ ...input(true, 'none', true), elsewhere: true, created: true })).toBe('elsewhere');
    expect(decideScreen({ ...input(false, 'none', true), created: true, elsewhere: true })).toBe('setup');
    expect(decideScreen({ ...input(true, 'other', true), elsewhere: true, created: true })).toBe('invite');
  });

  it('knows Safari and Firefox, and blocks neither Chrome nor Edge', () => {
    const mac = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)';
    const chrome = `${mac} AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0 Safari/537.36`;
    expect([isPhone(chrome), isPhone(mac, 0)]).toEqual([false, false]);
    expect(isPhone(`${mac} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15`, 5)).toBe(true); // an iPad
    expect(isPhone('Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/143.0 Mobile/15E148 Safari/604.1', 5)).toBe(true);
    expect(isPhone('Mozilla/5.0 (Linux; Android 16; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0 Mobile Safari/537.36', 5)).toBe(true);
    expect(browserSupported(chrome)).toBe(true);
    expect(browserSupported(`${chrome} Edg/141.0`)).toBe(true);
    expect(browserSupported(`${mac} AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15`)).toBe(false);
    expect(browserSupported('Mozilla/5.0 (Windows NT 10.0; rv:145.0) Gecko/20100101 Firefox/145.0')).toBe(false);
  });

  it('shows the designed app unless the dev panels are asked for', () => {
    expect(useDesignedUi('')).toBe(true);
    expect(useDesignedUi('?relays=x')).toBe(true);
    expect(useDesignedUi('?ui=1', false)).toBe(true);
    expect(useDesignedUi('', false)).toBe(false);
    expect(useDesignedUi('?dev=1')).toBe(false);
    expect(useDesignedUi('?dev=1&ui=1')).toBe(false);
  });
});
