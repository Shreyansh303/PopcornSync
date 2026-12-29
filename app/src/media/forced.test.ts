import { describe, expect, it } from 'vitest';
import { withForced, type Line } from './forced.ts';

const at = (start: number, text: string, sec = 2): Line => ({ start, end: start + sec, text });
const normal = [at(0, 'Good evening.'), at(10, 'Is she here?'), at(40, 'Then we wait.'), at(60, 'Until the frost.')];

describe('forced lines', () => {
  it('come in where the normal track has nothing', () => {
    expect(withForced(normal, [at(4, 'Who is that?'), at(20, 'A stranger.')]).map((l) => l.text))
      .toEqual(['Good evening.', 'Who is that?', 'Is she here?', 'A stranger.', 'Then we wait.', 'Until the frost.']);
  });

  it('stay out when the normal track has them, also in other words or a little later', () => {
    const whole = [...normal, at(70, 'Who is it?'), at(75, 'Someone new.'), at(80, 'Run!')];
    expect(withForced(whole, [at(70.5, 'Who is that?'), at(75.3, 'A stranger.'), at(82, '<i>Run</i>')])).toEqual(whole);
  });

  it('a whole track marked as forced by mistake doubles nothing', () => {
    expect(withForced(normal, normal)).toEqual(normal);
  });

  it('a single one that is there already is not said twice', () => {
    const out = withForced(normal, [at(10.2, 'Is she here?'), at(20, 'A'), at(25, 'B'), at(30, 'C')]);
    expect(out.filter((l) => l.text === 'Is she here?')).toHaveLength(1);
    expect(out).toHaveLength(7);
  });

  it('a note about the language is no translation', () => {
    const sdh = [...normal, at(20, '[Bo speaking\nanother language]'), at(30, '- (whispers)')];
    expect(withForced(sdh, [at(20, 'A stranger.'), at(30, 'Quiet.')])).toHaveLength(8);
  });

  it('gives way to the next normal line, unless that leaves it no time', () => {
    const out = withForced(normal, [at(8.5, 'Look!'), at(20, 'A stranger.'), at(25, 'Who?'), at(30, 'Nobody.'), at(39.5, 'No.')]);
    expect(out.find((l) => l.text === 'Look!')!.end).toBe(10);
    expect(out.find((l) => l.text === 'No.')!.end).toBe(41.5);
  });

  it('nothing with nothing', () => {
    expect(withForced(normal, [])).toEqual(normal);
    expect(withForced([], [])).toEqual([]);
  });
});
