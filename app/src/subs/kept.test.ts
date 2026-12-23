import { describe, expect, it } from 'vitest';
import { ARRIVED_BROKEN, MAX_KEPT, NOT_SRT } from './session.ts';
import { bigSrt, srt, world } from './world.ts';

const A = srt([1, 9, 'English line']);
const B = srt([1, 9, 'Hindi line']);
const MOVIE = 'a'.repeat(32);
const textAt = (s: { cuesAt(sec: number): { spans: { text: string }[] }[] }, sec: number) => s.cuesAt(sec).map((c) => c.spans.map((x) => x.text).join(''));

async function pair() {
  const w = world();
  const [host, viewer] = [w.side('host'), w.side('viewer')];
  host.subs.setMovie(MOVIE);
  await w.linked(host, viewer);
  return { ...w, host, viewer };
}

describe('several subtitle files', () => {
  it('goes back to an earlier one, on both, with its timing and without sending it again', async () => {
    const { host, viewer, clock } = await pair();
    await host.subs.add('film.en.srt', A);
    await clock.run(1000);
    host.subs.nudge(700);
    await clock.run(1000);
    await viewer.subs.add('film.hi.srt', B);
    await clock.run(1000);
    expect(textAt(host.subs, 5)).toEqual(['Hindi line']);
    expect(host.subs.offsetMs).toBe(0);
    viewer.subs.nudge(-300);
    await clock.run(1000);
    const sent = host.subs.stats().pagesSent;
    const english = viewer.subs.view().files.find((f) => f.language === 'en')!;
    expect(english.inUse).toBe(false);
    viewer.subs.choose(english.id);
    await clock.run(1000);
    for (const s of [host, viewer]) {
      expect(textAt(s.subs, 5)).toEqual(['English line']);
      expect(s.subs.offsetMs).toBe(700);
      expect(s.subs.view().files).toHaveLength(2);
    }
    expect(host.subs.stats().pagesSent).toBe(sent);
    expect(host.notes.at(-1)).toEqual({ who: 'peer', kind: 'added', language: 'en', instead: true });
    host.subs.choose(host.subs.view().files.find((f) => f.language === 'hi')!.id);
    await clock.run(1000);
    expect([host.subs.offsetMs, viewer.subs.offsetMs]).toEqual([-300, -300]);
  });

  it('keeps the old ones on the screen until the new ones are complete', async () => {
    const { host, viewer, clock } = await pair();
    await host.subs.add('film.en.srt', A);
    await clock.run(1000);
    host.subs.nudge(500);
    await clock.run(1000);
    await host.subs.add('film.long.srt', bigSrt(8000));
    if (!(await clock.until(() => viewer.subs.view().file!.name === 'film.long.srt' && viewer.subs.view().file!.received > 0, 10_000))) throw new Error('nothing came');
    expect(viewer.subs.view().file!.ready).toBe(false);
    expect(textAt(viewer.subs, 1.2)).toEqual([]); // still 0.5 s later
    expect(textAt(viewer.subs, 5)).toEqual(['English line']);
    await clock.until(() => viewer.subs.view().file!.ready, 60_000);
    expect(textAt(viewer.subs, 5.5)).toEqual(['line 5']);
  });

  it('does not list the same file twice, and it keeps its timing', async () => {
    const { host } = await pair();
    await host.subs.add('film.en.srt', A);
    host.subs.nudge(400);
    await host.subs.add('copy.en.srt', A);
    expect(host.subs.view().files.map((f) => f.name)).toEqual(['copy.en.srt']);
    expect(host.subs.offsetMs).toBe(400);
  });

  it('takes several at once and uses the one in the language of now, then this person’s', async () => {
    const { host } = await pair();
    const files = [{ name: 'x.fr.srt', bytes: srt([1, 2, 'un']) }, { name: 'x.en.srt', bytes: A }, { name: 'x.hi.srt', bytes: B }, { name: 'bad.srt', bytes: new Uint8Array(3) }];
    expect(await host.subs.addAll(files, 'hi')).toBe(true);
    expect(host.subs.view().file!.language).toBe('hi');
    expect(host.subs.view().files).toHaveLength(3);
    expect(host.subs.view().problem).toBeNull();
    host.subs.choose(host.subs.view().files.find((f) => f.language === 'fr')!.id);
    await host.subs.addAll([{ name: 'y.en.srt', bytes: srt([1, 2, 'two']) }, { name: 'y.fr.srt', bytes: srt([1, 2, 'deux']) }], 'hi');
    expect(host.subs.view().file!.name).toBe('y.fr.srt');
  });

  it('forgets the oldest past the limit, never the one in use, and all with the movie', async () => {
    const { host } = await pair();
    for (let i = 0; i < MAX_KEPT + 3; i++) await host.subs.add(`n${i}.srt`, srt([1, 2, `line ${i}`]));
    expect(host.subs.view().files.map((f) => f.name)).toEqual(['n7.srt', 'n6.srt', 'n5.srt', 'n4.srt', 'n3.srt']);
    host.subs.choose(host.subs.view().files.at(-1)!.id);
    await host.subs.addAll([{ name: 'z1.fr.srt', bytes: srt([1, 2, 'z1']) }, { name: 'z2.srt', bytes: new Uint8Array(1) }]);
    expect(host.subs.view().files).toHaveLength(MAX_KEPT);
    expect(host.subs.view().files.map((f) => f.name)).toContain('n3.srt');
    host.subs.setMovie('b'.repeat(32));
    expect(host.subs.view().files).toEqual([]);
  });

  it('a bad file says why and leaves the ones in use alone', async () => {
    const { host } = await pair();
    await host.subs.add('film.en.srt', A);
    expect(await host.subs.add('film.vtt', A)).toBe(false);
    expect(host.subs.view().problem).toBe(NOT_SRT);
    expect(textAt(host.subs, 5)).toEqual(['English line']);
    host.subs.clearProblem();
    expect(host.subs.view().problem).toBeNull();
    expect(await host.subs.add('film.srt', new Uint8Array())).toBe(false);
    expect(host.subs.view().problem).not.toBeNull();
    await host.subs.add('film.hi.srt', B);
    expect(host.subs.view().problem).toBeNull();
  });

  it('replaced while on its way: the late pages do not bring it back', async () => {
    const { host, viewer, clock } = await pair();
    await host.subs.add('long.srt', bigSrt(8000));
    if (!(await clock.until(() => viewer.subs.view().file !== null && viewer.subs.view().file!.received > 0, 10_000))) throw new Error('nothing came');
    await host.subs.add('film.hi.srt', B);
    await clock.run(5000);
    for (const s of [host, viewer]) expect(textAt(s.subs, 5)).toEqual(['Hindi line']);
    expect(viewer.subs.view().problem).not.toBe(ARRIVED_BROKEN);
  });

  it('both at the same moment: one of them, the same on both', async () => {
    const { host, viewer, clock } = await pair();
    await Promise.all([host.subs.add('film.en.srt', A), viewer.subs.add('film.hi.srt', B)]);
    await clock.run(5000);
    const now = textAt(host.subs, 5);
    expect(now).toHaveLength(1);
    expect(textAt(viewer.subs, 5)).toEqual(now);
  });

  it('switched while the line is down: here at once, over there when it is back', async () => {
    const { host, viewer, clock, linked, cut } = await pair();
    await host.subs.add('film.en.srt', A);
    await clock.run(1000);
    await host.subs.add('film.hi.srt', B);
    await clock.run(1000);
    await cut(host, viewer);
    host.subs.choose(host.subs.view().files.find((f) => f.language === 'en')!.id);
    expect(textAt(host.subs, 5)).toEqual(['English line']);
    expect(textAt(viewer.subs, 5)).toEqual(['Hindi line']);
    await linked(host, viewer);
    expect(textAt(viewer.subs, 5)).toEqual(['English line']);
  });

  it('removed: none in use, still in the list, and back with one press', async () => {
    const { host, viewer, clock } = await pair();
    await host.subs.add('film.en.srt', A);
    await clock.run(1000);
    viewer.subs.remove();
    await clock.run(1000);
    expect(textAt(host.subs, 5)).toEqual([]);
    expect(host.subs.view().files).toMatchObject([{ inUse: false }]);
    host.subs.choose(host.subs.view().files[0]!.id);
    await clock.run(1000);
    expect(textAt(viewer.subs, 5)).toEqual(['English line']);
  });
});
