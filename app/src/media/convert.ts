// Films whose picture Chrome can't decode (Xvid and DivX, MPEG-2, WMV) or whose file can't be read
// window by window (AVI, MPEG, TS, WMV, FLV): ffmpeg makes H.264 and plain sound out of them, a few
// seconds at a time, while they play. To everything after it this is a container like the others.
import type { ByteSource } from './byteSource.ts';
import type { Container } from './container.ts';
import type { WindowFrames } from './demux.ts';
import { MkvError, type MkvTrack } from './mkv.ts';
import type { PlannedWindow } from './planner.ts';

/** One run of ffmpeg on the movie: the file named `out` comes back, or without one what it printed. */
export interface ConvertJob {
  args: string[];
  out?: string;
}

/** ffmpeg with the movie's file in reach, under `path`. Runs up to `workers` jobs at a time. */
export interface Converter {
  readonly path: string;
  readonly workers: number;
  run(job: ConvertJob): Promise<Uint8Array>;
  dispose(): void;
}

/** This laptop would convert the film slower than it plays. */
export class TooSlowError extends Error {
  readonly speed: number;
  constructor(speed: number) {
    super(`Converting runs at ${speed.toFixed(1)} times the speed of the film, which leaves no room.`);
    this.name = 'TooSlowError';
    this.speed = speed;
  }
}

/** ffmpeg can't make anything of the film either. */
export class NotConvertibleError extends Error {
  constructor(why: string) {
    super(`This film could not be converted: ${why}`);
    this.name = 'NotConvertibleError';
  }
}

const WINDOW_SEC = 4;
const TICKS = 1e6;
/** Decoded before each window and thrown away: sound decoders and filters need a run-up. */
const RUN_UP_SEC = 1;
const MIN_SPEED = 1.5;
/** The sound goes out as 192 kbit/s AAC. */
const SOUND_BYTES_PER_SEC = 24_000;

const ascii = (b: Uint8Array, at: number, n: number) => String.fromCharCode(...b.subarray(at, at + n));

/** How much of the file's start `isConvertible` wants to see. */
export const HEAD_BYTES = 400;

export function isConvertible(head: Uint8Array): boolean {
  if (ascii(head, 0, 4) === 'RIFF' && ascii(head, 8, 3) === 'AVI') return true;
  if (ascii(head, 0, 3) === 'FLV' || ascii(head, 0, 4) === 'OggS') return true;
  if (head[0] === 0x30 && head[1] === 0x26 && head[2] === 0xb2 && head[3] === 0x75) return true; // WMV, ASF
  if (head[0] === 0 && head[1] === 0 && head[2] === 1 && (head[3] === 0xba || head[3] === 0xb3)) return true; // MPG, VOB
  return (head[0] === 0x47 && head[188] === 0x47 && head[376] === 0x47) || (head[4] === 0x47 && head[196] === 0x47 && head[388] === 0x47); // TS, M2TS
}

/** "Duration: 01:42:07.35" in what ffmpeg prints about a file. */
export function durationIn(log: string): number | null {
  const m = /Duration: (\d+):(\d\d):(\d\d(?:\.\d+)?)/.exec(log);
  const sec = m ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3]) : 0;
  return sec > 0 ? sec : null;
}

const OUT = 'out.mov';

/**
 * `sec` seconds of the film from second `from` on, starting at 0. The cut is made by the film's own clock
 * after decoding: ffmpeg's own way (-ss) moves an AVI's sound by up to half a packet, differently each time.
 */
export function convertArgs(path: string, from: number, sec: number): string[] {
  const cut = `start=${from}:end=${(from + sec).toFixed(6)}`;
  // Interlaced pictures are made whole, pixels square and sides even.
  const picture = `yadif=deint=interlaced,settb=1/1000000,trim=${cut},setpts=PTS-${from}/TB,scale=trunc(iw*sar/2)*2:trunc(ih/2)*2,setsar=1,format=yuv420p`;
  return [
    '-hide_banner', '-nostdin', '-y', '-copyts', '-start_at_zero', '-noaccurate_seek', '-ss', Math.max(0, from - RUN_UP_SEC).toFixed(3), '-i', path,
    '-map', '0:V:0', '-map', '0:a:0?', '-sn', '-dn', '-map_metadata', '-1',
    '-vf', picture, '-af', `atrim=${cut},asetpts=PTS-${from}/TB`,
    '-c:v', 'libx264', '-preset', 'ultrafast', '-crf', '20', '-maxrate', '20M', '-bufsize', '40M', '-threads', '1', '-x264-params', 'keyint=infinite:scenecut=0',
    '-c:a', 'pcm_s16le', '-ac', '2', '-f', 'mov', OUT,
  ];
}

const inMemory = (b: Uint8Array): ByteSource => ({ size: b.length, read: async (at, n) => b.slice(at, at + n) });

interface Piece {
  frames: WindowFrames;
  video: MkvTrack;
  audio: MkvTrack | null;
}

const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);

