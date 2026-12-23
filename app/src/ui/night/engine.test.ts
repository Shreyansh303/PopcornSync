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
    a.stand.unplayable = true;
    await a.night.open(movieFile('Broken.mkv'));
    const two = ['One.mkv', 'Two.mkv'].map((name) => ({ name, dir: '', file: new File(['x'], name) }));
    await a.night.chooseFiles(two);
    expect([a.s.choices, a.s.failure]).toEqual([['One.mkv', 'Two.mkv'], null]);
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

  it('eases off once plenty is loaded on the other laptop, and goes flat out again at a jump', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.ready(a, b);
    a.night.start();
    await w.until('both playing', () => playing(a) && playing(b), 20_000);
    await w.clock.run(3000);
    expect(a.stand.limits).toBeUndefined();
    expect(a.night.connection()).toMatchObject({ theirs: true, aheadSec: 10, toEnd: false });
    b.stand.lead = 90;
    await w.until('easing off', () => a.stand.limits?.length === 1);
    expect(a.stand.limits![0]).toBeCloseTo(1.6 * 2.5e6);
    expect(a.night.connection().aheadSec).toBe(90);
    expect(b.night.connection()).toMatchObject({ theirs: false, aheadSec: 90 });
    b.stand.lead = 5;
    const asked = w.clock.now();
    a.night.parts().together!.session.seek(300);
    await w.until('flat out', () => a.stand.limits?.length === 2);
    expect(a.stand.limits![1]).toBeNull();
    expect(w.clock.now() - asked).toBeLessThanOrEqual(1200);
    b.stand.lead = 295; // from 5:00 to the end
    await w.until('up to the end', () => a.night.connection().toEnd);
    expect(b.stand.limits).toBeUndefined(); // only the one who sends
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

  it('a file that goes away in the lobby is said, also alone, and nobody can be ready for what will not play', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    await a.night.open(movieFile('Gone.mkv'));
    a.stand.fail!();
    expect([a.s.movie, a.s.failure?.reason, a.s.failure?.fileName]).toEqual([null, 'unreadable', 'Gone.mkv']);
    const b = w.open('joiner');
    b.stand.canPlay = false;
    await w.together(a, b);
    await a.night.open(movieFile());
    await w.until('checked', () => b.s.canPlay.you === false);
    b.night.setReady(true);
    expect(b.s.ready.you).toBe(false);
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

  it('the countdown ends on both together, also when Start is late on the other laptop', async () => {
    const w = nightWorld({ latencyMs: 400 });
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.ready(a, b);
    a.night.start();
    let under = 0; // ms in which the movie already moved behind the countdown
    for (let i = 0; i < 600 && !(playing(a) && playing(b) && b.s.stage === 'watching'); i++) {
      await w.clock.run(10, 10);
      if (b.s.stage === 'countdown' && playing(b)) under += 10;
    }
    expect([a.s.stage, b.s.stage]).toEqual(['watching', 'watching']);
    expect(under).toBe(0);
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

  describe('both reload at once', () => {
    const both = async (o: { pause?: boolean; meanwhile?: (a: ReturnType<ReturnType<typeof nightWorld>['open']>) => void } = {}) => {
      const w = nightWorld();
      let a = w.open('maker');
      let b = w.open('joiner');
      await w.watching(a, b);
      await w.clock.run(40_000);
      if (o.pause) b.night.parts().together!.session.pause();
      await w.clock.run(3000);
      const at = position(b);
      a.close(false);
      b.close(false);
      a = w.open('maker', 0, a.stand);
      b = w.open('joiner', 0, b.stand);
      return { w, a, b, at };
    };

    it('they are back in the movie: the file is asked for, and it goes on where it was', async () => {
      const { w, a, b, at } = await both();
      expect([a.s.stage, b.s.stage]).toEqual(['lobby', 'lobby']); // until they have found each other
      await w.until('asked', () => a.s.needFile !== null && b.s.waitingForFile !== null);
      expect(a.s.needFile!.resumeSec).toBeGreaterThan(at - 4);
      await w.clock.run(10_000);
      await a.night.open(movieFile());
      await w.until('playing again', () => playing(a) && playing(b), 30_000);
      await w.clock.run(3000);
      expect(position(a)).toBeGreaterThan(at - 4);
      expect(position(a)).toBeLessThan(at + 30);
      expect(Math.abs(position(a) - position(b))).toBeLessThan(0.25);
    });

    it('a pause stays a pause', async () => {
      const { w, a, b, at } = await both({ pause: true });
      await w.until('asked', () => a.s.needFile !== null);
      await a.night.open(movieFile());
      await w.clock.run(15_000);
      expect([a.s.stage, b.s.stage, playing(a), playing(b)]).toEqual(['watching', 'watching', false, false]);
      expect(position(b)).toBeCloseTo(at, 0);
    });

    it('the file chosen again before they found each other counts', async () => {
      const { w, a, b, at } = await both();
      await a.night.open(movieFile());
      await w.until('playing again', () => playing(a) && playing(b), 30_000);
      expect(position(a)).toBeGreaterThan(at - 4);
    });

    it('another movie chosen before they found each other is what they get, in the lobby', async () => {
      const { w, a, b } = await both();
      await a.night.open(movieFile('Another.mkv', 77));
      await w.until('linked', () => a.s.synced && b.s.synced);
      await w.clock.run(2000);
      expect([a.s.stage, b.s.stage, b.s.movie?.title]).toEqual(['lobby', 'lobby', a.s.movie?.title]);
    });

    it('not for one who left the room', async () => {
      const w = nightWorld();
      const [a, b] = [w.open('maker'), w.open('joiner')];
      await w.watching(a, b);
      await w.clock.run(5000);
      expect(b.stand.kept?.stage?.stage).toBe('watching');
      b.night.dispose();
      expect(b.stand.kept).toBeNull();
    });

    it('not after going back to the lobby', async () => {
      const w = nightWorld();
      let a = w.open('maker');
      let b = w.open('joiner');
      await w.watching(a, b);
      await w.clock.run(20_000);
      b.night.backToLobby();
      await w.clock.run(3000);
      expect([a.stand.kept, b.stand.kept]).toEqual([null, null]);
      a.close(false);
      b.close(false);
      a = w.open('maker', 0, a.stand);
      b = w.open('joiner', 0, b.stand);
      await w.until('linked', () => a.s.synced && b.s.synced);
      expect([a.s.stage, b.s.stage]).toEqual(['lobby', 'lobby']);
    });
  });

  it.each(['maker', 'joiner'] as const)('a host who reloads during a pause by the %s finds the movie still paused, at the same spot', async (who) => {
    for (const spot of [30, 0]) {
      const w = nightWorld();
      let a = w.open('maker');
      const b = w.open('joiner');
      await w.watching(a, b);
      await w.clock.run(20_000);
      const session = (who === 'maker' ? a : b).night.parts().together!.session;
      session.pause();
      await w.clock.run(1000);
      session.seek(spot);
      await w.clock.run(5000);
      expect([playing(a), playing(b)]).toEqual([false, false]);
      a.close();
      a = w.open('maker');
      await w.until('asked', () => a.s.needFile !== null);
      expect(a.s.needFile!.resumeSec).toBeCloseTo(spot, 0);
      await a.night.open(movieFile());
      await w.clock.run(15_000);
      expect([a.s.stage, b.s.stage, playing(a), playing(b)]).toEqual(['watching', 'watching', false, false]);
      expect(position(a)).toBeCloseTo(spot, 0);
      expect(position(b)).toBeCloseTo(spot, 0);
      b.night.parts().together!.session.play();
      await w.until('both play on', () => playing(a) && playing(b), 10_000);
    }
  });

  it.each(['before', 'while'])('a host who reloads and chooses the same file %s the link comes back carries on too', async (when) => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.watching(a, b);
    await w.clock.run(60_000);
    a.close();
    await w.clock.run(500);
    const again = w.open('maker');
    if (when === 'while') again.stand.openMs = 8000; // still being checked when the two link
    const opened = again.night.open(movieFile());
    await w.until('linked', () => again.s.synced && b.s.synced);
    await w.clock.run(10_000);
    await opened;
    await w.until('both playing', () => playing(again) && playing(b), 30_000);
    expect([again.s.stage, b.s.stage]).toEqual(['watching', 'watching']);
    expect(position(again)).toBeGreaterThan(55);
    expect(Math.abs(position(again) - position(b))).toBeLessThan(0.1);
  });

  it('does not go back to the movie when the other person left it while the file was being checked', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.watching(a, b);
    a.close();
    const again = w.open('maker');
    again.stand.openMs = 20_000;
    const opened = again.night.open(movieFile());
    await w.until('linked', () => again.s.synced && b.s.synced);
    await w.clock.run(1000);
    b.night.backToLobby();
    await w.clock.run(25_000);
    await opened;
    expect([again.s.stage, b.s.stage]).toEqual(['lobby', 'lobby']);
    if (!again.s.movie) await again.night.open(movieFile());
    await w.until('chosen', () => b.s.movie !== null && b.s.canPlay.you === true);
    b.night.setReady(true);
    await w.until('allowed', () => again.s.start.allowed);
  });

  it('finds the lost file among several, and says so when it is not there', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.watching(a, b);
    a.close();
    const again = w.open('maker');
    await w.until('asked for the file', () => again.s.needFile !== null);
    const picked = (name: string, size: number) => ({ name, dir: '', file: new File([new Uint8Array(size)], name) });
    await again.night.chooseFiles([picked('One.mkv', 5), picked('Two.mkv', 5)]);
    expect([again.s.notice, again.s.choices]).toEqual(['wrongFile', null]);
    await again.night.chooseFiles([picked('One.mkv', 5), picked('A.Film.2021.2160p.mkv', 1000)]);
    await w.until('both playing', () => playing(again) && playing(b), 30_000);
  });

  it('either person can get out when the movie cannot go on', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    await w.watching(a, b);
    a.close();
    const again = w.open('maker');
    await w.until('waiting for the file', () => again.s.needFile !== null && b.s.waitingForFile !== null);
    b.night.backToLobby();
    await w.until('both in the lobby', () => again.s.stage === 'lobby' && b.s.stage === 'lobby' && again.s.movie === null && b.s.movie === null);
    await w.watching(again, b);
  });

  describe('a movie left unfinished', () => {
    /** Both watching, at `sec`. */
    async function at(sec: number) {
      const w = nightWorld();
      const a = w.open('maker');
      const b = w.open('joiner');
      await w.watching(a, b);
      a.night.parts().together!.session.seek(sec);
      await w.until('there', () => playing(a) && playing(b) && position(b) > sec, 10_000);
      await w.clock.run(6000);
      return { w, a, b };
    }
    const again = async (w: ReturnType<typeof nightWorld>, a: ReturnType<ReturnType<typeof nightWorld>['open']>, b: typeof a) => {
      b.night.setReady(true);
      await w.until('ready again', () => a.s.start.allowed && b.s.start.allowed);
    };

    it('goes on from where they left it, whoever leaves and whoever starts it', async () => {
      const { w, a, b } = await at(300);
      const left = position(b);
      b.night.backToLobby();
      await w.until('lobby', () => a.s.stage === 'lobby' && b.s.stage === 'lobby');
      expect(a.s.resume).toBeCloseTo(left, 0);
      expect(b.s.resume).toBe(a.s.resume);
      await again(w, a, b);
      b.night.start();
      await w.until('playing', () => playing(a) && playing(b), 20_000);
      expect(position(a)).toBeGreaterThan(left - 0.5);
      expect(position(a)).toBeLessThan(left + 2);
      expect(Math.abs(position(a) - position(b))).toBeLessThan(0.25);
      expect(b.stand.startsAt!.at(-1)).toBeCloseTo(left, 0); // what the viewer's player loads first
    });

    it('or from the beginning, and a wrong press there does not lose the place', async () => {
      const { w, a, b } = await at(300);
      a.night.backToLobby();
      await w.until('lobby', () => b.s.stage === 'lobby');
      const place = a.s.resume!;
      await again(w, a, b);
      a.night.start(true);
      await w.until('playing', () => playing(a) && playing(b), 20_000);
      expect([position(a) < 2, position(b) < 2]).toEqual([true, true]);
      expect(b.stand.startsAt!.at(-1)).toBe(0);
      await w.clock.run(20_000);
      a.night.backToLobby();
      await w.until('lobby again', () => b.s.stage === 'lobby');
      expect([a.s.resume, b.s.resume]).toEqual([place, place]);
      // Leaving during the countdown neither.
      await again(w, a, b);
      a.night.start();
      await w.clock.run(1000);
      b.night.backToLobby();
      await w.until('back once more', () => a.s.stage === 'lobby' && b.s.stage === 'lobby');
      expect(a.s.resume).toBe(place);
    });

    it('is offered another evening, whichever of them has the file, and said before it is chosen', async () => {
      const { w, a, b } = await at(300);
      a.close();
      b.close();
      a.stand.kept = b.stand.kept = null; // new tabs
      const [c, d] = [w.open('maker', 0, a.stand), w.open('joiner', 0, b.stand)];
      expect(c.s.last).toMatchObject({ title: 'A Film', mine: true });
      expect(c.s.last!.sec).toBeGreaterThan(300);
      await w.together(c, d);
      expect(d.s.last).toMatchObject({ title: 'A Film', mine: false });
      await c.night.open(movieFile('Another.mkv', 5));
      await w.until('another', () => d.s.movie?.title === 'Another');
      expect([c.s.resume, c.s.last, d.s.resume]).toEqual([null, null, null]);
      await d.night.open(movieFile());
      await w.until('the same', () => c.s.movie?.title === 'A Film' && c.s.canPlay.you === true);
      expect(c.s.resume).toBeGreaterThan(300);
      await again(w, d, c);
      c.night.start();
      await w.until('playing', () => playing(c) && playing(d), 20_000);
      expect(position(d)).toBeGreaterThan(300);
    });

    it('is seen once it reaches the credits, and starts from the beginning again', async () => {
      const { w, a, b } = await at(300);
      expect([a.stand.spots!.length, b.stand.spots!.length]).toEqual([1, 1]);
      a.night.parts().together!.session.seek(575);
      await w.clock.run(10_000);
      expect([a.stand.spots, b.stand.spots]).toEqual([[], []]);
      a.night.backToLobby();
      await w.until('lobby', () => b.s.stage === 'lobby');
      expect([a.s.resume, b.s.resume]).toEqual([null, null]);
    });

    it('is forgotten on both laptops at the end', async () => {
      const { w, a, b } = await at(300);
      expect([a.stand.spots!.length, b.stand.spots!.length]).toEqual([1, 1]);
      a.night.parts().together!.session.seek(590);
      await w.until('the end', () => a.s.stage === 'ended' && b.s.stage === 'ended', 60_000);
      expect([a.stand.spots, b.stand.spots]).toEqual([[], []]);
      a.night.leaveEnd();
      await w.until('lobby', () => b.s.stage === 'lobby');
      expect([a.s.resume, b.s.resume]).toEqual([null, null]);
    });

    it('counts the evening before for "watched together"', async () => {
      const w = nightWorld();
      const a = w.open('maker');
      const b = w.open('joiner');
      await w.watching(a, b);
      await w.clock.run(250_000);
      a.night.backToLobby();
      await w.until('lobby', () => b.s.stage === 'lobby');
      await again(w, a, b);
      a.night.start();
      await w.until('playing', () => playing(a) && playing(b), 20_000);
      await w.clock.run(70_000);
      a.night.parts().together!.session.seek(590);
      await w.until('the end', () => a.s.stage === 'ended', 60_000);
      expect(a.s.summary!.together).toBe(true); // 250 + 70 of 600 seconds
    });

    it('a host who reloads right after carrying on is not sent to the beginning', async () => {
      const { w, a, b } = await at(300);
      a.night.backToLobby();
      await w.until('lobby', () => b.s.stage === 'lobby');
      await again(w, a, b);
      a.night.start();
      await w.clock.run(1500); // still counting down
      a.close();
      const c = w.open('maker', 0, a.stand);
      await w.until('asked', () => c.s.needFile !== null);
      expect(c.s.needFile!.resumeSec).toBeGreaterThan(300);
      await c.night.open(movieFile());
      await w.until('playing', () => playing(c) && playing(b), 30_000);
      expect(position(c)).toBeGreaterThan(300);
    });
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

  it('a press never starts one side while the other is paused', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    const b = w.open('joiner');
    b.stand.autoplayBlocked = true;
    await w.ready(a, b);
    a.night.start();
    await w.until('refused', () => b.s.needPress, 20_000);
    a.night.parts().together!.session.pause();
    await w.until('paused on both', () => !b.night.parts().together!.session.state.playing && !playing(a), 5000);
    for (const m of b.stand.media) m.blocked = false;
    expect(b.night.pressed()).toBe(false);
    await w.clock.run(2000);
    expect([playing(a), playing(b), b.s.needPress]).toEqual([false, false, false]);
    // Chrome has had its press: play for both now starts both.
    b.night.parts().together!.session.play();
    await w.until('both playing', () => playing(a) && playing(b), 5000);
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

describe('any evening', () => {
  const random = (seed: number) => () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const SEEDS = Number(process.env.EVENINGS ?? 60);
  const FIRST = Number(process.env.EVENING ?? 0);

  it('whatever the two do, both end up in step and can start and watch, without reloading', async () => {
    for (let seed = FIRST; seed < FIRST + SEEDS; seed++) {
      const r = random(seed * 7919 + 13);
      const pick = <T,>(xs: T[]): T => xs[Math.floor(r() * xs.length)]!;
      const w = nightWorld();
      const pages = { maker: w.open('maker', pick([0, 0, 5 * HOUR])), joiner: w.open('joiner', pick([0, 0, -3 * HOUR])) };
      const done: string[] = [];
      for (let i = 0; i < 25; i++) {
        const seat = pick(['maker', 'joiner'] as const);
        const p = pages[seat];
        const act = pick(['open', 'open', 'ready', 'ready', 'start', 'start', 'lobby', 'reload', 'crash', 'cut', 'fail', 'unready', 'broken', 'end']);
        done.push(`${act} ${seat}`);
        p.stand.openMs = pick([0, 0, 3000]);
        p.stand.unplayable = act === 'broken';
        if (act === 'open' || act === 'broken') void p.night.open(movieFile(pick(['One.mkv', 'Two.mkv'])));
        else if (act === 'ready' || act === 'unready') p.night.setReady(act === 'ready');
        else if (act === 'start') p.night.start();
        else if (act === 'lobby') p.night.backToLobby();
        else if (act === 'cut') w.hub.cutAll();
        else if (act === 'fail') p.stand.fail?.();
        else if (act === 'end' && p.night.parts().video) p.night.parts().together!.session.seek(600);
        else if (act === 'reload' || act === 'crash') {
          p.close(act === 'reload');
          pages[seat] = w.open(seat, p.skew);
        }
        await w.clock.run(r() * r() * 8000);
      }
      const { maker, joiner } = pages;
      const say = `seed ${seed}: ${done.join(', ')}`;
      await w.until(`linked, ${say}`, () => maker.s.synced && joiner.s.synced);
      await w.clock.run(8000);
      expect([maker.s.stage, maker.s.movie, maker.s.start], say).toEqual([joiner.s.stage, joiner.s.movie, joiner.s.start]);
      expect(maker.s.role === joiner.s.role, say).toBe(false);
      if (maker.s.stage !== 'lobby') pick([maker, joiner]).night.backToLobby();
      await w.until(`the lobby, ${say}`, () => maker.s.stage === 'lobby' && joiner.s.stage === 'lobby');
      const [host, viewer] = pick([[maker, joiner], [joiner, maker]] as const);
      host.stand.openMs = 0;
      host.stand.unplayable = false;
      await w.watching(host, viewer).catch((e: Error) => {
        throw new Error(`${e.message}, ${say}`);
      });
      maker.close();
      joiner.close();
      await w.clock.run(2000);
      expect([maker.stand.live.size, joiner.stand.live.size], say).toEqual([0, 0]);
    }
  }, 120_000);
});
