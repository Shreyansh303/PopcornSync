import { describe, expect, it } from 'vitest';
import { movieKey } from './files.ts';
import { PAGE_BYTES, parseSubsWire, toBase64 } from './messages.ts';
import { ARRIVED_BROKEN, LOST, MAX_ATTEMPTS, SubsSession } from './session.ts';
import { bigSrt, srt, world } from './world.ts';

const HELLO = srt([1, 3, 'Hello'], [10, 12, '<i>Bye</i>']);
const AUTRE = srt([1, 3, 'Bonjour']);
const MOVIE_A = movieKey('a.mkv', 1);
const MOVIE_B = movieKey('b.mkv', 2);
type W = ReturnType<typeof world>;
type Side = ReturnType<W['side']>;

async function pair() {
  const w = world();
  const host = w.side('host');
  const viewer = w.side('viewer');
  await w.linked(host, viewer);
  return { ...w, host, viewer };
}
const text = (s: Side, t: number) => s.subs.cuesAt(t).map((c) => c.spans.map((x) => x.text).join('')).join('|');
/** What both must agree on. */
const same = (a: Side, b: Side) => {
  const of = (s: Side) => {
    const v = s.subs.view();
    return { id: v.file?.id ?? null, offset: v.offsetMs, ready: v.file?.ready ?? null };
  };
  expect(of(a)).toEqual(of(b));
};

