// One face for the kinds of files a movie comes in. MKV and WebM are read window by window from their
// index; MP4, M4V and MOV list every single frame, so a window is a list of places in the file.
import type { ByteSource } from './byteSource.ts';
import { type Converter, HEAD_BYTES, NotConvertibleError, TooSlowError, isConvertible, openConverted } from './convert.ts';
import { type WindowFrames, readWindow } from './demux.ts';
import { type MkvFrame, type MkvTrack, MkvError, readMkvInfo } from './mkv.ts';
import { type Mp4Samples, type Mp4Track, readMp4Info } from './mp4Read.ts';
import { isIndexed, readText } from './mkvText.ts';
import { type PlannedWindow, planWindows } from './planner.ts';
import { VIDEO_CODECS, avcConfigFrom, withLengths } from './videoCodecs.ts';

export interface Container {
  kind: 'matroska' | 'mp4' | 'converted';
  tracks: MkvTrack[];
  ticksPerSec: number;
  /** In ticks. */
  duration: number;
  /** Where the movie's data ends, places to start from, and what was read to find out. */
  info: { segmentEnd: number; cues: number; bytesRead: number };
  /** Windows of at least `targetSec`, each starting on a keyframe of this track. */
  windows(video: MkvTrack, audio: MkvTrack | null, targetSec: number): PlannedWindow[];
  /** `src` is the same file; the caller may have wrapped it, to tell its errors apart. */
  read(src: ByteSource, w: PlannedWindow, video: MkvTrack, audio: MkvTrack | null): Promise<WindowFrames>;
  /** Milliseconds a frame may be stored early, when the file says it exactly. */
  reorderMs?(video: MkvTrack): number;
  /** Every frame of a subtitle track, in the order stored. */
  readText?(src: ByteSource, track: MkvTrack, progress: (done: number) => void, signal: AbortSignal): Promise<TextFrame[]>;
  /** Whether that takes a moment, or the whole file has to be gone through. */
  textIndexed?(track: MkvTrack): boolean;
  /** Stops what works in the background for it. */
  dispose?(): void;
}

/** A subtitle as stored. Times in ticks; `end` null where the file doesn't say. */
export interface TextFrame {
  time: number;
  end: number | null;
  data: Uint8Array;
}

export type FileKind = Container['kind'];
export type MakeConverter = (src: ByteSource) => Promise<Converter>;

/** What the first bytes say the file is. */
export function fileKind(head: Uint8Array): FileKind | null {
  if (head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3) return 'matroska';
  const box = String.fromCharCode(...head.subarray(4, 8));
  if (['ftyp', 'moov', 'mdat', 'wide', 'free', 'skip', 'pnot'].includes(box)) return 'mp4';
  return isConvertible(head) ? 'converted' : null;
}

/** In the page: ffmpeg in workers. Loaded only when a film needs it. */
const inPage: MakeConverter = async (src) => {
  if (!src.blob) throw new MkvError('This film has to be converted, which takes the file itself.');
  return (await import('./ffmpegConvert.ts')).createConverter(src.blob);
};

/** Films being converted: the same file opened again gets the same one until it is disposed of. */
const converting = new WeakMap<ByteSource, Promise<Container>>();

async function openForConverting(src: ByteSource, convert: MakeConverter): Promise<Container> {
  const converter = await convert(src).catch((e: Error) => Promise.reject(new NotConvertibleError(e.message)));
  const forget = () => {
    converting.delete(src);
    converter.dispose();
  };
  try {
    return { ...(await openConverted(converter, openMp4)), dispose: forget };
  } catch (e) {
    forget();
    throw e instanceof TooSlowError ? e : new NotConvertibleError((e as Error).message);
  }
}

export async function openContainer(src: ByteSource, convert: MakeConverter = inPage): Promise<Container> {
  const known = converting.get(src);
  if (known) return known;
  const kind = fileKind(await src.read(0, Math.min(HEAD_BYTES, src.size)));
  if (!kind) throw new MkvError('Not a kind of file this player knows.');
  if (kind !== 'converted') {
    const file = await (kind === 'matroska' ? openMatroska(src) : openMp4(src));
    const videos = file.tracks.filter((t) => t.type === 1);
    if (!videos.length || videos.some((t) => t.encrypted || VIDEO_CODECS.includes(t.codecId))) return file;
  }
  const opened = openForConverting(src, convert);
  converting.set(src, opened);
  opened.catch(() => converting.delete(src));
  return opened;
}

