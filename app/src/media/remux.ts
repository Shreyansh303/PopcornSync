// Turns demuxed MKV frames into MP4 samples with decode timestamps.
import type { Sample } from './mp4.ts';

export interface VideoFrameIn {
  /** Presentation time in track timescale units (already offset onto the MSE timeline). */
  pts: number;
  keyframe: boolean;
  data: Uint8Array;
}

export interface VideoRun {
  baseDts: number;
  samples: Sample[];
  /** Largest (sortedPts[i] - pts[i]) seen: the reorder delay this window needs. */
  neededDelay: number;
  /** Samples where pts < dts would have happened (cto clamped to 0). Should be 0. */
  ctoViolations: number;
}

/**
 * MKV stores presentation times only. MP4 needs decode times: the i-th decode time is the i-th
 * smallest presentation time minus a constant delay, which keeps DTS increasing, continuous
 * across windows (next window's first DTS = its keyframe PTS - delay) and never after PTS
 * as long as delay covers the stream's reordering.
 */
export function videoRun(frames: readonly VideoFrameIn[], windowEndPts: number, delay: number, fallbackDuration: number): VideoRun {
  const n = frames.length;
  const sorted = frames.map((f) => f.pts).sort((a, b) => a - b);
  const samples: Sample[] = [];
  let neededDelay = 0;
  let ctoViolations = 0;
  for (let i = 0; i < n; i++) {
    const dts = sorted[i] - delay;
    const nextDts = i + 1 < n ? sorted[i + 1] - delay : windowEndPts - delay;
    let duration = nextDts - dts;
    if (duration <= 0) duration = fallbackDuration;
    let cto = frames[i].pts - dts;
    neededDelay = Math.max(neededDelay, sorted[i] - frames[i].pts);
    if (cto < 0) {
      ctoViolations++;
      cto = 0;
    }
    samples.push({ data: frames[i].data, duration, cto, keyframe: frames[i].keyframe });
  }
  return { baseDts: n ? sorted[0] - delay : 0, samples, neededDelay, ctoViolations };
}

/**
 * AAC frames from ffmpeg's encoder: frame j holds input samples [(j - 1) * 1024, j * 1024), the
 * first frame being encoder priming. inputStart is the time of the first input sample (in
 * samples on the MSE timeline). Frames that would start before 0 are dropped.
 */
export function aacRun(frames: readonly Uint8Array[], inputStart: number, priming = 1024): { baseDts: number; samples: Sample[] } {
  const samples: Sample[] = [];
  let baseDts = -1;
  for (let j = 0; j < frames.length; j++) {
    const t = inputStart - priming + j * 1024;
    if (t < 0) continue;
    if (baseDts < 0) baseDts = t;
    samples.push({ data: frames[j], duration: 1024, cto: 0, keyframe: true });
  }
  return { baseDts: Math.max(0, baseDts), samples };
}
