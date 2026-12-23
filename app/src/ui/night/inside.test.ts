import { describe, expect, it } from 'vitest';
import { movieFile, nightWorld, playing, position } from './world.ts';
import type { Inside } from './movie.ts';

const srt = (word: string) => new TextEncoder().encode(`1\n00:00:01,000 --> 00:00:02,000\n${word}\n`) as Uint8Array<ArrayBuffer>;
const film = (more: Partial<Inside> = {}): Inside => ({
  sounds: [{ id: 2, label: 'Hindi' }, { id: 3, label: 'English' }],
  sound: 2,
  subs: [
    { id: 4, name: 'English.en.srt', label: 'English', language: 'en', special: false, indexed: true },
    { id: 5, name: 'Hindi.hi.srt', label: 'Hindi', language: 'hi', special: false, indexed: true },
  ],
  pictures: false,
  read: async (id, progress) => {
    progress(0.5);
    return srt(id === 4 ? 'hello' : 'namaste');
  },
  ...more,
});

describe('another sound', () => {
  it('in the lobby: both are told, and nobody has to be ready again', async () => {
    const w = nightWorld();
    const [a, b] = [w.open('maker'), w.open('joiner')];
    a.stand.inside = film();
    await w.ready(a, b);
    expect([a.s.movie!.sound, b.s.movie!.sound]).toEqual([{ id: 2, label: 'Hindi' }, { id: 2, label: 'Hindi' }]);
    expect(b.s.inside).toBeNull();
    await a.night.chooseSound(3);
    await w.until('told', () => b.s.movie?.sound?.label === 'English');
    expect(a.s.inside!.sounds.map((s) => s.inUse)).toEqual([false, true]);
    expect([a.s.ready.them, a.s.start.allowed]).toEqual([true, true]);
    expect([...a.stand.live].filter((id) => id.startsWith('host'))).toHaveLength(1); // the old player is gone
  });

  it.each([true, false])('during the movie it goes on where it was (playing: %s)', async (plays) => {
    const w = nightWorld();
    const [a, b] = [w.open('maker'), w.open('joiner')];
    a.stand.inside = film();
    await w.watching(a, b);
    await w.clock.run(30_000);
    if (!plays) {
      a.night.parts().together!.session.pause();
      await w.clock.run(2000);
    }
    const at = position(a);
    a.stand.openMs = 3000;
    const done = a.night.chooseSound(3);
    await w.clock.run(1000);
    expect(a.s.inside!.changing).toBe(3);
    expect(playing(a)).toBe(plays); // until the new one is ready
    await w.clock.run(2500);
    await done;
    await w.clock.run(10_000);
    expect([playing(a), playing(b)]).toEqual([plays, plays]);
    expect([a.s.stage, b.s.stage, a.s.needFile, b.s.waitingForFile]).toEqual(['watching', 'watching', null, null]);
    if (plays) expect(position(a)).toBeGreaterThan(at + 5);
    else expect(position(a)).toBeCloseTo(at, 0);
    expect(Math.abs(position(a) - position(b))).toBeLessThan(0.25);
    expect(b.stand.startsAt!.at(-1)).toBeGreaterThan(at - 4); // that is what it loads first
    expect([...a.stand.live, ...b.stand.live].filter((id) => /^(host|viewer)/.test(id))).toHaveLength(2);
  });

  it('one that does not play is said, and the movie goes on', async () => {
    const w = nightWorld();
    const [a, b] = [w.open('maker'), w.open('joiner')];
    a.stand.inside = film();
    await w.watching(a, b);
    a.stand.unplayable = true;
    await a.night.chooseSound(3);
    expect(a.s.inside).toMatchObject({ soundFailed: true, changing: null });
    await w.clock.run(3000);
    expect([playing(a), playing(b), a.s.movie!.sound!.id]).toEqual([true, true, 2]);
  });

  it('is kept through a reload of the laptop with the file, and for another evening', async () => {
    const w = nightWorld();
    let a = w.open('maker');
    const b = w.open('joiner');
    a.stand.inside = film();
    await w.watching(a, b);
    await a.night.chooseSound(3);
    await w.until('playing', () => playing(a) && playing(b));
    await w.clock.run(90_000);
    expect([a.stand.spots![0]!.sound, b.stand.spots![0]!.sound]).toEqual([3, 3]);
    const { spots, inside } = a.stand;
    a.close(false);
    a = w.open('maker');
    a.stand.inside = inside;
    await w.until('asked', () => a.s.needFile !== null);
    await a.night.open(movieFile());
    expect(a.stand.sounds).toEqual([3]);

    const c = nightWorld().open('maker', 0, { ...a.stand, spots, sounds: [] });
    await c.night.open(movieFile());
    expect(c.stand.sounds).toEqual([3]);
  });

  it('choosing another movie meanwhile wins', async () => {
    const w = nightWorld();
    const [a, b] = [w.open('maker'), w.open('joiner')];
    a.stand.inside = film();
    await w.ready(a, b);
    a.stand.openMs = 2000;
    const change = a.night.chooseSound(3);
    const other = a.night.open(movieFile('Other.mkv', 7));
    await w.clock.run(5000);
    await Promise.all([change, other]);
    await w.until('the other', () => b.s.movie?.title === 'Other');
    expect(a.s.movie!.sound!.id).toBe(2);
    expect([...a.stand.live].filter((id) => id.startsWith('host'))).toHaveLength(1);
  });
});