async function openMatroska(src: ByteSource): Promise<Container> {
  const info = await readMkvInfo(src);
  const ticksPerSec = 1e9 / info.timestampScaleNs;
  const whole = (stored: MkvFrame, t: MkvTrack | null) => {
    const f = t?.delayNs ? { ...stored, time: stored.time - t.delayNs / info.timestampScaleNs } : stored;
    const p = t?.strippedPrefix;
    if (!p?.length) return f;
    const data = new Uint8Array(p.length + f.data.length);
    data.set(p);
    data.set(f.data, p.length);
    return { ...f, data };
  };
  // Recorders leave the codec's data out and put start codes between a frame's parts.
  const bare = info.tracks.find((t) => t.type === 1 && t.codecId === 'V_MPEG4/ISO/AVC' && !t.codecPrivate);
  if (bare) {
    const first = info.cues.find((c) => c.track === bare.number);
    const [w] = first ? planWindows([first], { videoTrack: bare.number, duration: info.duration, clustersEnd: info.cues.find((c) => c.clusterPos > first.clusterPos)?.clusterPos ?? info.clustersEnd, targetTicks: 0 }) : [];
    const frame = w && (await readWindow(src, w, { videoTrack: bare.number, audioTrack: -1, laceDurations: new Map() })).video[0];
    bare.codecPrivate = (frame && avcConfigFrom(frame.data)) ?? undefined;
  }
  const packed = (f: MkvFrame): MkvFrame => (bare ? { ...f, data: withLengths(f.data) } : f);
  return {
    kind: 'matroska',
    tracks: info.tracks,
    ticksPerSec,
    duration: info.duration,
    info: { segmentEnd: info.segmentEnd, cues: info.cues.length, bytesRead: info.bytesRead },
    windows: (video, _audio, targetSec) => planWindows(info.cues, { videoTrack: video.number, duration: info.duration, clustersEnd: info.clustersEnd, targetTicks: targetSec * ticksPerSec }),
    async read(src, w, video, audio) {
      const laceDurations = new Map(audio ? [[audio.number, (audio.defaultDurationNs ?? 0) / info.timestampScaleNs]] : []);
      const r = await readWindow(src, w, { videoTrack: video.number, audioTrack: audio?.number ?? -1, laceDurations });
      return { ...r, video: r.video.map((f) => packed(whole(f, video))), audio: r.audio.map((f) => whole(f, audio)) };
    },
    async readText(src, track, progress, signal) {
      const frames = await readText(src, info, track.number, progress, signal);
      const p = track.strippedPrefix;
      return p?.length ? frames.map((f) => ({ ...f, data: Uint8Array.of(...p, ...f.data) })) : frames;
    },
    textIndexed: (track) => isIndexed(info, track.number),
  };
}

const MP4_TICKS = 1e6;
/** Parts of the file this close together are read in one go. */
const GAP_BYTES = 512 * 1024;

interface Range {
  from: number;
  to: number;
}
interface Mp4Window extends PlannedWindow {
  video: Range;
  audio: Range;
}

const asTrack = (t: Mp4Track): MkvTrack => ({
  number: t.id,
  type: t.kind === 'video' ? 1 : t.kind === 'audio' ? 2 : 17,
  name: t.name,
  codecId: t.codecId,
  codecPrivate: t.codecPrivate,
  hasContentEncoding: false,
  encrypted: t.encrypted,
  isDefault: t.enabled,
  language: t.language,
  dolbyVision: t.dolbyVision,
  defaultDurationNs: t.kind === 'video' ? usualStep(t.samples) * 1000 : undefined,
  video: t.video && { width: t.video.width, height: t.video.height, turn: t.video.turn, colour: t.video.colour && { primaries: t.video.colour.primaries, transferCharacteristics: t.video.colour.transfer, matrixCoefficients: t.video.colour.matrix, range: t.video.colour.fullRange ? 2 : 1 } },
  audio: t.audio,
});

/** Time from one picture to the next, in microseconds: the middle one of the first few hundred. */
function usualStep(s: Mp4Samples): number {
  const times = [...s.time.subarray(0, Math.min(s.count, 400))].sort((a, b) => a - b);
  const steps = times.slice(1).map((t, i) => t - times[i]).filter((d) => d > 0).sort((a, b) => a - b);
  return steps[steps.length >> 1] ?? 41_708;
}

