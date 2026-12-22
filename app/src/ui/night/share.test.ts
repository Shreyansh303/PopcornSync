import { describe, expect, it } from 'vitest';
import { Emitter } from '../../net/channel.ts';
import { FakeClock } from '../../net/fakeClock.ts';
import type { RoomEvents } from '../../net/room.ts';
import { parseNightWire, type NightState, type Seat } from './messages.ts';
import { NightShare, type NightRoom } from './share.ts';
import { cleanTitle } from './movie.ts';

/** Two rooms joined by a wire with a delay; cutting loses what is on the way. */
function wire(clock: FakeClock, rand: () => number) {
  let linked = false;
  let era = 0;
  const ends = [0, 1].map(() => ({ events: new Emitter<RoomEvents>() }));
  const room = (i: number): NightRoom => ({
    events: ends[i]!.events,
    get linked() {
      return linked;
    },
    send: (m) => {
      if (!linked) return false;
      const at = era;
      const json = JSON.stringify(m);
      // In order, as on a data channel.
      const due = Math.max(clock.now() + 10 + rand() * 200, last[i]!);
      last[i] = due;
      clock.setTimeout(() => {
        if (at === era) ends[1 - i]!.events.emit('message', JSON.parse(json));
      }, due - clock.now());
      return true;
    },
  });
  const last = [0, 0];
  return {
    ends,
    room,
    set: (on: boolean) => {
      if (on === linked) return;
      linked = on;
      era++;
      for (const e of ends) e.events.emit(on ? 'link-restored' : 'link-lost', undefined as never);
    },
  };
}

function random(seed: number): () => number {
  let x = seed * 2654435761 + 1;
  return () => {
    x = (Math.imul(x ^ (x >>> 15), 2246822519) + 1) >>> 0;
    return x / 2 ** 32;
  };
}

const HOUR = 3_600_000;
const id = (n: number) => n.toString(16).padStart(16, '0');
const movie = (n: number) => ({ key: n.toString(16).padStart(32, '0'), title: `Film ${n}`, durationSec: 100, width: 1920, height: 1080, frameRate: 24, bitrate: 1e6, hdr: false, channels: 2, videoCodec: 'hvc1', audioCodec: 'ec-3' });

function act(share: NightShare, seat: Seat, rand: () => number): void {
  const pick = Math.floor(rand() * 3);
  const show = share.state.show;
  if (pick === 0 || !show) share.put('show', { id: id(Math.floor(rand() * 1e9)), host: rand() < 0.5 ? 'maker' : 'joiner', movie: rand() < 0.7 ? movie(Math.floor(rand() * 9)) : null, open: rand() < 0.5 ? '' : id(Math.floor(rand() * 1e9)) });
  else if (pick === 1) share.put('stage', { stage: (['lobby', 'starting', 'watching', 'ended'] as const)[Math.floor(rand() * 4)]!, of: show.id, starter: seat });
  else share.put(seat, { of: show.id, ready: rand() < 0.5, can: rand() < 0.5 ? null : rand() < 0.5, pos: rand() < 0.5 ? null : rand() * 100, playing: rand() < 0.5 ? null : rand() < 0.5, testing: rand() < 0.5, speed: rand() < 0.5 ? null : rand() * 1e7 });
}

