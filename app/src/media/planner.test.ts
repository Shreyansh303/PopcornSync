import { describe, expect, it } from 'vitest';
import type { CuePoint } from './mkv.ts';
import {
  CLUSTER_HEADER_SLACK,
  audioChunkFrameCount,
  bufferedEndAt,
  bytesAhead,
  intersectRanges,
  planWindows,
  rangesToRemove,
  shouldProduce,
  windowIndexAt,
} from './planner.ts';

const cue = (time: number, clusterPos: number, relativePos?: number, track = 1): CuePoint => ({ time, track, clusterPos, relativePos });

describe('planWindows', () => {
  const cues = [cue(0, 100, 3), cue(1000, 200, 3), cue(2500, 300, 4), cue(6000, 400, 3), cue(6500, 500, 3), cue(12000, 600, 3)];

  it('groups keyframes into windows of at least the target, each starting on a keyframe', () => {
    const w = planWindows(cues, { videoTrack: 1, duration: 15000, clustersEnd: 1000, targetTicks: 4000 });
    expect(w.map((x) => [x.start, x.end])).toEqual([[0, 6000], [6000, 12000], [12000, 15000]]);
    expect(w.map((x) => x.index)).toEqual([0, 1, 2]);
  });

  it('reads from the window keyframe cluster up to the next window keyframe block', () => {
    const w = planWindows(cues, { videoTrack: 1, duration: 15000, clustersEnd: 1000, targetTicks: 4000 });
    expect(w[0].byteStart).toBe(100);
    expect(w[0].byteEnd).toBe(400 + CLUSTER_HEADER_SLACK + 3);
    expect(w[0].nextCue).toEqual({ clusterPos: 400, relativePos: 3 });
    expect(w[2].byteEnd).toBe(1000); // last window runs to the end of the clusters
    expect(w[2].nextCue).toBeUndefined();
  });

  it('ends at the next cluster start when the index has no relative positions', () => {
    const w = planWindows([cue(0, 100), cue(5000, 900)], { videoTrack: 1, duration: 8000, clustersEnd: 2000, targetTicks: 4000 });
    expect(w[0].byteEnd).toBe(900);
  });

  it('uses only the video track cues and drops duplicates', () => {
    const mixed = [cue(0, 100, 3), cue(0, 100, 9, 2), cue(4004, 200, 3), cue(4004, 200, 3), cue(3000, 150, 3, 2)];
    const w = planWindows(mixed, { videoTrack: 1, duration: 8008, clustersEnd: 300, targetTicks: 4000 });
    expect(w.map((x) => x.start)).toEqual([0, 4004]);
  });

  it('makes one window per GOP for a fixed 4.004 s GOP and a 4 s target', () => {
    const gop = Array.from({ length: 10 }, (_, i) => cue(i * 4004, 1000 + i * 1000, 4));
    const w = planWindows(gop, { videoTrack: 1, duration: 40040, clustersEnd: 11000, targetTicks: 4000 });
    expect(w).toHaveLength(10);
    expect(w.every((x) => x.end - x.start === 4004)).toBe(true);
  });
});

describe('windowIndexAt', () => {
  const w = planWindows([cue(0, 1), cue(4000, 2), cue(8000, 3)], { videoTrack: 1, duration: 12000, clustersEnd: 4, targetTicks: 4000 });
  it('finds the window whose keyframe is at or before t', () => {
    expect(windowIndexAt(w, 0)).toBe(0);
    expect(windowIndexAt(w, 3999)).toBe(0);
    expect(windowIndexAt(w, 4000)).toBe(1);
    expect(windowIndexAt(w, 11000)).toBe(2);
  });
  it('clamps outside the movie', () => {
    expect(windowIndexAt(w, -5)).toBe(0);
    expect(windowIndexAt(w, 99999)).toBe(2);
    expect(windowIndexAt([], 5)).toBe(-1);
  });
});

describe('buffer window math', () => {
  it('removes data further behind than the keep-behind time', () => {
    expect(rangesToRemove([{ start: 0, end: 50 }], 30, 10, 60)).toEqual([{ start: 0, end: 20 }]);
  });
  it('keeps everything when nothing is old or far ahead', () => {
    expect(rangesToRemove([{ start: 25, end: 70 }], 30, 10, 60)).toEqual([]);
  });
  it('removes leftovers far ahead after a backwards seek, and ignores slivers', () => {
    const r = rangesToRemove([{ start: 100, end: 130 }, { start: 1800, end: 1830 }, { start: 19.8, end: 40 }], 30, 10, 60);
    expect(r).toEqual([{ start: 100, end: 130 }, { start: 1800, end: 1830 }]);
  });
  it('produces while under both the time and the byte budget', () => {
    expect(shouldProduce({ current: 10, producedEnd: 30, aheadSec: 30, bytesAhead: 50e6, maxBytesAhead: 90e6 })).toBe(true);
    expect(shouldProduce({ current: 10, producedEnd: 41, aheadSec: 30, bytesAhead: 50e6, maxBytesAhead: 90e6 })).toBe(false);
    expect(shouldProduce({ current: 10, producedEnd: 20, aheadSec: 30, bytesAhead: 95e6, maxBytesAhead: 90e6 })).toBe(false);
  });
  it('counts bytes of windows that end after the current time', () => {
    const a = [{ start: 0, end: 4, bytes: 10 }, { start: 4, end: 8, bytes: 20 }, { start: 8, end: 12, bytes: 30 }];
    expect(bytesAhead(a, 5)).toBe(50);
    expect(bytesAhead(a, 12)).toBe(0);
    // After a seek back: windows past where the owner has filled (beyond a gap) do not count.
    expect(bytesAhead(a, 1, 4)).toBe(10);
    expect(bytesAhead([...a, { start: 40, end: 44, bytes: 1e9 }], 5, 12)).toBe(50);
  });
  it('finds buffered ends and intersects tracks', () => {
    const v = [{ start: 0, end: 10 }, { start: 20, end: 30 }];
    const a = [{ start: 0.02, end: 9 }, { start: 21, end: 40 }];
    expect(bufferedEndAt(v, 5)).toBe(10);
    expect(bufferedEndAt(v, 15)).toBeNull();
    expect(intersectRanges(v, a)).toEqual([{ start: 0.02, end: 9 }, { start: 21, end: 30 }]);
  });
});

describe('audio chunking', () => {
  it('waits for the target, then takes an even number of 1536-sample frames', () => {
    expect(audioChunkFrameCount(100, 250, 1536, false)).toBe(0);
    expect(audioChunkFrameCount(251, 250, 1536, false)).toBe(250);
    expect(audioChunkFrameCount(252, 250, 1536, false)).toBe(252);
  });
  it('flushes everything at the end of the movie', () => {
    expect(audioChunkFrameCount(7, 250, 1536, true)).toBe(7);
  });
  it('needs no alignment for 1024-sample frames', () => {
    expect(audioChunkFrameCount(301, 250, 1024, false)).toBe(301);
  });
});
