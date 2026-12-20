// Pure planning logic: keyframe-aligned windows, window lookup, buffer ahead/behind math.
import type { CuePoint } from './mkv.ts';

export interface PlannedWindow {
  index: number;
  /** Start (a video keyframe) and end, in Segment ticks. */
  start: number;
  end: number;
  /** Absolute file byte range to read. */
  byteStart: number;
  byteEnd: number;
  /** Where the next window's keyframe sits, so the reader can stop exactly there. */
  nextCue?: { clusterPos: number; relativePos?: number };
}

/** Slack added past the next keyframe's cluster position: room for its Cluster header (ID + size). */
export const CLUSTER_HEADER_SLACK = 16;

/**
 * Groups the video track's cue points into windows of at least targetTicks, each starting on a
 * keyframe. Window i covers [cue[a].time, cue[b].time) and reads bytes from cue[a]'s cluster up
 * to cue[b]'s keyframe block.
 */
export function planWindows(
  cues: readonly CuePoint[],
  opts: { videoTrack: number; duration: number; clustersEnd: number; targetTicks: number },
): PlannedWindow[] {
  let list = cues.filter((c) => c.track === opts.videoTrack);
  if (!list.length) list = [...cues];
  list.sort((a, b) => a.time - b.time);
  const points: CuePoint[] = [];
  for (const c of list) {
    const prev = points[points.length - 1];
    if (prev && prev.time === c.time) continue;
    if (prev && c.clusterPos < prev.clusterPos) continue; // out-of-order index entry
    points.push(c);
  }
  const out: PlannedWindow[] = [];
  let i = 0;
  while (i < points.length) {
    let j = i + 1;
    while (j < points.length && points[j].time - points[i].time < opts.targetTicks) j++;
    const next = points[j];
    const end = next ? next.time : Math.max(opts.duration, points[i].time + 1);
    let byteEnd = opts.clustersEnd;
    if (next) {
      byteEnd = next.relativePos !== undefined ? next.clusterPos + CLUSTER_HEADER_SLACK + next.relativePos : next.clusterPos;
      byteEnd = Math.min(byteEnd, opts.clustersEnd);
    }
    out.push({
      index: out.length,
      start: points[i].time,
      end,
      byteStart: points[i].clusterPos,
      byteEnd,
      nextCue: next ? { clusterPos: next.clusterPos, relativePos: next.relativePos } : undefined,
    });
    i = j;
  }
  return out;
}

/** Index of the window containing time t (ticks). Clamps to the first/last window. */
export function windowIndexAt(windows: readonly PlannedWindow[], t: number): number {
  let lo = 0;
  let hi = windows.length - 1;
  if (hi < 0) return -1;
  if (t <= windows[0].start) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (windows[mid].start <= t) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

export interface TimeRange {
  start: number;
  end: number;
}

/**
 * Ranges (seconds) to remove from a SourceBuffer: everything older than current - behind and
 * everything newer than current + aheadKeep (left over from before a backwards seek).
 * behind should exceed one GOP so removal never reaches the GOP being decoded.
 */
export function rangesToRemove(buffered: readonly TimeRange[], current: number, behind: number, aheadKeep: number, minSize = 0.5): TimeRange[] {
  const out: TimeRange[] = [];
  const lowCut = current - behind;
  const highCut = current + aheadKeep;
  for (const r of buffered) {
    if (r.start < lowCut) {
      const end = Math.min(r.end, lowCut);
      if (end - r.start >= minSize) out.push({ start: r.start, end });
    }
    if (r.end > highCut) {
      const start = Math.max(r.start, highCut);
      if (r.end - start >= minSize) out.push({ start, end: r.end });
    }
  }
  return out;
}

/** End of the buffered range containing t (with a small tolerance), or null if t is not buffered. */
export function bufferedEndAt(buffered: readonly TimeRange[], t: number, tolerance = 0.1): number | null {
  for (const r of buffered) if (t >= r.start - tolerance && t < r.end) return r.end;
  return null;
}

/** Intersection of two sets of ranges (video and audio buffered). */
export function intersectRanges(a: readonly TimeRange[], b: readonly TimeRange[]): TimeRange[] {
  const out: TimeRange[] = [];
  for (const x of a) {
    for (const y of b) {
      const start = Math.max(x.start, y.start);
      const end = Math.min(x.end, y.end);
      if (end > start) out.push({ start, end });
    }
  }
  return out.sort((p, q) => p.start - q.start);
}

export interface AppendedWindow {
  start: number;
  end: number;
  bytes: number;
}

/**
 * Bytes of appended windows that end after the current time and start before `until` (what still sits
 * ahead in the buffer, up to where the owner has filled it). Pass the owner's produced end as `until`:
 * after a seek back, data left further ahead (past a gap) must not stop the gap from being filled.
 */
export function bytesAhead(appended: readonly AppendedWindow[], current: number, until = Infinity): number {
  let sum = 0;
  for (const w of appended) if (w.end > current && w.start < until) sum += w.bytes;
  return sum;
}

export function shouldProduce(s: { current: number; producedEnd: number; aheadSec: number; bytesAhead: number; maxBytesAhead: number }): boolean {
  return s.producedEnd - s.current < s.aheadSec && s.bytesAhead < s.maxBytesAhead;
}

function gcd(a: number, b: number): number {
  while (b) [a, b] = [b, a % b];
  return a;
}

/**
 * How many source audio frames to hand to the encoder now. Counts are kept to multiples where
 * frames * samplesPerFrame is a whole number of AAC frames (1024 samples): then each chunk ends
 * exactly on an AAC frame boundary and chunks join without partial frames. For 1536-sample
 * E-AC-3 frames that means even counts.
 */
export function audioChunkFrameCount(available: number, targetFrames: number, samplesPerFrame: number, final: boolean): number {
  if (final) return available;
  if (available < targetFrames) return 0;
  const step = 1024 / gcd(samplesPerFrame, 1024);
  return available - (available % step);
}

export function audioAlignStep(samplesPerFrame: number): number {
  return 1024 / gcd(samplesPerFrame, 1024);
}
