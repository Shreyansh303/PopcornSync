import { describe, expect, it } from 'vitest';
import { leadSec, upcomingBps } from './movie.ts';

const w = (sizes: number[]) => sizes.map((b, i) => ({ startSec: i * 4, durationSec: 4, sourceBytes: b }));

describe('what the movie needs', () => {
  it('upcoming bit rate over the next span from the playhead', () => {
    const windows = w([4e6, 4e6, 40e6, 40e6, 4e6]);
    expect(upcomingBps(windows, 0, 8)).toBe(1e6);
    expect(upcomingBps(windows, 9, 8)).toBe(10e6); // a heavy stretch ahead
    expect(upcomingBps(windows, 18, 60)).toBe(1e6); // the end of the movie
    expect(upcomingBps([], 0)).toBeNull();
  });

  it('lead: windows ready in a row from the playhead', () => {
    const windows = w([1, 1, 1, 1, 1]);
    const ready = new Set([1, 2, 4]);
    expect(leadSec(windows, 5, (i) => ready.has(i))).toBe(7); // windows 1 and 2: to 12 s
    expect(leadSec(windows, 1, (i) => ready.has(i))).toBe(0); // window 0 is missing
    expect(leadSec(windows, 17, (i) => ready.has(i))).toBe(3);
  });
});