/** The first sample at or after a time; sound is stored in order. */
function firstAt(s: Mp4Samples, time: number): number {
  let lo = 0;
  let hi = s.count;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (s.time[mid] < time) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

async function openMp4(src: ByteSource): Promise<Container> {
  let bytesRead = 0;
  const counted: ByteSource = {
    size: src.size,
    async read(offset, length) {
      const b = await src.read(offset, length);
      bytesRead += b.length;
      return b;
    },
  };
  const info = await readMp4Info(counted);
  const tracks = info.tracks.filter((t) => t.samples.count);
  const samplesOf = new Map(tracks.map((t) => [t.id, t.samples]));
  const duration = Math.round(info.duration * MP4_TICKS);

  return {
    kind: 'mp4',
    tracks: tracks.map(asTrack),
    ticksPerSec: MP4_TICKS,
    duration,
    info: { segmentEnd: src.size, cues: tracks.find((t) => t.kind === 'video')?.samples.sync.reduce((n, s) => n + s, 0) ?? 0, bytesRead },
    windows(video, audio, targetSec) {
      const v = samplesOf.get(video.number)!;
      const a = audio ? samplesOf.get(audio.number)! : null;
      const starts: number[] = [];
      for (let i = 0; i < v.count; i++) {
        if (v.sync[i] && (!starts.length || v.time[i] - v.time[starts[starts.length - 1]] >= targetSec * MP4_TICKS)) starts.push(i);
      }
      return starts.map((from, index): Mp4Window => {
        const last = index === starts.length - 1;
        const to = last ? v.count : starts[index + 1];
        const start = v.time[from];
        const end = last ? Math.max(duration, start + 1) : v.time[to];
        const sound = a ? { from: index ? firstAt(a, start) : 0, to: last ? a.count : firstAt(a, end) } : { from: 0, to: 0 };
        let bytes = 0;
        for (let i = from; i < to; i++) bytes += v.size[i];
        if (a) for (let i = sound.from; i < sound.to; i++) bytes += a.size[i];
        return { index, start, end, byteStart: v.offset[from], byteEnd: v.offset[from] + bytes, video: { from, to }, audio: sound };
      });
    },
    async read(src, w, video, audio) {
      const { video: vr, audio: ar } = w as Mp4Window;
      const t0 = performance.now();
      const list = [
        { s: samplesOf.get(video.number)!, r: vr, track: video.number },
        ...(audio ? [{ s: samplesOf.get(audio.number)!, r: ar, track: audio.number }] : []),
      ].flatMap(({ s, r, track }) => Array.from({ length: r.to - r.from }, (_, k) => ({ s, i: r.from + k, track, at: s.offset[r.from + k], end: s.offset[r.from + k] + s.size[r.from + k] })));
      const parts: { at: number; end: number; buf?: Uint8Array<ArrayBuffer> }[] = [];
      const placed = new Map<(typeof list)[number], (typeof parts)[number]>();
      for (const x of [...list].sort((p, q) => p.at - q.at)) {
        let part = parts[parts.length - 1];
        if (!part || x.at > part.end + GAP_BYTES) parts.push((part = { at: x.at, end: x.end }));
        part.end = Math.max(part.end, x.end);
        placed.set(x, part);
      }
      await Promise.all(parts.map(async (p) => void (p.buf = await src.read(p.at, p.end - p.at))));
      const t1 = performance.now();
      const frames = list.map((x): MkvFrame => {
        const p = placed.get(x)!;
        const data = p.buf!.subarray(x.at - p.at, x.end - p.at);
        if (data.length !== x.end - x.at) throw new MkvError('The file ends before its last frames: it was not copied or downloaded completely.');
        return { track: x.track, time: x.s.time[x.i], keyframe: x.s.sync[x.i] === 1, blockPos: x.at, data };
      });
      const n = vr.to - vr.from;
      return { video: frames.slice(0, n), audio: frames.slice(n), bytes: parts.reduce((sum, p) => sum + p.end - p.at, 0), readMs: t1 - t0, parseMs: performance.now() - t1 };
    },
    async readText(src, track, progress, signal) {
      const s = samplesOf.get(track.number)!;
      const out: TextFrame[] = [];
      // Small and all over the file: a few dozen at a time.
      for (let i = 0; i < s.count; i += 32) {
        signal.throwIfAborted();
        const some = Array.from({ length: Math.min(32, s.count - i) }, (_, k) => i + k);
        out.push(...(await Promise.all(some.map(async (k) => ({ time: s.time[k], end: k + 1 < s.count ? s.time[k + 1] : null, data: await src.read(s.offset[k], Math.min(s.size[k], 1e6)) })))));
        progress(Math.min(1, (i + 32) / s.count));
      }
      return out;
    },
    textIndexed: () => true,
    reorderMs(video) {
      const { time, count } = samplesOf.get(video.number)!;
      const sorted = time.slice(0, count).sort();
      let most = 0;
      for (let i = 0; i < count; i++) most = Math.max(most, sorted[i] - time[i]);
      return Math.min(2000, most / 1000);
    },
  };
}
