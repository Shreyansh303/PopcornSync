import { describe, expect, it } from 'vitest';
import { WATCH_EXTENSIONS, parseWatchMessage } from './messages.ts';

describe('watch messages', () => {
  const pos = { v: 1, t: 'watch', k: 'pos', at: 123456.5, pos: 3600.25, run: true, rate: 1.02, err: 3.5 };
  it('accepts pos, start and stop, and copies only the known fields', () => {
    expect(parseWatchMessage({ ...pos, extra: 'x' })).toEqual(pos);
    expect(parseWatchMessage({ v: 1, t: 'watch', k: 'stop' })).toEqual({ v: 1, t: 'watch', k: 'stop' });
    expect(parseWatchMessage({ v: 1, t: 'watch', k: 'start' })).toEqual({ v: 1, t: 'watch', k: 'start' });
  });
  it('refuses anything malformed, without throwing', () => {
    for (const bad of [null, 7, 'x', {}, { t: 'sync', k: 'pos' }, { ...pos, k: 'jump' }, { ...pos, at: NaN }, { ...pos, pos: -1 }, { ...pos, pos: 2e6 }, { ...pos, run: 'yes' }, { ...pos, rate: 0 }, { ...pos, rate: 3 }, { ...pos, err: -1 }, { ...pos, err: undefined }]) {
      expect(parseWatchMessage(bad)).toBeNull();
    }
  });
  it('registers the sync and watch types for the room', () => {
    expect([...WATCH_EXTENSIONS.keys()].sort()).toEqual(['sync', 'watch']);
    expect(WATCH_EXTENSIONS.get('watch')!(pos)).toBe(true);
    expect(WATCH_EXTENSIONS.get('watch')!({ ...pos, rate: 9 })).toBe(false);
  });
});
