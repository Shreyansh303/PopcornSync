import { describe, expect, it } from 'vitest';
import { COUNTDOWN_MS } from './engine.ts';
import { HOUR, movieFile, nightWorld, playing, position } from './world.ts';

describe('the lobby', () => {
  it('a movie chosen by the host shows on both, with its title and never its file name', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner', -3 * HOUR);
    await w.together(a, b);
    expect([a.s.role, b.s.role]).toEqual(['host', 'viewer']);
    expect(a.s.start.waiting).toBe('movie');
    await a.night.open(movieFile('D:\\films\\A.Film.2021.2160p.WEB-DL.mkv'));
    await w.until('movie', () => b.s.movie !== null);
    expect(b.s.movie!.title).toBe('A Film');
    expect(JSON.stringify(b.s)).not.toContain('WEB-DL');
    await w.until('checked and measured', () => a.s.canPlay.them === true && a.s.speed.measured !== null);
    expect(a.s.start).toEqual({ allowed: false, waiting: 'ready' });
    expect(a.s.speed).toMatchObject({ slow: false, warn: false, need: 2.5e6 });
    b.night.setReady(true);
    await w.until('allowed', () => a.s.start.allowed && b.s.start.allowed);
    expect(a.s.ready).toEqual({ you: false, them: true });
    expect(b.s.ready).toEqual({ you: true, them: false });
    b.night.setReady(false);
    await w.until('not ready', () => !a.s.start.allowed);
  });

  it('changing the movie clears readiness, and backToLobby does too', async () => {
    const w = nightWorld();
    const a = w.open('maker', 5 * HOUR);
    const b = w.open('joiner');
    await w.ready(a, b);
    await a.night.open(movieFile('Another.mkv', 2000));
    await w.until('new movie', () => b.s.movie?.title === 'Another');
    expect(b.s.ready.you).toBe(false);
    b.night.setReady(true);
    await w.until('ready', () => a.s.start.allowed);
    a.night.backToLobby();
    await w.until('cleared', () => !b.s.ready.you && !a.s.start.allowed);
    expect(a.night.parts().video).toBeNull();
    expect(b.s.movie?.title).toBe('Another');
  });

  it('either person can take over the hosting, both ways', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.ready(a, b);
    await b.night.open(movieFile('Theirs.mkv'));
    await w.until('swapped', () => a.s.role === 'viewer' && b.s.role === 'host');
    expect(a.stand.live.size).toBe(0); // the old host's player and stream are gone
    await w.until('their movie', () => a.s.movie?.title === 'Theirs' && a.s.canPlay.you === true);
    await w.until('asks for ready', () => b.s.start.waiting === 'ready');
    await a.night.open(movieFile('Mine.mkv'));
    await w.until('back', () => a.s.role === 'host' && b.s.role === 'viewer' && b.s.movie?.title === 'Mine');
    expect(b.stand.live.size).toBe(0);
  });

  it('a failed file, or a question about two, goes away when the other person takes over', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.together(a, b);
    a.stand.unplayable = true;
    await a.night.open(movieFile('Broken.mkv'));
    expect(a.s.failure?.fileName).toBe('Broken.mkv');
    await b.night.open(movieFile('Theirs.mkv'));
    await w.until('their movie', () => a.s.movie?.title === 'Theirs');
    expect(a.s.failure).toBeNull();
    const two = ['One.mkv', 'Two.mkv'].map((name) => ({ name, dir: '', file: new File(['x'], name) }));
    await a.night.chooseFiles(two);
    expect(a.s.choices).toEqual(['One.mkv', 'Two.mkv']);
    await b.night.open(movieFile('Another.mkv', 2000));
    await w.until('another', () => a.s.movie?.title === 'Another');
    expect(a.s.choices).toBeNull();
    a.night.setReady(true);
    await w.until('ready', () => b.s.start.allowed);
  });

  it('starts although the state from before a reload has a higher count than the file chosen since', async () => {
    const w = nightWorld();
    const a = w.open('maker', 5 * HOUR);
    const b = w.open('joiner');
    await w.ready(a, b);
    a.close();
    await w.until('gone', () => !b.s.linked);
    const again = w.open('maker'); // the clock was put right
    await again.night.open(movieFile());
    await w.together(again, b);
    await w.until('same movie', () => b.s.movie !== null && b.s.canPlay.you === true && again.s.movie !== null);
    b.night.setReady(true);
    await w.until('allowed', () => again.s.start.allowed);
    again.night.start();
    await w.until('both playing', () => playing(again) && playing(b), 20_000);
  });

  it('warns about a slow link until told to stream anyway, and measures once a movie', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    b.stand.speed = 1e6;
    await w.together(a, b);
    await a.night.open(movieFile());
    await w.until('warned', () => a.s.speed.warn);
    expect(b.s.speed).toMatchObject({ slow: true, warn: false });
    a.night.streamAnyway();
    expect(a.s.speed.warn).toBe(false);
    await w.clock.run(10_000);
    expect(b.stand.tests).toBe(1);
  });

  it('says when the other laptop cannot play it', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    b.stand.canPlay = false;
    await w.together(a, b);
    await a.night.open(movieFile());
    await w.until('cant', () => a.s.canPlay.them === false);
    expect(a.s.start.waiting).toBe('cant');
    b.night.setReady(true);
    await w.clock.run(1000);
    a.night.start();
    await w.clock.run(1000);
    expect(a.s.stage).toBe('lobby');
  });

  it('keeps the choice through a drop and through the viewer reloading; a ready press is asked again', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    let b = w.open('joiner');
    await w.ready(a, b);
    w.hub.cutAll();
    await w.until('cut', () => !a.s.linked);
    expect(a.s.start.allowed).toBe(false);
    await w.together(a, b);
    await w.until('same again', () => a.s.start.allowed);
    b.close();
    b = w.open('joiner');
    await w.together(a, b);
    await w.until('checked', () => b.s.canPlay.you === true);
    expect(b.s.movie?.title).toBe('A Film');
    expect(b.s.ready.you).toBe(false);
    await w.until('cleared on the host', () => !a.s.ready.them);
  });

  it('asks a reloaded viewer’s Chrome again whether it plays', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    let b = w.open('joiner');
    await w.ready(a, b);
    b.close();
    b.stand.canPlay = false;
    b = w.open('joiner', 0, b.stand);
    await w.together(a, b);
    await w.until('the new answer', () => a.s.canPlay.them === false);
  });

  it('a host who reloads in the lobby has to choose again', async () => {
    const w = nightWorld();
    let a = w.open('maker');
    const b = w.open('joiner');
    await w.ready(a, b);
    a.close(false);
    a = w.open('maker');
    await w.together(a, b);
    await w.until('cleared', () => a.s.movie === null && b.s.movie === null);
    expect(a.s.role).toBe('host');
  });
});

