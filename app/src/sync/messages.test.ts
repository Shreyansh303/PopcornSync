import { describe, expect, it } from 'vitest';
import { parseControl } from '../net/protocol.ts';
import { parseSyncMessage, SYNC_EXTENSIONS } from './messages.ts';
import { rng } from './sim.ts';

const action = { by: 'host0001', r: 'host', n: 3, kind: 'seek', press: 1000, eff: 1150, sys: false, to: 60, from: 12 };
const state = { playing: true, pos: 12.5, at: 900, hold: { why: 'seek', who: 'viewer' }, cd: false, ver: 4, ep: 1 };
const valid = [
  { v: 1, t: 'sync', k: 'ping', by: 'host0001', id: 1, t0: 123.5, ack: null, dig: { ep: 0, ver: 2, h: 123456 } },
  { v: 1, t: 'sync', k: 'pong', by: 'view0002', id: 1, t0: 123.5, t1: 5000, t2: 5000, ack: { by: 'view0002', n: 7 } },
  { v: 1, t: 'sync', k: 'action', a: action },
  { v: 1, t: 'sync', k: 'status', by: 'view0002', seq: 9, waiting: true, why: 'seek', ep: 1, ver: 4 },
  { v: 1, t: 'sync', k: 'resync', snap: { st: state, since: -1e15 }, changed: true, fresh: false, cause: 'link' },
  { v: 1, t: 'sync', k: 'state', snap: { st: { ...state, hold: null }, since: 800 }, cause: 'mismatch', kept: false },
];

describe('sync messages', () => {
  it('accepts each valid kind and returns a clean copy', () => {
    for (const m of valid) {
      const p = parseSyncMessage(JSON.parse(JSON.stringify({ ...m, extra: 'dropped' })));
      expect(p).not.toBeNull();
      expect(p).not.toHaveProperty('extra');
      expect(p?.k).toBe(m.k);
    }
  });

  it('rejects malformed, out-of-range and unknown messages without throwing', () => {
    const bad: unknown[] = [
      null,
      undefined,
      42,
      'sync',
      [],
      { v: 2, t: 'sync', k: 'ping' },
      { v: 1, t: 'chat', k: 'ping' },
      { v: 1, t: 'sync', k: 'nope' },
      { ...valid[0], t0: Number.NaN },
      { ...valid[0], dig: { ep: 0, ver: 2, h: -1 } },
      { ...valid[0], ack: { by: 'X', n: 1 } },
      { ...valid[1], t1: Infinity },
      { ...valid[2], a: { ...action, n: 0 } },
      { ...valid[2], a: { ...action, eff: 900 } },
      { ...valid[2], a: { ...action, eff: 20_000 } },
      { ...valid[2], a: { ...action, to: -1 } },
      { ...valid[2], a: { ...action, to: undefined } },
      { ...valid[2], a: { ...action, kind: 'rewind' } },
      { ...valid[2], a: { ...action, r: 'admin' } },
      { ...valid[2], a: { ...action, by: 'a'.repeat(40) } },
      { ...valid[2], a: { ...action, kind: 'hold', why: 'bored' } },
      { ...valid[2], a: { ...action, kind: 'release' } },
      { ...valid[3], why: 'tired' },
      { ...valid[3], seq: 1.5 },
      { ...valid[4], snap: { st: { ...state, ver: -1 }, since: 0 } },
      { ...valid[4], snap: { st: { ...state, hold: { why: 'seek' } }, since: 0 } },
      { ...valid[4], cause: 'whim' },
      { ...valid[5], snap: null },
      JSON.parse('{"v":1,"t":"sync","k":"action","a":{"__proto__":{"x":1}}}'),
    ];
    for (const b of bad) expect(parseSyncMessage(b)).toBeNull();
    const hostile = { v: 1, t: 'sync', get k(): string { throw new Error('boom'); } };
    expect(parseSyncMessage(hostile)).toBeNull();
  });

  it('survives random junk', () => {
    const r = rng(5);
    const pick = (): unknown => {
      const x = r();
      if (x < 0.2) return r() * 1e6 - 5e5;
      if (x < 0.3) return null;
      if (x < 0.4) return 'x'.repeat(Math.floor(r() * 50));
      if (x < 0.5) return [1, 2];
      if (x < 0.6) return true;
      return { a: r(), n: Math.floor(r() * 10) };
    };
    for (let i = 0; i < 2000; i++) {
      const m: Record<string, unknown> = JSON.parse(JSON.stringify(valid[Math.floor(r() * valid.length)]));
      const keys = Object.keys(m);
      m[keys[Math.floor(r() * keys.length)]] = pick();
      expect(() => parseSyncMessage(m)).not.toThrow();
    }
  });

  it('plugs into the room as an extension type', () => {
    expect(parseControl(JSON.stringify(valid[2]), SYNC_EXTENSIONS).kind).toBe('ext');
    expect(parseControl(JSON.stringify({ ...valid[2], a: null }), SYNC_EXTENSIONS).kind).toBe('drop');
  });
});
