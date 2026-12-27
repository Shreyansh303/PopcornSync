import { describe, expect, it } from 'vitest';
import { FakeClock } from '../net/fakeClock.ts';
import { Holder, subsKeyAction } from './keys.ts';
import { NoteBoard, noteText } from './notes.ts';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, SETTINGS_KEY, sizeBeside, SIZES } from './settings.ts';

describe('keys', () => {
  it('C, [ and ], but not while typing, confirming or with a modifier', () => {
    expect(['c', 'C', '[', ']', 'x'].map((key) => subsKeyAction({ key }))).toEqual(['toggle', 'toggle', 'earlier', 'later', null]);
    expect(subsKeyAction({ key: 'c', repeat: true })).toBeNull();
    expect(subsKeyAction({ key: 'c', ctrlKey: true })).toBeNull();
    expect(subsKeyAction({ key: '[', target: { tagName: 'INPUT', type: 'text' } })).toBeNull();
    expect(subsKeyAction({ key: '[', target: { tagName: 'INPUT', type: 'radio' } })).toBe('earlier');
    expect(subsKeyAction({ key: ']' }, true)).toBeNull();
  });
  it('held: a step at once, again after 500 ms, then every 250 ms until released', () => {
    const clock = new FakeClock();
    const holder = new Holder(clock);
    const at: number[] = [];
    holder.down(']', () => at.push(clock.now()));
    clock.advance(1250);
    holder.up();
    clock.advance(2000);
    expect(at).toEqual([0, 500, 750, 1000, 1250]);
  });
});

describe('notes', () => {
  it('uses the words of the design', () => {
    expect(noteText({ who: 'you', kind: 'timing', ms: -300 }, 'Alex')).toBe('You moved subtitles 0.3 s earlier');
    expect(noteText({ who: 'peer', kind: 'timing', ms: 400 }, 'Alex')).toBe('Alex moved subtitles 0.4 s later');
    expect(noteText({ who: 'peer', kind: 'added', language: 'en' }, 'Alex')).toBe('Alex added subtitles: English');
    expect(noteText({ who: 'peer', kind: 'added', language: null }, 'Alex')).toBe('Alex added subtitles');
    expect(noteText({ who: 'you', kind: 'removed' }, 'Alex')).toBe('You removed the subtitles');
    expect(noteText({ who: 'you', kind: 'reset' }, 'Alex')).toBe('You reset the subtitle timing');
  });
  it('merges quick steps into one note that goes after 2.5 s', () => {
    const clock = new FakeClock();
    let shown: { id: number; text: string } | null = null;
    const board = new NoteBoard(clock, () => 'Alex', (n) => (shown = n));
    const text = () => (shown as { text: string } | null)?.text ?? null;
    board.add({ who: 'you', kind: 'timing', ms: 100 });
    clock.advance(1400);
    board.add({ who: 'you', kind: 'timing', ms: 100 });
    expect(text()).toBe('You moved subtitles 0.2 s later');
    board.add({ who: 'peer', kind: 'timing', ms: 100 });
    expect(text()).toBe('Alex moved subtitles 0.1 s later');
    clock.advance(2499);
    expect(text()).not.toBeNull();
    clock.advance(1);
    expect(text()).toBeNull();
  });
});

describe('settings', () => {
  it('keeps only on, size and box, and survives rubbish', () => {
    const map = new Map<string, string>();
    const storage = { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v) };
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
    saveSettings(storage, { on: false, size: 150, box: true });
    expect(loadSettings(storage)).toEqual({ on: false, size: 150, box: true });
    map.set(SETTINGS_KEY, '{"size":"huge","on":"yes"}');
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
    map.set(SETTINGS_KEY, '{');
    expect(loadSettings(storage)).toEqual(DEFAULT_SETTINGS);
    expect(loadSettings(null)).toEqual(DEFAULT_SETTINGS);
  });

  it('still knows the sizes that had names', () => {
    const saved = (size: unknown) => loadSettings({ getItem: () => JSON.stringify({ size }), setItem: () => {} }).size;
    expect(['s', 'm', 'l', 'xl', 'constructor', 90, 93, null].map(saved)).toEqual([80, 100, 125, 150, 100, 90, 100, 100]);
  });

  it('steps through the sizes and stops at the ends', () => {
    expect([sizeBeside(100, 1), sizeBeside(100, -1), sizeBeside(SIZES[0]!, -1), sizeBeside(SIZES.at(-1)!, 1)]).toEqual([110, 90, 50, 200]);
  });
});
