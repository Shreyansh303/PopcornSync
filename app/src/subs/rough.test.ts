// Random adds, removes, retimes, drops, reloads and movie changes: both sides must end the same.
import { describe, expect, it } from 'vitest';
import { movieKey } from './files.ts';
import { LOST } from './session.ts';
import { bigSrt, srt, world } from './world.ts';

const FILES = [srt([1, 3, 'one']), srt([1, 3, 'two']), bigSrt(700, 'three'), bigSrt(900, 'four')];
const MOVIES = [movieKey('a.mkv', 1), movieKey('b.mkv', 2)];

function rng(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

describe('subtitles under rough treatment', () => {
  it('both end with the same file, timing and cues', async () => {
    const ends = { ready: 0, none: 0, lost: 0 };
    for (let seed = 1; seed <= 40; seed++) {
      const r = rng(seed);
      const { clock, hub, side, leave } = world();
      const s = { host: side('host'), viewer: side('viewer') };
      let movie = MOVIES[0]!;
      s.host.subs.setMovie(movie);
      for (let step = 0; step < 40; step++) {
        const who = r() < 0.5 ? 'host' : 'viewer';
        const x = r();
        const subs = s[who].subs;
        if (x < 0.25) await subs.add('f.srt', FILES[Math.floor(r() * FILES.length)]!);
        else if (x < 0.35) subs.remove();
        else if (x < 0.55) subs.nudge(r() < 0.5 ? 100 : -100);
        else if (x < 0.6) subs.resetTiming();
        else if (x < 0.72) hub.cutAll();
        else if (x < 0.8) {
          leave(s[who]);
          s[who] = side(who);
          // A reloaded host opens its movie again, a little later.
          if (who === 'host') {
            await clock.run(Math.floor(r() * 3000));
            s.host.subs.setMovie(movie);
            await s.host.subs.found('m.srt', FILES[MOVIES.indexOf(movie)]!);
          }
        } else if (x < 0.85) {
          movie = MOVIES[1 - MOVIES.indexOf(movie)]!;
          s.host.subs.setMovie(movie);
          if (r() < 0.7) await s.host.subs.found('m.srt', FILES[MOVIES.indexOf(movie)]!);
        }
        await clock.run(Math.floor(r() * (r() < 0.2 ? 20_000 : 150)));
      }
      expect(await clock.until(() => s.host.room.linked && s.viewer.room.linked, 120_000)).toBe(true);
      await clock.run(60_000);
      const of = (p: (typeof s)['host']) => {
        const v = p.subs.view();
        return { movie: p.subs.shared().movie, id: v.file?.id ?? null, ready: v.file?.ready ?? null, offset: v.offsetMs, cues: p.subs.cuesAt(1.5).map((c) => c.spans[0]!.text) };
      };
      expect(of(s.viewer), `seed ${seed}`).toEqual(of(s.host));
      expect(of(s.host).movie, `seed ${seed}`).toBe(movie);
      // A file only one side ever held can be lost with its reload; otherwise it is there.
      const ready = of(s.host).ready;
      ends[ready === null ? 'none' : ready ? 'ready' : 'lost']++;
      if (ready === false) expect([s.host.subs.view().problem, s.viewer.subs.view().problem], `seed ${seed}`).toEqual([LOST, LOST]);
    }
    console.log(`[metrics] ends: ${JSON.stringify(ends)}`);
    expect(ends.ready).toBeGreaterThan(10);
    expect(ends.lost).toBeLessThan(3);
  });
});
