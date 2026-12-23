import { describe, expect, it } from 'vitest';
import type { Store } from '../record.ts';
import { KEPT_MS, keptNight, NIGHT_KEY } from './kept.ts';
import type { NightState } from './messages.ts';

const ID = '0123456789abcdef';
const state: NightState = {
  show: { rev: 5, by: ID, id: ID, host: 'maker', open: '', movie: { key: ID + ID, title: 'The Long Road', durationSec: 5000, width: 1920, height: 1080, frameRate: 24, bitrate: 1e7, hdr: false, channels: 2, videoCodec: 'avc1.640028', audioCodec: 'mp4a.40.2' } },
  stage: { rev: 6, by: ID, stage: 'watching', of: ID, starter: 'maker' },
  maker: null,
  joiner: { rev: 7, by: ID, of: ID, ready: true, can: true, pos: 1200.5, playing: true, testing: false, speed: null },
};
const memory = (): Store & { map: Map<string, string> } => {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
};

describe('the evening kept in the tab', () => {
  it('comes back for the same room, for half an hour', () => {
    const store = memory();
    let now = 1e12;
    keptNight(store, 'one', () => now).save(state);
    expect(keptNight(store, 'one', () => now).load()).toEqual(state);
    expect(keptNight(store, 'two', () => now).load()).toBeNull();
    now += KEPT_MS + 1;
    expect(keptNight(store, 'one', () => now).load()).toBeNull();
    keptNight(store, 'one', () => now).save(null);
    expect(store.map.size).toBe(0);
  });

  it('is nothing when broken, or without storage', () => {
    const store = memory();
    for (const bad of ['{', '3', 'null', JSON.stringify({ room: 'one', at: 1e12, state: { ...state, stage: { stage: 'x' } } }), JSON.stringify({ room: 'one', at: 1e12 })]) {
      store.setItem(NIGHT_KEY, bad);
      expect(keptNight(store, 'one', () => 1e12).load()).toBeNull();
    }
    keptNight(null, 'one').save(state);
    expect(keptNight(null, 'one').load()).toBeNull();
  });
});