/** The parameter sets in an avcC, each with its length in front, as frames carry them. */
function setsOf(avcC: Uint8Array): Uint8Array {
  const out: number[] = [];
  let at = 5;
  for (const mask of [31, 255]) {
    for (let n = avcC[at++] & mask; n > 0; n--) {
      const len = (avcC[at] << 8) | avcC[at + 1];
      out.push(0, 0, ...avcC.subarray(at, at + 2 + len));
      at += 2 + len;
    }
  }
  return Uint8Array.from(out);
}

export async function openConverted(converter: Converter, open: (src: ByteSource) => Promise<Container>): Promise<Container> {
  const durationSec = durationIn(new TextDecoder().decode(await converter.run({ args: ['-hide_banner', '-nostdin', '-i', converter.path] })));
  if (!durationSec) throw new MkvError('ffmpeg can’t say how long this film is.');
  // A rest of under a second goes to the window before it.
  const count = Math.max(1, Math.ceil((durationSec - 1) / WINDOW_SEC));
  const windows = Array.from({ length: count }, (_, index): PlannedWindow => ({ index, start: index * WINDOW_SEC * TICKS, end: Math.round((index === count - 1 ? durationSec : (index + 1) * WINDOW_SEC) * TICKS), byteStart: 0, byteEnd: 0 }));

  const take = async (w: PlannedWindow): Promise<Piece | null> => {
    const from = w.start / TICKS;
    const file = inMemory(await converter.run({ args: convertArgs(converter.path, from, (w.end - w.start) / TICKS), out: OUT }));
    const made = await open(file);
    const video = made.tracks.find((t) => t.type === 1);
    const audio = made.tracks.find((t) => t.type === 2) ?? null;
    if (!video) return null;
    const [all] = made.windows(video, audio, Infinity);
    const r = await made.read(file, all, video, audio);
    const moved = (f: (typeof r.video)[number]) => ({ ...f, time: f.time + w.start });
    // The first picture starts the window, also when the film's own next frame is a few ms away.
    return { video, audio, frames: { ...r, video: r.video.map((f, i) => (i ? moved(f) : { ...f, time: w.start })), audio: r.audio.map(moved) } };
  };

  // The windows made last, and the next ones already on their way.
  const pieces = new Map<number, Promise<Piece | null>>();
  const piece = (index: number) => {
    const p = pieces.get(index) ?? take(windows[index]);
    pieces.delete(index);
    pieces.set(index, p);
    p.catch(() => pieces.get(index) === p && pieces.delete(index));
    for (const old of pieces.keys()) {
      if (pieces.size <= converter.workers + 3) break;
      pieces.delete(old);
    }
    return p;
  };

  // The beginning says what comes out; the middle, how fast (a beginning is often black).
  const middle = count >> 1;
  const t0 = performance.now();
  const [first, sample] = await Promise.all([piece(0), piece(middle)]);
  if (!first) throw new MkvError('No picture came out of this film.');
  const parallel = middle ? 2 : 1;
  const speed = (converter.workers * WINDOW_SEC * parallel) / Math.min(converter.workers, parallel) / ((performance.now() - t0) / 1000);
  if (count > 2 && speed < MIN_SPEED) throw new TooSlowError(speed);

  // What is sent is what comes out, not what the file holds. Its size as far as the middle tells it.
  const w = windows[middle];
  const perTick = (((sample ?? first).frames.video.reduce((n, f) => n + f.data.length, 0) / (w.end - w.start)) * TICKS + SOUND_BYTES_PER_SEC) / TICKS;
  for (const x of windows) {
    x.byteStart = Math.round(x.start * perTick);
    x.byteEnd = Math.round(x.end * perTick);
  }

  const config = first.video.codecPrivate!;
  return {
    kind: 'converted',
    tracks: first.audio ? [first.video, first.audio] : [first.video],
    ticksPerSec: TICKS,
    duration: Math.round(durationSec * TICKS),
    info: { segmentEnd: windows[count - 1].byteEnd, cues: count, bytesRead: 0 },
    windows: () => windows,
    async read(_src, w) {
      const p = piece(w.index);
      for (let i = 1; i < converter.workers; i++) if (w.index + i < count) void piece(w.index + i).catch(() => undefined);
      let got = await p;
      let still = false;
      if (!got) {
        // The sound goes on after the picture: the last picture there was stays.
        for (let i = w.index - 1; i >= 0 && !got; i--) got = await piece(i);
        still = true;
      }
      if (!got) throw new MkvError('No picture came out of this film.');
      const { frames, video } = got;
      if (still) return { ...frames, video: frames.video.slice(0, 1).map((f) => ({ ...f, time: w.start })), audio: [] };
      if (same(video.codecPrivate!, config)) return frames;
      const sets = setsOf(video.codecPrivate!);
      const [head, ...rest] = frames.video;
      const data = new Uint8Array(sets.length + head.data.length);
      data.set(sets);
      data.set(head.data, sets.length);
      return { ...frames, video: [{ ...head, data }, ...rest] };
    },
    reorderMs: () => 0,
    dispose: () => converter.dispose(),
  };
}
