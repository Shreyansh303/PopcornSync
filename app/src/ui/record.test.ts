import { describe, expect, it } from 'vitest';
import { generateKey } from './key.ts';
import { loadRecord, parseRecord, RECORD_KEY, saveRecord, type RoomRecord, type Store } from './record.ts';
import { MAX_NAME } from './text.ts';

const record: RoomRecord = { v: 1, key: generateKey(), me: 'Sam', them: 'Alex', role: 'maker', note: '' };

function memory(): Store & { map: Map<string, string> } {
  const map = new Map<string, string>();
  return { map, getItem: (k) => map.get(k) ?? null, setItem: (k, v) => void map.set(k, v), removeItem: (k) => void map.delete(k) };
}
const refuse = () => {
  throw new Error('blocked');
};

describe('saved room', () => {
  it('saves one record and reads it back', () => {
    const store = memory();
    expect(saveRecord(store, record)).toBe(true);
    expect([...store.map.keys()]).toEqual([RECORD_KEY]);
    expect(loadRecord(store)).toEqual(record);
  });

  it('counts a broken record as none', () => {
    const bad = [null, '', '{', 'null', '[]', '"x"', ...[
      { ...record, v: 2 },
      { ...record, key: record.key.slice(1) },
      { ...record, key: record.key.toLowerCase() },
      { ...record, key: 5 },
      { ...record, me: '' },
      { ...record, me: 7 },
      { ...record, them: null },
      { ...record, note: {} },
      { ...record, role: 'host' },
    ].map((r) => JSON.stringify(r))];
    for (const raw of bad) expect(parseRecord(raw)).toBeNull();
  });

  it('cleans stored text', () => {
    const r = parseRecord(JSON.stringify({ ...record, me: 'x'.repeat(500), them: 'A\u0007l', extra: 1 }))!;
    expect(r.me).toHaveLength(MAX_NAME);
    expect(r.them).toBe('Al');
    expect(r).not.toHaveProperty('extra');
  });

  it('works without storage, and says it could not save', () => {
    expect(loadRecord(null)).toBeNull();
    expect(saveRecord(null, record)).toBe(false);
    const blocked: Store = { getItem: refuse, setItem: refuse, removeItem: refuse };
    expect(loadRecord(blocked)).toBeNull();
    expect(saveRecord(blocked, record)).toBe(false);
  });
});