describe('subtitles from inside the movie', () => {
  it('the person’s language is used unasked, for both; another one with a press', async () => {
    const w = nightWorld();
    const [a, b] = [w.open('maker'), w.open('joiner')];
    a.stand.inside = film();
    await w.together(a, b);
    await a.night.open(movieFile(), null, 'hi-IN');
    await w.until('on both', () => b.s.subs.file?.ready === true);
    expect([a.s.subs.file!.language, b.s.subs.file!.language]).toEqual(['hi', 'hi']);
    expect(a.s.inside!.subs.map((s) => s.label)).toEqual(['English']);
    expect(await a.night.useInside(4)).toBe(true);
    await w.until('changed', () => b.s.subs.file?.language === 'en' && b.s.subs.file.ready);
    expect(a.s.inside!.subs).toEqual([]);
    expect(await a.night.useInside(5)).toBe(true); // read before: not again
    expect(a.s.subs.file!.language).toBe('hi');
  });

  it('a file beside the movie goes first', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    a.stand.inside = film();
    await a.night.open(movieFile(), { name: 'A.Film.fr.srt', bytes: srt('bonjour') });
    expect(a.s.subs.file!.language).toBe('fr');
    expect(a.s.inside!.subs).toHaveLength(2);
  });

  it('says when they cannot be read, and stops reading for another movie', async () => {
    const w = nightWorld();
    const a = w.open('maker');
    a.stand.inside = film({ subs: film().subs.map((s) => ({ ...s, indexed: false })), read: async () => { throw new Error('gone'); } });
    await a.night.open(movieFile());
    expect(a.s.subs.file).toBeNull(); // it could take minutes: only when asked
    expect(await a.night.useInside(4)).toBe(false);
    expect(a.s.subs.problem).toMatch(/couldn’t be read/);
    let stopped = false;
    a.stand.inside = film({ subs: film().subs.map((s) => ({ ...s, indexed: false })), read: (_id, progress, signal) => new Promise((_, no) => { progress(0.25); signal.addEventListener('abort', () => { stopped = true; no(new Error('stopped')); }); }) });
    await a.night.open(movieFile('Two.mkv', 9));
    const reading = a.night.useInside(4);
    expect(a.s.inside!.reading).toEqual({ id: 4, percent: 25 });
    a.stand.inside = film({ subs: [] });
    await a.night.open(movieFile('Three.mkv', 10));
    expect([await reading, stopped, a.s.inside!.reading, a.s.subs.file]).toEqual([false, true, null, null]);
  });
});
