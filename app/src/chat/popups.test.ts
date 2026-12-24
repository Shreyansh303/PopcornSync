import { describe, expect, it } from 'vitest';
import { FakeClock } from '../net/fakeClock.ts';
import { chatKeyAction } from './keys.ts';
import { PopupLane, popupMs } from './popups.ts';

describe('PopupLane', () => {
  it('shows for 5 s + 60 ms a character, up to 12 s, then fades for 600 ms', () => {
    expect(popupMs('1234567890')).toBe(5600);
    expect(popupMs('x'.repeat(500))).toBe(12_000);
    const clock = new FakeClock();
    const lane = new PopupLane(clock, () => {});
    lane.add('a', '1234567890');
    clock.advance(5599);
    expect(lane.list()).toEqual([{ id: 'a', fading: false }]);
    clock.advance(1);
    expect(lane.list()).toEqual([{ id: 'a', fading: true }]);
    clock.advance(599);
    expect(lane.list()).toHaveLength(1);
    clock.advance(1);
    expect(lane.list()).toEqual([]);
  });

  it('in a flood shows one a second at most, and always this side’s own', () => {
    const clock = new FakeClock();
    let shown = 0;
    const lane = new PopupLane(clock, () => {});
    for (let i = 0; i < 1200; i++) {
      lane.add(`${i}`, 'spam', true);
      if (lane.list().some((p) => p.id === `${i}`)) shown++;
      clock.advance(100);
    }
    expect(shown).toBeLessThanOrEqual(150);
    lane.add('mine', 'hi');
    expect(lane.list().at(-1)!.id).toBe('mine');
  });

  it('keeps at most three, and hovering holds them all', () => {
    const clock = new FakeClock();
    const lane = new PopupLane(clock, () => {});
    for (const id of ['a', 'b', 'c', 'd']) lane.add(id, 'hi');
    expect(lane.list().map((p) => p.id)).toEqual(['b', 'c', 'd']);
    clock.advance(3000);
    lane.hold(true);
    clock.advance(60_000);
    lane.add('e', 'hi');
    expect(lane.list().map((p) => p.id)).toEqual(['c', 'd', 'e']);
    lane.hold(false);
    clock.advance(popupMs('hi') - 3000 + 600); // the time c and d had left
    expect(lane.list().map((p) => p.id)).toEqual(['e']);
    lane.retain(() => false);
    expect(lane.list()).toEqual([]);
  });
});

describe('chat keys', () => {
  const on = (key: string, tagName?: string, type?: string) => chatKeyAction({ key, target: tagName ? { tagName, type } : null });
  it('T or Enter opens the box, H history, Esc closes; off in text fields', () => {
    expect(on('t', 'BODY')).toBe('open-box');
    expect(on('Enter', 'BODY')).toBe('open-box');
    expect(on('Enter', 'BUTTON')).toBeNull();
    expect(on('H', 'BUTTON')).toBe('toggle-history');
    expect(on('Escape', 'BODY')).toBe('close');
    expect(on('t', 'INPUT', 'range')).toBe('open-box');
    for (const key of ['t', 'h', 'Enter', 'Escape']) {
      expect(on(key, 'INPUT', 'text')).toBeNull();
      expect(on(key, 'TEXTAREA')).toBeNull();
    }
    expect(chatKeyAction({ key: 't', ctrlKey: true })).toBeNull();
  });
});
