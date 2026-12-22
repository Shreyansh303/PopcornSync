import { describe, expect, it } from 'vitest';
import type { StoredMessage } from '../../chat/store.ts';
import { groupByDay } from './history.ts';

let n = 0;
const at = (iso: string, movie?: string): StoredMessage => ({ id: `m${++n}`, from: 'a', seq: n, ts: Date.parse(iso), text: 'x', at: null, delivered: true, ...(movie ? { movie } : {}) });
const now = Date.parse('2026-12-22T12:00:00Z');
const heads = (list: StoredMessage[], zone: string) => groupByDay(list, now, zone).map((g) => [g.day, g.movie, g.messages.length]);

describe('days of the chat history', () => {
  const night = [at('2026-12-18T23:50:00Z', 'The Quiet Orchard'), at('2026-12-19T00:10:00Z', 'The Quiet Orchard')];

  it('splits at midnight of this laptop’s time zone', () => {
    expect(heads(night, 'UTC')).toEqual([['Friday 18 December', 'The Quiet Orchard', 1], ['Saturday 19 December', 'The Quiet Orchard', 1]]);
    // Five and a half hours ahead, both are on Saturday morning; eight behind, both on Friday afternoon.
    expect(heads(night, 'Asia/Kolkata')).toEqual([['Saturday 19 December', 'The Quiet Orchard', 2]]);
    expect(heads(night, 'America/Los_Angeles')).toEqual([['Friday 18 December', 'The Quiet Orchard', 2]]);
  });

  it('keeps messages without a movie with their day, and gives a second movie its own heading', () => {
    const list = [at('2026-12-18T18:00:00Z'), at('2026-12-18T19:00:00Z', 'One'), at('2026-12-18T19:30:00Z'), at('2026-12-18T21:00:00Z', 'Two')];
    expect(heads(list, 'UTC')).toEqual([['Friday 18 December', 'One', 3], ['Friday 18 December', 'Two', 1]]);
    expect(new Set(groupByDay(list, now, 'UTC').map((g) => g.key)).size).toBe(2);
  });

  it('names the year of another year, and never joins the same date of two years', () => {
    const list = [at('2025-12-18T18:00:00Z'), at('2026-12-18T18:00:00Z')];
    expect(heads(list, 'UTC')).toEqual([['Thursday 18 December 2025', null, 1], ['Friday 18 December', null, 1]]);
  });
});
