import { describe, expect, it } from 'vitest';
import { Emitter } from '../net/channel.ts';
import { FakeClock } from '../net/fakeClock.ts';
import type { RoomEvents } from '../net/room.ts';
import { parseReact, Reactions } from './reactions.ts';

function pair() {
  const clock = new FakeClock();
  const [a, b] = [new Emitter<RoomEvents>(), new Emitter<RoomEvents>()];
  let linked = true;
  const side = (events: Emitter<RoomEvents>, other: Emitter<RoomEvents>) => {
    const r = new Reactions({ events, send: (m) => linked && (other.emit('message', m as RoomEvents['message']), true) }, clock);
    const seen: string[] = [];
    r.events.on('react', ({ which, mine }) => seen.push(`${mine ? 'me' : 'them'}${which}`));
    return { r, seen };
  };
  return { clock, ann: side(a, b), bo: side(b, a), toBo: b, cut: () => (linked = false) };
}

describe('reactions', () => {
  it('takes only what it knows', () => {
    expect([0, 5].map((e) => parseReact({ t: 'react', e }))).toEqual([0, 5]);
    for (const bad of [null, {}, { t: 'react' }, { t: 'react', e: 6 }, { t: 'react', e: -1 }, { t: 'react', e: 1.5 }, { t: 'react', e: '1' }, { t: 'chat', e: 1 }]) expect(parseReact(bad)).toBeNull();
  });

  it('shows on both sides at once, and nowhere without a link', () => {
    const w = pair();
    w.ann.r.send(4);
    expect([w.ann.seen, w.bo.seen]).toEqual([['me4'], ['them4']]);
    w.cut();
    w.clock.advance(1000);
    w.ann.r.send(4);
    expect([w.ann.seen, w.bo.seen]).toEqual([['me4'], ['them4']]);
  });

  it('a held key gives a steady stream, and a flood is cut off', () => {
    const w = pair();
    for (let i = 0; i < 30; i++) {
      w.ann.r.send(0, i > 0);
      w.clock.advance(33);
    }
    expect(w.ann.seen.length).toBeGreaterThan(6);
    expect(w.ann.seen.length).toBeLessThan(10);
    expect(w.bo.seen).toHaveLength(w.ann.seen.length);
    w.clock.advance(2000);
    const before = w.bo.seen.length;
    for (let i = 0; i < 100; i++) w.toBo.emit('message', { t: 'react', e: 1 } as unknown as RoomEvents['message']);
    expect(w.bo.seen.length - before).toBe(20);
  });
});
