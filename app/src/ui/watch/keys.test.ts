import { describe, expect, it } from 'vitest';
import { Holder } from '../../subs/keys.ts';
import { FakeClock } from '../../net/fakeClock.ts';
import { isShared, watchKey, type WatchKeyPress } from './keys.ts';

const page = { tagName: 'DIV' };
const press = (key: string, more: Partial<WatchKeyPress> = {}) => watchKey({ key, target: page, ...more });
const el = (tagName: string, type?: string, role?: string) => ({ tagName, type, getAttribute: (n: string) => (n === 'role' ? (role ?? null) : null) });

const ALL = [' ', 'k', 'K', 'ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'm', 'd', 'c', '[', ']', 't', 'Enter', 'f', '?', '1', '6'];

describe('watching keys', () => {
  it('does what the design says', () => {
    expect(ALL.map((k) => press(k)!.do)).toEqual(['play', 'play', 'play', 'seek', 'seek', 'volume', 'volume', 'mute', 'deafen', 'subs', 'timing', 'timing', 'chat', 'chat', 'fullscreen', 'help', 'react', 'react']);
    expect(press('6')).toEqual({ do: 'react', which: 5, held: false });
    expect(['0', '7'].map((k) => press(k))).toEqual([null, null]);
    expect(press('ArrowLeft')).toEqual({ do: 'seek', delta: -10 });
    expect(press('ArrowDown')).toEqual({ do: 'volume', delta: -0.1 });
    expect(press('[')).toEqual({ do: 'timing', dir: -1 });
  });

  it('leaves H, S, Esc and Tab to their owners', () => {
    expect(['h', 's', 'Escape', 'Tab'].map((k) => press(k))).toEqual([null, null, null, null]);
  });

  it('are off in every text field: keys type', () => {
    for (const target of [el('INPUT', 'text'), el('INPUT', 'search'), el('TEXTAREA'), el('SELECT'), { tagName: 'DIV', isContentEditable: true }]) {
      expect(ALL.filter((key) => watchKey({ key, target }) !== null)).toEqual([]);
    }
  });

  it('a held key toggles nothing twice', () => {
    const repeat = (key: string) => press(key, { repeat: true });
    expect([' ', 'k', 'm', 'c', 't', 'Enter', 'f', '?'].filter((k) => repeat(k) !== null)).toEqual([]);
    // Seek, volume and timing repeat: their holding is the Holder's.
    expect(['ArrowLeft', 'ArrowUp', ']'].map((k) => repeat(k)!.do)).toEqual(['seek', 'volume', 'timing']);
  });

  it('held arrows step after 500 ms and every 250 ms, and report the release once', async () => {
    const clock = new FakeClock();
    let steps = 0;
    let released = 0;
    const holder = new Holder(clock, () => released++);
    holder.down('ArrowRight', () => steps++);
    holder.down('ArrowRight', () => steps++); // the keyboard's own repeat
    await clock.advance(499);
    expect(steps).toBe(1);
    await clock.advance(1 + 250);
    expect(steps).toBe(3);
    holder.up();
    holder.up();
    await clock.advance(2000);
    expect([steps, released]).toEqual([3, 1]);
  });

  it('AltGr and other modifiers are not shortcuts, except AltGr for [ and ]', () => {
    const altGr = { ctrlKey: true, altKey: true, altGraph: true };
    expect(ALL.filter((k) => press(k, altGr) !== null)).toEqual(['[', ']']);
    for (const mod of [{ ctrlKey: true }, { metaKey: true }, { altKey: true }, { ctrlKey: true, altKey: true }]) {
      expect(ALL.filter((k) => press(k, mod) !== null)).toEqual([]);
    }
  });

  it('a focused button keeps Space and Enter; a slider input keeps its arrows', () => {
    const button = el('BUTTON');
    expect(watchKey({ key: ' ', target: button })).toBeNull();
    expect(watchKey({ key: 'Enter', target: button })).toBeNull();
    expect(watchKey({ key: 'k', target: button })).toEqual({ do: 'play' });
    const range = el('INPUT', 'range');
    expect(['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', ' '].filter((key) => watchKey({ key, target: range }) !== null)).toEqual([]);
  });

  it('Home, End and the page keys belong to the seek bar', () => {
    const bar = el('DIV', undefined, 'slider');
    expect(['Home', 'End', 'PageUp', 'PageDown'].map((key) => watchKey({ key, target: bar }))).toEqual([
      { do: 'to', where: 'start' }, { do: 'to', where: 'end' }, { do: 'seek', delta: 60 }, { do: 'seek', delta: -60 },
    ]);
    expect(['Home', 'End', 'PageUp', 'PageDown'].map((k) => press(k))).toEqual([null, null, null, null]);
  });

  it('a dialog takes every key; under the shortcut list only ? works', () => {
    expect(ALL.filter((key) => watchKey({ key, target: page }, { dialog: true }) !== null)).toEqual([]);
    expect(ALL.filter((key) => watchKey({ key, target: page }, { help: true }) !== null)).toEqual(['?']);
  });

  it('knows which keys act for both', () => {
    expect(ALL.filter((k) => isShared(press(k)!))).toEqual([' ', 'k', 'K', 'ArrowLeft', 'ArrowRight', '[', ']']);
  });
});
