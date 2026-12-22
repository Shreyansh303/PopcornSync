import { describe, expect, it } from 'vitest';
import { absStats, createAssertions, distinct, echoVerdict, firstAfter, growth, levelDb, pct, spread, spreadStats, toCsv, voiceTotals } from '../../scripts/watch-stats.mjs';

describe('watch check helpers', () => {
  it('computes gap statistics on absolute values', () => {
    const s = absStats([-10, 2, 4, -6, 100, Number.NaN]);
    expect(s).toEqual({ samples: 5, p50Ms: 6, p95Ms: 100, maxMs: 100 });
    expect(absStats([])).toEqual({ samples: 0, p50Ms: null, p95Ms: null, maxMs: null });
    expect(pct([], 0.5)).toBeNull();
  });

  it('writes CSV with quoting and blanks', () => {
    const csv = toCsv(['a', 'b', 'c'], [{ a: 1, b: 'x,y', c: null }, { a: 2.5, b: 'say "hi"', c: Number.NaN }]);
    expect(csv).toBe('a,b,c\n1,"x,y",\n2.5,"say ""hi""",\n');
  });

  it('measures growth between the first and the last third, ignoring the start', () => {
    const flat = Array.from({ length: 60 }, (_, i) => (i < 5 ? 10 : 100));
    expect(growth(flat)).toBe(0);
    const rising = Array.from({ length: 60 }, (_, i) => 100 + i);
    expect(growth(rising)!).toBeGreaterThan(30);
    expect(growth([1, 2, 3])).toBeNull();
  });

  it('finds the first matching event and the spread of times', () => {
    const ev = [{ t: 1, moving: false }, { t: 5, moving: true }, { t: 9, moving: true }];
    expect(firstAfter(ev, 2, (e) => e.moving)).toBe(5);
    expect(firstAfter(ev, 6, (e) => !e.moving)).toBeNull();
    expect(spread([100, 340, 250])).toBe(240);
    expect(spread([100, null])).toBeNull();
    expect(distinct([{ p: 'a' }, { p: 'a' }, { p: 'b' }, { p: 'a' }], 'p')).toEqual(['a', 'b', 'a']);
  });

  it('collects assertions', () => {
    const a = createAssertions();
    a.check('one', true);
    a.check('two', false, 'because');
    expect(a.failed()).toEqual([{ name: 'two', ok: false, detail: 'because' }]);
  });

  it('totals voice loss and concealment over intervals, weighted by packets', () => {
    expect(voiceTotals([{ packets: 90, lossPct: 10, concealPct: 4 }, { packets: 100, lossPct: 0, concealPct: 0 }, null])).toEqual({ packets: 190, lossPct: 5, concealPct: 1.9 });
    expect(voiceTotals([{ packets: 0, lossPct: null, concealPct: null }])).toEqual({ packets: 0, lossPct: null, concealPct: null });
    expect(spreadStats([3, null, 1, 2])).toEqual({ p50: 2, p95: 3, max: 3 });
  });

  it('turns levels into dB and judges the echo', () => {
    expect(levelDb([0.1, 0.1])).toEqual({ samples: 2, meanDb: -20, p95Db: -20 });
    expect(levelDb([0]).meanDb).toBe(-127);
    expect(levelDb([]).meanDb).toBeNull();
    expect(echoVerdict({ floor: -60, on: -57, off: -25 })).toMatchObject({ verdict: 'pass', removedDb: 32, aboveFloorDb: 3 });
    expect(echoVerdict({ floor: -60, on: -45, off: -25 }).verdict).toBe('partial');
    expect(echoVerdict({ floor: -60, on: -30, off: -25 }).verdict).toBe('fail');
    expect(echoVerdict({ floor: -60, on: -59, off: -55 }).verdict).toBe('inconclusive');
    expect(echoVerdict({ floor: null, on: -59, off: -25 }).verdict).toBe('inconclusive');
  });
});
