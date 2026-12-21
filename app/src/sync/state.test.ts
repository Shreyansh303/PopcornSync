import { describe, expect, it } from 'vitest';
import { applyAction, compareActions, expectedPosition, foldActions, initialState, stateDigest, type Snapshot, type SyncAction } from './state.ts';
import { rng } from './sim.ts';

const base: Snapshot = { st: initialState(), since: -1e15 };
let n = 0;
const act = (kind: SyncAction['kind'], press: number, extra: Partial<SyncAction> = {}): SyncAction => ({
  by: extra.r === 'viewer' ? 'view0002' : 'host0001',
  r: 'host',
  n: ++n,
  kind,
  press,
  eff: press + 150,
  sys: false,
  ...extra,
});

describe('playback state', () => {
  it('play starts from the paused spot at its effective time; pause stops where the movie is then', () => {
    let s = applyAction(initialState(), act('play', 1000));
    expect(s).toMatchObject({ playing: true, pos: 0, at: 1150 });
    expect(expectedPosition(s, 1000)).toBe(0);
    expect(expectedPosition(s, 3150)).toBeCloseTo(2, 9);
    s = applyAction(s, act('pause', 5000));
    expect(s).toMatchObject({ playing: false, at: 5150 });
    expect(s.pos).toBeCloseTo(4, 9);
    expect(s.ver).toBe(2);
  });

  it('seeking while playing holds both for the refetch; release starts them together', () => {
    let s = applyAction(initialState(), act('play', 0));
    s = applyAction(s, act('seek', 2000, { to: 600 }));
    expect(s).toMatchObject({ playing: true, pos: 600, hold: { why: 'seek' } });
    expect(expectedPosition(s, 9000)).toBe(600);
    s = applyAction(s, act('release', 4000, { sys: true, eff: 4200, cd: false }));
    expect(s).toMatchObject({ hold: null, at: 4200, cd: false });
    expect(expectedPosition(s, 5200)).toBeCloseTo(601, 9);
  });

  it('a hold keeps the holder position; a countdown release can be cut short by play', () => {
    let s = applyAction(initialState(), act('play', 0));
    s = applyAction(s, act('hold', 10_000, { sys: true, eff: 10_000, why: 'buffering', pos: 9.4, r: 'viewer' }));
    expect(s).toMatchObject({ pos: 9.4, hold: { why: 'buffering', who: 'viewer' } });
    s = applyAction(s, act('hold', 10_500, { sys: true, eff: 10_500, why: 'link', pos: 99 }));
    expect(s.pos).toBe(9.4); // already held: stays put
    s = applyAction(s, act('release', 12_000, { sys: true, eff: 14_000, cd: true }));
    expect(s).toMatchObject({ hold: null, at: 14_000, cd: true });
    s = applyAction(s, act('play', 12_500));
    expect(s).toMatchObject({ at: 12_650, cd: false, pos: 9.4 });
  });

  it('ties on press time break by actor id, then counter', () => {
    const a = act('play', 100, { by: 'aaaa1111' });
    const b = act('pause', 100, { by: 'bbbb2222' });
    expect(compareActions(a, b)).toBeLessThan(0);
    expect(compareActions(b, a)).toBeGreaterThan(0);
  });

  it('the fold gives the same state whatever order the actions arrive in', () => {
    const r = rng(42);
    const actions: SyncAction[] = [];
    let t = 1000;
    for (let i = 0; i < 60; i++) {
      t += Math.floor(r() * 800);
      const kinds = ['play', 'pause', 'seek', 'hold', 'release'] as const;
      const kind = kinds[Math.floor(r() * kinds.length)];
      const viewer = r() < 0.5;
      actions.push(
        act(kind, viewer ? t + 3 : t, {
          r: viewer ? 'viewer' : 'host',
          to: kind === 'seek' ? Math.floor(r() * 5000) : undefined,
          why: kind === 'hold' ? 'buffering' : undefined,
          pos: kind === 'hold' ? r() * 100 : undefined,
          cd: kind === 'release' ? r() < 0.5 : undefined,
          sys: kind === 'hold' || kind === 'release',
        }),
      );
    }
    const want = stateDigest(foldActions(base, actions).state);
    for (let k = 0; k < 20; k++) {
      const shuffled = [...actions].sort(() => r() - 0.5);
      expect(stateDigest(foldActions(base, shuffled).state)).toBe(want);
    }
  });
});
