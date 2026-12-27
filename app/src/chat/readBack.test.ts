import { describe, expect, it } from 'vitest';
import { step, view, WheelSteps, type Reading } from './readBack.ts';

const list = (n: number) => Array.from({ length: n }, (_, i) => ({ id: `m${i}`, mine: i % 2 === 0 }));
const mine = (m: { mine: boolean }) => m.mine;
const at = (id: string, from = id): Reading => ({ at: id, from });

describe('reading back', () => {
  it('goes a message at a time, and ends at the newest', () => {
    const all = list(8);
    let r: Reading | null = at('m7');
    r = step(all, r, true);
    expect(r?.at).toBe('m6');
    r = step(all, r!, true);
    expect(r?.at).toBe('m5');
    r = step(all, r!, false);
    expect(r?.at).toBe('m6');
    expect(step(all, r!, false)).toBeNull();
    expect(step(all, at('m0'), true)?.at).toBe('m0');
  });

  it('shows five, and stays where it is when something comes', () => {
    const all = list(8);
    const r = at('m5', 'm7');
    expect(view(all, r, mine)!.shown.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(view(all, r, mine)!.fresh).toBe(0);
    const later = list(12); // m8 and m10 are one's own
    const v = view(later, r, mine)!;
    expect(v.shown.map((m) => m.id)).toEqual(['m1', 'm2', 'm3', 'm4', 'm5']);
    expect(v.fresh).toBe(2);
    expect(view(later, { ...r, at: 'm9' }, mine)!.fresh).toBe(1);
  });

  it('knows the ends', () => {
    expect(view(list(20), at('m4', 'm19'), mine)).toMatchObject({ down: 0, newest: false, part: 0.25 });
    expect(view(list(20), at('m19'), mine)).toMatchObject({ down: 1, newest: true });
    expect(view(list(1), at('m0'), mine)).toMatchObject({ down: 1, newest: true, part: 1 });
  });

  it('is over once its message is deleted', () => {
    expect(view([], at('m3'), mine)).toBeNull();
    expect(step(list(2), at('m3'), true)).toBeNull();
  });
});

describe('the wheel', () => {
  const turn = (w: WheelSteps, deltaY: number, timeStamp: number, wheelDeltaY?: number, deltaMode = 0) => w.push({ deltaY, timeStamp, deltaMode, ...(wheelDeltaY === undefined ? {} : { wheelDeltaY }) });

  it('a notch is one message on every display scale', () => {
    const w = new WheelSteps();
    expect(turn(w, -100, 0, 120)).toBe(-1);
    expect(turn(w, -80, 20, 120)).toBe(-1); // 125%
    expect(turn(w, 66.7, 40, -120)).toBe(1); // 150%
    expect(turn(w, -200, 60, 240)).toBe(-2);
    expect(turn(w, 3, 80, undefined, 1)).toBe(1); // in lines
  });

  it('a trackpad adds up, and begins anew after a rest or the other way', () => {
    const w = new WheelSteps();
    expect([0, 1, 2, 3, 4, 5].map((i) => turn(w, -10, i * 16, 30)).reduce((a, b) => a + b)).toBe(-2);
    expect(turn(w, -20, 100, 60)).toBe(0);
    expect(turn(w, -20, 900, 60)).toBe(0);
    expect(turn(w, 20, 910, -60)).toBe(0);
    expect(turn(w, 20, 920, -60)).toBe(1);
    expect(turn(w, 0, 930)).toBe(0);
  });
});