describe('shared state', () => {
  it('ends the same on both sides after crossing changes, drops, reloads and clocks hours apart', () => {
    for (let seed = 1; seed <= 300; seed++) {
      const rand = random(seed);
      const clock = new FakeClock();
      const w = wire(clock, rand);
      const skew = [(rand() - 0.5) * 10 * HOUR, (rand() - 0.5) * 10 * HOUR];
      const make = (i: number) => new NightShare(w.room(i), () => {}, { clock, now: () => 1_700_000_000_000 + skew[i]! + clock.now() });
      const shares = [make(0), make(1)];
      for (let step = 0; step < 60; step++) {
        const r = rand();
        const i = rand() < 0.5 ? 0 : 1;
        if (r < 0.1) w.set(false);
        else if (r < 0.3) w.set(true);
        else if (r < 0.35) {
          shares[i]!.dispose(); // a reload: the page forgets everything
          shares[i] = make(i);
        } else act(shares[i]!, i ? 'joiner' : 'maker', rand);
        clock.advance(rand() * 150);
      }
      w.set(false);
      w.set(true);
      clock.advance(10_000);
      expect(shares[1]!.state, `seed ${seed}`).toEqual(shares[0]!.state);
      for (const s of shares) s.dispose();
      clock.advance(10_000);
      expect(clock.pending).toBe(0);
    }
  });

  it('drops hostile messages and keeps what it had', () => {
    const clock = new FakeClock();
    const w = wire(clock, () => 0);
    const share = new NightShare(w.room(0), () => {}, { clock });
    share.put('show', { id: id(1), host: 'maker', movie: movie(1), open: '' });
    const good = share.state as NightState;
    const full = { t: 'night', k: 'state', need: false, ...good };
    expect(parseNightWire(full)).not.toBeNull();
    const started = { rev: 1, by: id(2), stage: 'starting', of: id(1), starter: 'maker', from: 3792.5 };
    expect(parseNightWire({ ...full, show: { ...good.show, resume: 3792.5 }, stage: started })).toMatchObject({ show: { resume: 3792.5 }, stage: { from: 3792.5 } });
    expect(parseNightWire({ ...full, stage: { ...started, from: undefined } })!.stage).not.toHaveProperty('from');
    const show = good.show!;
    const side = { rev: 9e15, by: id(2), of: id(1), ready: true, can: true, pos: 0, playing: true, testing: false, speed: 0 };
    const bad: unknown[] = [
      null, 7, [], 'night', { t: 'night' },
      { ...full, k: 'other' }, { ...full, need: 1 }, { ...full, show: {} }, { ...full, stage: undefined },
      { ...full, show: { ...show, rev: Infinity } }, { ...full, show: { ...show, rev: 1.5 } }, { ...full, show: { ...show, by: 'x' } },
      { ...full, show: { ...show, host: 'admin' } }, { ...full, show: { ...show, open: 'x' } }, { ...full, show: { ...show, movie: {} } },
      { ...full, show: { ...show, movie: { ...show.movie, title: 'x'.repeat(121) } } },
      { ...full, show: { ...show, movie: { ...show.movie, title: 'a\nb' } } },
      { ...full, show: { ...show, movie: { ...show.movie, width: -1 } } },
      { ...full, show: { ...show, movie: { ...show.movie, key: 'C:\\film.mkv' } } },
      { ...full, stage: { rev: 1, by: id(2), stage: 'gone', of: id(1), starter: 'maker' } },
      { ...full, show: { ...show, resume: -1 } }, { ...full, show: { ...show, resume: '60' } }, { ...full, show: { ...show, resume: null } },
      { ...full, stage: { ...started, from: 1e7 } }, { ...full, stage: { ...started, from: null } },
      { ...full, maker: side }, { ...full, maker: { ...side, rev: 5, pos: -1 } }, { ...full, joiner: { ...side, rev: 5, ready: 'yes' } },
    ];
    for (const m of bad) {
      expect(parseNightWire(m), JSON.stringify(m)).toBeNull();
      w.ends[0]!.events.emit('message', { t: 'night', ...(typeof m === 'object' ? (m as object) : {}) } as never);
    }
    expect(share.state.show).toEqual(good.show);
    expect(share.state.maker).toBeNull();
    share.dispose();
  });
});

describe('the title from a file name', () => {
  it.each([
    ['A.Film.2021.2160p.WEB-DL.x265.mkv', 'A Film'],
    ['The_Long_Road (1998) [1080p].mkv', 'The Long Road'],
    ['2001.A.Trip.1968.BluRay.mkv', '2001 A Trip'],
    ['1917.mkv', '1917'],
    ['C:\\Users\\me\\Films\\Home video.mkv', 'Home video'],
    ['/home/me/films/Another.Film.720p.mkv', 'Another Film'],
    ['.mkv', 'Movie'],
  ])('%s', (name, title) => expect(cleanTitle(name)).toBe(title));

  it('is at most 120 characters', () => expect(cleanTitle(`${'a '.repeat(200)}.mkv`).length).toBeLessThanOrEqual(120));
});
