// Reads one planned window from the file and returns its video and audio frames.
import type { ByteSource } from './byteSource.ts';
import { type MkvFrame, MkvError, parseClusters } from './mkv.ts';
import type { PlannedWindow } from './planner.ts';

export interface WindowFrames {
  /** Video frames in decode order, starting with the window's keyframe. */
  video: MkvFrame[];
  /** Audio frames stored in the window's byte range, in file order. */
  audio: MkvFrame[];
  bytes: number;
  readMs: number;
  parseMs: number;
}

export interface ReadWindowOptions {
  videoTrack: number;
  audioTrack: number;
  laceDurations: ReadonlyMap<number, number>;
}

/**
 * Frames are attributed to a window by file position: from its keyframe block up to the next
 * window's keyframe block. Reading windows back to back therefore returns every block exactly once.
 * Note: frames hold views into the window's read buffer; copy anything kept past the window.
 */
export async function readWindow(src: ByteSource, w: PlannedWindow, opts: ReadWindowOptions): Promise<WindowFrames> {
  const t0 = performance.now();
  const buf = await src.read(w.byteStart, w.byteEnd - w.byteStart);
  const t1 = performance.now();
  const { frames } = parseClusters(buf, w.byteStart, { laceDurations: opts.laceDurations, stopAt: w.nextCue });
  const k = frames.findIndex((f) => f.track === opts.videoTrack && f.keyframe && f.time >= w.start);
  if (k < 0) throw new MkvError(`No video keyframe found in window ${w.index} (bytes ${w.byteStart}-${w.byteEnd}).`);
  const startPos = frames[k].blockPos;
  const video: MkvFrame[] = [];
  const audio: MkvFrame[] = [];
  for (let i = k; i < frames.length; i++) {
    const f = frames[i];
    if (f.blockPos < startPos) continue;
    if (f.track === opts.videoTrack) video.push(f);
    else if (f.track === opts.audioTrack) audio.push(f);
  }
  // Blocks stored before the keyframe (frames[0..k)) belong to the previous window, which read up to here.
  return { video, audio, bytes: buf.length, readMs: t1 - t0, parseMs: performance.now() - t1 };
}