describe('Start and watching', () => {
  it('counts down on both and plays from the beginning, once, when both press', async () => {
    const w = nightWorld();
    const a = w.open('maker', 2 * HOUR);
    const b = w.open('joiner', -2 * HOUR);
    await w.ready(a, b);
    let countdowns = 0;
    let last = a.s.stage;
    a.night.subscribe(() => {
      if (a.s.stage === 'countdown' && last !== 'countdown') countdowns++;
      last = a.s.stage;
    });
    a.night.start();
    b.night.start(); // crossing
    expect(a.s.countdown).toBe(3);
    expect(a.s.startedBy).toBe('you');
    await w.clock.run(COUNTDOWN_MS - 500);
    expect([playing(a), playing(b)]).toEqual([false, false]);
    await w.until('playing', () => playing(a) && playing(b), 10_000);
    expect(position(a)).toBeLessThan(2);
    await w.clock.run(10_000);
    expect(Math.abs(position(a) - position(b))).toBeLessThan(0.25);
    expect([a.s.stage, b.s.stage, countdowns]).toEqual(['watching', 'watching', 1]);
    expect(a.s.startedBy).toBe(b.s.startedBy === 'you' ? 'them' : 'you');
  });

  it('works the same with the joiner hosting', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.watching(b, a);
    await w.clock.run(8000);
    expect(position(b)).toBeGreaterThan(6);
    expect(Math.abs(position(a) - position(b))).toBeLessThan(0.25);
  });

  it('a viewer who reloads comes straight back to the movie, at the same spot', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    let b = w.open('joiner');
    await w.watching(a, b);
    await w.clock.run(20_000);
    b.close();
    expect(b.stand.live.size).toBe(0);
    await w.clock.run(2000);
    b = w.open('joiner');
    await w.until('back', () => b.s.stage === 'watching' && playing(a) && playing(b), 60_000);
    await w.clock.run(5000);
    expect(position(b)).toBeGreaterThan(18);
    expect(Math.abs(position(a) - position(b))).toBeLessThan(0.25);
  });

  it('a host who reloads is asked for the same file, and both carry on from where they were', async () => {
    const w = nightWorld();
    let a = w.open('maker');
    const b = w.open('joiner');
    await w.watching(a, b);
    await w.clock.run(30_000);
    const at = position(b);
    a.close(false);
    a = w.open('maker');
    await w.until('asked', () => a.s.needFile !== null && b.s.waitingForFile !== null);
    expect(a.s.stage).toBe('watching');
    expect(a.s.needFile!.resumeSec).toBeGreaterThan(at - 4);
    await w.clock.run(8000); // the position is not lost while waiting
    expect(a.s.needFile!.resumeSec).toBeGreaterThan(at - 4);
    await a.night.open(movieFile('Wrong.mkv', 5));
    expect(a.s.notice).toBe('wrongFile');
    expect(a.s.needFile).not.toBeNull();
    await a.night.open(movieFile());
    await w.until('playing again', () => playing(a) && playing(b), 30_000);
    await w.clock.run(3000);
    expect(position(a)).toBeGreaterThan(at - 4);
    expect(Math.abs(position(a) - position(b))).toBeLessThan(0.25);
    expect(b.s.waitingForFile).toBeNull();
  });

  it('goes back to the lobby and starts again from the beginning', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.watching(a, b);
    await w.clock.run(20_000);
    b.night.backToLobby();
    await w.until('lobby on both', () => a.s.stage === 'lobby' && b.s.stage === 'lobby');
    expect([a.night.parts().video, b.night.parts().video]).toEqual([null, null]);
    expect(a.s.start.allowed).toBe(false);
    b.night.setReady(true);
    await w.until('ready again', () => a.s.start.allowed);
    a.night.start();
    await w.until('playing', () => playing(a) && playing(b), 20_000);
    expect(position(a)).toBeLessThan(2);
    expect(position(b)).toBeLessThan(2);
  });

  it('asks for a press where Chrome refuses to play, and plays on it', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    b.stand.autoplayBlocked = true;
    await w.ready(a, b);
    a.night.start();
    await w.until('refused', () => b.s.needPress, 20_000);
    for (const m of b.stand.media) m.blocked = false;
    b.night.pressed();
    await w.until('playing', () => playing(b), 5000);
    expect(b.s.needPress).toBe(false);
  });

  it('after dispose nothing runs: no timers of its own, players, streams or listeners', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.watching(a, b);
    a.close();
    b.close();
    await w.clock.run(60_000);
    for (const p of [a, b]) {
      expect(p.stand.live.size).toBe(0);
      expect(p.stand.media.map((m) => m.listenerCount)).toEqual(p.stand.media.map(() => 0));
    }
    expect(w.clock.pending).toBe(0);
  });
});