describe('sharing', () => {
  it('a file added on either side shows on both, with a note over there', async () => {
    const { clock, host, viewer } = await pair();
    await host.subs.add('Film.en.srt', HELLO);
    await clock.run(2000);
    same(host, viewer);
    expect([text(host, 2), text(viewer, 2), text(viewer, 11), text(viewer, 5)]).toEqual(['Hello', 'Hello', 'Bye', '']);
    expect(viewer.subs.view().file).toMatchObject({ name: 'Film.en.srt', language: 'en', from: 'peer', ready: true, cues: 2 });
    expect(host.notes).toEqual([{ who: 'you', kind: 'added', language: 'en' }]);
    expect(viewer.notes).toEqual([{ who: 'peer', kind: 'added', language: 'en' }]);
    await viewer.subs.add('Film.fr.srt', AUTRE);
    await clock.run(2000);
    same(host, viewer);
    expect(text(host, 2)).toBe('Bonjour');
    expect(host.notes.at(-1)).toEqual({ who: 'peer', kind: 'added', language: 'fr', instead: true });
  });

  it('timing and removal apply to both; positive is later', async () => {
    const { clock, host, viewer } = await pair();
    await host.subs.add('a.srt', HELLO);
    await clock.run(2000);
    viewer.subs.nudge(500);
    await clock.run(1000);
    same(host, viewer);
    expect(host.subs.view().offsetMs).toBe(500);
    expect([text(host, 1.4), text(host, 1.5), text(host, 3.4), text(host, 3.5)]).toEqual(['', 'Hello', 'Hello', '']);
    host.subs.nudge(-600);
    await clock.run(1000);
    expect([viewer.subs.view().offsetMs, text(viewer, 0.9)]).toEqual([-100, 'Hello']);
    host.subs.resetTiming();
    await clock.run(1000);
    expect(viewer.subs.view().offsetMs).toBe(0);
    expect(viewer.notes.slice(-2)).toEqual([{ who: 'peer', kind: 'timing', ms: -600 }, { who: 'peer', kind: 'reset' }]);
    viewer.subs.remove();
    await clock.run(1000);
    same(host, viewer);
    expect([host.subs.view().file, text(host, 2)]).toEqual([null, '']);
    expect(host.notes.at(-1)).toEqual({ who: 'peer', kind: 'removed' });
  });

  it('quick steps go out as one change, 400 ms after the last', async () => {
    const { clock, host, viewer } = await pair();
    await host.subs.add('a.srt', HELLO);
    await clock.run(2000);
    const sent = host.subs.stats().statesSent;
    const before = viewer.notes.length;
    for (let i = 0; i < 5; i++) {
      host.subs.nudge(100);
      await clock.run(250);
    }
    expect([host.subs.view().offsetMs, viewer.subs.view().offsetMs]).toEqual([500, 0]);
    await clock.run(600);
    expect(viewer.subs.view().offsetMs).toBe(500);
    expect(host.subs.stats().statesSent).toBe(sent + 1);
    expect(viewer.notes.slice(before)).toEqual([{ who: 'peer', kind: 'timing', ms: 500 }]);
  });

  it('a key held: nothing goes out until it is up', async () => {
    const { clock, host, viewer } = await pair();
    await host.subs.add('a.srt', HELLO);
    await clock.run(2000);
    const sent = host.subs.stats().statesSent;
    for (let i = 0; i < 3; i++) {
      host.subs.holdTiming();
      host.subs.nudge(100);
      await clock.run(600);
    }
    expect([host.subs.view().offsetMs, viewer.subs.view().offsetMs]).toEqual([300, 0]);
    host.subs.releaseTiming();
    await clock.run(1000);
    expect([viewer.subs.view().offsetMs, host.subs.stats().statesSent]).toEqual([300, sent + 1]);
  });

  it('a large file goes over in pages that leave other messages through', async () => {
    const { clock, host, viewer } = await pair();
    const file = bigSrt(3000);
    await host.subs.add('a.srt', file);
    await clock.run(200);
    const v = viewer.subs.view().file!;
    expect([v.ready, v.cues]).toEqual([false, 0]);
    expect(v.received).toBeGreaterThan(0);
    await clock.run(60_000);
    same(host, viewer);
    expect(viewer.subs.view().file!.cues).toBe(3000);
    const pages = Math.ceil(file.length / PAGE_BYTES);
    expect([host.subs.stats().pagesSent, viewer.subs.stats().pagesReceived, viewer.subs.stats().rejected]).toEqual([pages, pages, 0]);
    expect(JSON.stringify({ v: 1, t: 'subs', k: 'page', id: 'a'.repeat(64), from: 5_000_000, data: toBase64(file.subarray(0, PAGE_BYTES)) }).length).toBeLessThan(16 * 1024);
  });

  it('a drop mid-transfer: it carries on from where it was', async () => {
    const { clock, host, viewer, cut, linked } = await pair();
    const file = bigSrt(3000);
    await host.subs.add('a.srt', file);
    await clock.run(500);
    const got = viewer.subs.view().file!.received;
    expect(got).toBeGreaterThan(0);
    expect(got).toBeLessThan(file.length);
    await cut(host, viewer);
    await linked(host, viewer);
    await clock.run(60_000);
    same(host, viewer);
    expect(viewer.subs.view().file!.ready).toBe(true);
    // Nothing fetched twice: at most the one page that was on its way.
    expect(host.subs.stats().pagesSent).toBeLessThanOrEqual(Math.ceil(file.length / PAGE_BYTES) + 1);
  });

  it('both adding different files at once: both end with the same one', async () => {
    const { clock, host, viewer } = await pair();
    await Promise.all([host.subs.add('h.srt', HELLO), viewer.subs.add('v.srt', AUTRE)]);
    await clock.run(3000);
    same(host, viewer);
    expect(host.subs.view().file!.ready).toBe(true);
    expect(['Hello', 'Bonjour']).toContain(text(host, 2));
    expect(text(viewer, 2)).toBe(text(host, 2));
    host.subs.nudge(100);
    viewer.subs.nudge(-100);
    await clock.run(2000);
    same(host, viewer);
    expect(Math.abs(host.subs.view().offsetMs)).toBe(100);
  });

  it('changes made apart: the later one wins on both', async () => {
    const { clock, host, viewer, cut, linked } = await pair();
    await host.subs.add('a.srt', HELLO);
    await clock.run(2000);
    await cut(host, viewer);
    viewer.subs.nudge(300);
    await clock.run(1000);
    host.subs.nudge(-200);
    await host.subs.add('b.srt', AUTRE);
    await clock.run(1000);
    viewer.subs.remove();
    await linked(host, viewer);
    await clock.run(3000);
    same(host, viewer);
    expect(host.subs.view().file).toBeNull();
  });

  it('made apart, one later change beats several earlier ones', async () => {
    const { clock, host, viewer, cut, linked } = await pair();
    await host.subs.add('a.srt', HELLO);
    await clock.run(2000);
    await cut(host, viewer);
    for (const step of [100, 100, 100]) {
      viewer.subs.nudge(step);
      await clock.run(100);
    }
    await clock.run(1000);
    host.subs.nudge(-200);
    await linked(host, viewer);
    await clock.run(3000);
    same(host, viewer);
    expect(host.subs.view().offsetMs).toBe(-200);
  });

  it('another file starts at its own timing', async () => {
    const { clock, host, viewer } = await pair();
    await host.subs.add('a.srt', HELLO);
    host.subs.nudge(700);
    await clock.run(2000);
    await viewer.subs.add('b.srt', AUTRE);
    await clock.run(2000);
    same(host, viewer);
    expect([host.subs.view().offsetMs, text(host, 1)]).toEqual([0, 'Bonjour']);
  });

  it('the host lost the file and the viewer never had it all: the one beside the movie takes over', async () => {
    const { clock, side, leave, linked, host, viewer, cut } = await pair();
    await host.subs.add('big.srt', bigSrt(3000));
    await clock.run(400);
    expect(viewer.subs.view().file!.ready).toBe(false);
    await cut(host, viewer);
    leave(host);
    const host2 = side('host');
    host2.subs.setMovie(MOVIE_A);
    await host2.subs.found('a.srt', HELLO); // before the link is up
    await linked(host2, viewer);
    await clock.run(5000);
    same(host2, viewer);
    expect(text(viewer, 2)).toBe('Hello');
  });

  it('a late join and a reload of either side get the state and the file', async () => {
    const { clock, side, leave, linked } = world();
    let host = side('host');
    host.subs.setMovie(MOVIE_A);
    await host.subs.found('a.en.srt', HELLO);
    host.subs.nudge(200);
    await clock.run(5000);
    let viewer = side('viewer');
    await linked(host, viewer);
    await clock.run(2000);
    same(host, viewer);
    expect([text(viewer, 2), viewer.subs.view().offsetMs, viewer.notes]).toEqual(['Hello', 200, []]);
    leave(viewer);
    expect(viewer.subs.view().file).toBeNull();
    await clock.run(1000);
    viewer = side('viewer');
    await linked(host, viewer);
    await clock.run(2000);
    same(host, viewer);
    expect(text(viewer, 2)).toBe('Hello');

    // The host reloads: the viewer still holds everything, before and after the host opens the movie.
    leave(host);
    await clock.run(1000);
    host = side('host');
    await linked(host, viewer);
    await clock.run(3000);
    same(host, viewer);
    expect([text(viewer, 2), viewer.subs.view().offsetMs]).toEqual(['Hello', 200]);
    host.subs.setMovie(MOVIE_A);
    await host.subs.found('a.en.srt', HELLO);
    await clock.run(3000);
    same(host, viewer);
    expect([host.subs.view().offsetMs, host.subs.view().file!.found]).toEqual([200, true]);
  });

  it('a file found beside the movie never replaces one chosen by hand, or brings back a removed one', async () => {
    const { clock, side, leave, linked, host, viewer } = await pair();
    host.subs.setMovie(MOVIE_A);
    await host.subs.found('a.srt', HELLO);
    await clock.run(1000);
    await viewer.subs.add('v.srt', AUTRE);
    await clock.run(2000);
    await host.subs.found('a.srt', HELLO);
    await clock.run(1000);
    expect(text(viewer, 2)).toBe('Bonjour');
    viewer.subs.remove();
    await clock.run(1000);
    leave(host);
    const again = side('host');
    again.subs.setMovie(MOVIE_A);
    await again.subs.found('a.srt', HELLO); // before the link is up
    await linked(again, viewer);
    await clock.run(3000);
    same(again, viewer);
    expect(again.subs.view().file).toBeNull();
  });

  it('a new movie on the host clears subtitles and timing for both, also after a split', async () => {
    const { clock, host, viewer, cut, linked } = await pair();
    host.subs.setMovie(MOVIE_A);
    await host.subs.found('a.srt', HELLO);
    host.subs.nudge(300);
    await clock.run(2000);
    host.subs.setMovie(MOVIE_B);
    await clock.run(1000);
    same(host, viewer);
    expect([host.subs.view(), viewer.subs.view()].map((v) => [v.file, v.offsetMs])).toEqual([[null, 0], [null, 0]]);
    await host.subs.add('b.srt', AUTRE);
    await clock.run(2000);
    await cut(host, viewer);
    viewer.subs.nudge(100); // of the movie about to be left
    host.subs.setMovie(MOVIE_A);
    await host.subs.found('a.srt', HELLO);
    await linked(host, viewer);
    await clock.run(3000);
    same(host, viewer);
    expect([text(viewer, 2), viewer.subs.view().offsetMs]).toEqual(['Hello', 0]);
  });

  it('a file found for a movie that is no longer open is dropped', async () => {
    const { clock, host, viewer } = await pair();
    host.subs.setMovie(MOVIE_A);
    host.subs.setMovie(MOVIE_B);
    expect(await host.subs.found('a.srt', HELLO, MOVIE_A)).toBe(false);
    await clock.run(2000);
    expect([host.subs.view().file, viewer.subs.view().file]).toEqual([null, null]);
  });
  it('subtitles picked before joining reach the other side', async () => {
    const { clock, side, linked, now } = world();
    const subs = new SubsSession({ clock, now });
    subs.setMovie(MOVIE_A);
    await subs.found('a.srt', HELLO);
    const viewer = side('viewer');
    await clock.run(2000);
    const host = side('host', subs);
    await linked(host, viewer);
    await clock.run(2000);
    same(host, viewer);
    expect(text(viewer, 2)).toBe('Hello');
  });

  it('both reload mid-transfer: the file beside the movie brings it back', async () => {
    const { clock, side, leave, linked, host, viewer, cut } = await pair();
    host.subs.setMovie(MOVIE_A);
    const file = bigSrt(3000);
    await viewer.subs.add('v.srt', file);
    await clock.run(400); // the host has the register, not the bytes
    expect(host.subs.view().file!.ready).toBe(false);
    await cut(host, viewer);
    leave(viewer); // the only copy is gone
    const viewer2 = side('viewer');
    await linked(host, viewer2);
    await clock.run(3000);
    await host.subs.found('a.srt', HELLO);
    await clock.run(3000);
    same(host, viewer2);
    expect(text(viewer2, 2)).toBe('Hello');
  });

  it('the only copy is gone: both say so, and adding the file again brings it back', async () => {
    const { clock, side, leave, linked, host, viewer, cut } = await pair();
    const file = bigSrt(3000);
    await viewer.subs.add('v.srt', file);
    await clock.run(400);
    expect(host.subs.view().problem).toBeNull(); // on its way
    await cut(host, viewer);
    leave(viewer);
    const viewer2 = side('viewer');
    await linked(host, viewer2);
    await clock.run(5000);
    expect([host.subs.view().problem, viewer2.subs.view().problem]).toEqual([LOST, LOST]);
    await viewer2.subs.add('v.srt', file);
    await clock.run(30_000);
    same(host, viewer2);
    expect([host.subs.view().file!.ready, host.subs.view().problem, viewer2.subs.view().problem]).toEqual([true, null, null]);
  });

  it('a corrupted page: the file is thrown away and asked for again', async () => {
    const { clock, host, viewer } = await pair();
    const real = host.room.send.bind(host.room);
    let spoil = 1;
    host.room.send = (m) => {
      if (m.k === 'page' && spoil-- > 0) return real({ ...m, data: 'A' + (m.data as string).slice(1).replace(/./, 'B') });
      return real(m);
    };
    await host.subs.add('a.srt', bigSrt(1000));
    await clock.run(30_000);
    same(host, viewer);
    expect([viewer.subs.view().file!.ready, viewer.subs.stats().rejected, viewer.subs.view().problem]).toEqual([true, 1, null]);
  });

  it('a file that always arrives broken is given up on, until the next link', async () => {
    const { clock, host, viewer, cut, linked } = await pair();
    const real = host.room.send.bind(host.room);
    host.room.send = (m) => (m.k === 'page' ? real({ ...m, data: toBase64(new Uint8Array(atob(m.data as string).length)) }) : real(m));
    await host.subs.add('a.srt', HELLO);
    await clock.run(120_000);
    expect(viewer.subs.stats().rejected).toBe(MAX_ATTEMPTS);
    expect(host.subs.stats().pagesSent).toBe(MAX_ATTEMPTS);
    expect([viewer.subs.view().problem, viewer.subs.view().file!.ready]).toEqual([ARRIVED_BROKEN, false]);
    host.room.send = real;
    // As the message says: add the file again.
    await host.subs.add('a.srt', HELLO);
    await clock.run(3000);
    expect([viewer.subs.view().problem, viewer.subs.view().file!.ready]).toEqual([null, true]);
    await cut(host, viewer);
    await linked(host, viewer);
    await clock.run(3000);
    same(host, viewer);
    expect(viewer.subs.view().problem).toBeNull();
  });

  it('a lost page or a refused send is asked for again', async () => {
    const { clock, host, viewer } = await pair();
    const real = host.room.send.bind(host.room);
    let drop = 1;
    host.room.send = (m) => (m.k === 'page' && drop-- > 0 ? true : real(m));
    await host.subs.add('a.srt', HELLO);
    await clock.run(20_000);
    same(host, viewer);
    host.room.send = () => false;
    host.subs.nudge(100);
    await clock.run(1000);
    host.room.send = real;
    await clock.run(5000);
    expect(viewer.subs.view().offsetMs).toBe(100);
  });

  it('a bad file is refused with words and changes nothing', async () => {
    const { clock, host, viewer } = await pair();
    await host.subs.add('a.srt', HELLO);
    await clock.run(2000);
    expect(await host.subs.add('b.srt', new TextEncoder().encode('nothing here'))).toBe(false);
    expect(host.subs.view().problem).toMatch(/No subtitles could be read/);
    await clock.run(1000);
    expect(text(viewer, 2)).toBe('Hello');
  });

  it('ignores malformed messages', async () => {
    const { clock, host, viewer } = await pair();
    const id = 'a'.repeat(64);
    const reg = { rev: 5, by: 'c'.repeat(16), id, name: 'x', language: null, size: 1, from: 'viewer' };
    const state = { t: 'subs', k: 'state', movie: null, file: reg, time: null, have: true, need: false };
    expect(parseSubsWire(state)).not.toBeNull();
    const bad = [
      { ...state, movie: 'x' }, { ...state, file: { ...reg, size: 6 * 1024 * 1024 } }, { ...state, file: { ...reg, id: 'short' } },
      { ...state, file: { ...reg, rev: -1 } }, { ...state, file: { ...reg, name: 'a\nb' } }, { ...state, file: { ...reg, language: '<b>' } },
      { ...state, time: { rev: 1, by: reg.by, ms: 1e12, of: id, reset: false, from: 'host' } }, { ...state, have: 1 }, { ...state, file: undefined },
      { t: 'subs', k: 'get', id, from: -1 }, { t: 'subs', k: 'page', id, from: 0, data: '!!!!' }, { t: 'subs', k: 'page', id, from: 0, data: 'A'.repeat(12004) },
      { t: 'subs', k: 'nope' }, null, 'text',
    ];
    for (const m of bad) expect(parseSubsWire(m), JSON.stringify(m)?.slice(0, 80)).toBeNull();
    // Unasked-for pages and requests for unknown files do nothing.
    host.room.send({ t: 'subs', k: 'page', id, from: 0, data: 'AAAA' });
    host.room.send({ t: 'subs', k: 'get', id, from: 0 });
    await clock.run(1000);
    expect([viewer.subs.view().file, viewer.subs.stats().pagesReceived]).toEqual([null, 0]);
  });
});
