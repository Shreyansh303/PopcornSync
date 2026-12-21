// MseSink's playhead nudge against stand-ins for MediaSource, SourceBuffer and <video> (no MSE in
// Node). After a seek the playhead can sit just before the first playable time (video starts at the
// keyframe, audio a little later); placePlayhead then seeks a little ahead. A real seek that arrives
// while that nudge is in flight must win, and playback must never stay stuck.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { MseSink, type SinkWindow } from './mseSink.ts';
import type { StreamHeader } from './streamHeader.ts';

/** Which time range each appended segment covers (the stand-in buffers know nothing of fMP4). */
const rangeOf = new WeakMap<Uint8Array, [number, number]>();

class FakeRanges {
  readonly list: [number, number][];
  constructor(list: [number, number][]) {
    this.list = list;
  }
  get length() {
    return this.list.length;
  }
  start(i: number) {
    return this.list[i][0];
  }
  end(i: number) {
    return this.list[i][1];
  }
}

class FakeSourceBuffer extends EventTarget {
  mode = 'segments';
  updating = false;
  appendWindowStart = 0;
  appendWindowEnd = Infinity;
  private ranges: [number, number][] = [];
  get buffered() {
    return new FakeRanges(this.ranges.map((r) => [...r] as [number, number]));
  }
  appendBuffer(data: Uint8Array) {
    this.updating = true;
    setTimeout(() => {
      const r = rangeOf.get(data);
      if (r) {
        const s = Math.max(r[0], this.appendWindowStart);
        const e = Math.min(r[1], this.appendWindowEnd);
        if (e > s) this.ranges = [...this.ranges, [s, e] as [number, number]].sort((a, b) => a[0] - b[0]);
      }
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    }, 0);
  }
  remove(_s: number, _e: number) {
    this.updating = true;
    setTimeout(() => {
      this.updating = false;
      this.dispatchEvent(new Event('updateend'));
    }, 0);
  }
}

class FakeMediaSource extends EventTarget {
  readyState = 'open';
  duration = NaN;
  readonly buffers: FakeSourceBuffer[] = [];
  addSourceBuffer() {
    const sb = new FakeSourceBuffer();
    this.buffers.push(sb);
    return sb;
  }
  endOfStream() {
    this.readyState = 'ended';
  }
}

/** A <video> that seeks like the spec says: `seeking` true at once, `seeking` event queued, `seeked` when the test says. */
class FakeVideo extends EventTarget {
  private t = 0;
  seeking = false;
  paused = true;
  readyState = 1;
  private ms: FakeMediaSource | null = null;
  get currentTime() {
    return this.t;
  }
  set currentTime(v: number) {
    this.t = v;
    this.seeking = true;
    queueMicrotask(() => this.dispatchEvent(new Event('seeking')));
  }
  set src(url: string) {
    this.ms = sources.get(url) ?? null;
    queueMicrotask(() => this.ms?.dispatchEvent(new Event('sourceopen')));
  }
  get src() {
    return '';
  }
  /** The current seek completes (an earlier one it replaced never fires seeked, as in the spec). */
  completeSeek() {
    this.seeking = false;
    this.readyState = 4;
    this.dispatchEvent(new Event('seeked'));
  }
  play() {
    this.paused = false;
    return Promise.resolve();
  }
  pause() {
    this.paused = true;
  }
  removeAttribute() {}
  load() {}
}

const sources = new Map<string, FakeMediaSource>();
let urlN = 0;
const realCreate = URL.createObjectURL;
const realRevoke = URL.revokeObjectURL;
const g = globalThis as unknown as { MediaSource?: unknown };
const realMs = g.MediaSource;

beforeEach(() => {
  g.MediaSource = FakeMediaSource;
  URL.createObjectURL = ((ms: FakeMediaSource) => {
    const url = `blob:fake/${++urlN}`;
    sources.set(url, ms);
    return url;
  }) as unknown as typeof URL.createObjectURL;
  URL.revokeObjectURL = () => undefined;
});
afterEach(() => {
  g.MediaSource = realMs;
  URL.createObjectURL = realCreate;
  URL.revokeObjectURL = realRevoke;
});

const OFFSET = 0.1;
const header: StreamHeader = {
  version: 1,
  videoCodec: 'hvc1.2.4.L150.90',
  audioCodec: 'mp4a.40.2',
  offsetSec: OFFSET,
  durationSec: 400,
  width: 1920,
  height: 1080,
  frameRate: 24,
  bitrate: 1e6,
  colour: null,
  windows: Array.from({ length: 100 }, (_, i) => ({ startSec: i * 4, durationSec: 4, sourceBytes: 1 })),
  initVideo: new Uint8Array(1),
  initAudio: new Uint8Array(1),
};

/** Window i: video from its keyframe, audio from `audioLateSec` later (MSE timeline). */
function windowAt(i: number, audioLateSec = 0.2): SinkWindow {
  const start = i * 4 + OFFSET;
  const end = start + 4;
  const video = new Uint8Array(1);
  const audio = new Uint8Array(1);
  rangeOf.set(video, [start, end]);
  rangeOf.set(audio, [start + audioLateSec, end]);
  return { start, end, videoSegment: video, audioChunks: [{ segment: audio, appendStart: start + audioLateSec, appendEnd: end }] };
}

const tick = () => new Promise((r) => setTimeout(r, 0));

async function openSink() {
  const video = new FakeVideo();
  const outside: number[] = [];
  const sink = new MseSink(video as unknown as HTMLVideoElement, header, { onSeekOutsideBuffer: (sec) => outside.push(Math.round(sec * 1000) / 1000), autoplay: () => false });
  await sink.open();
  await sink.appendInit();
  return { video, sink, outside };
}

/** Seeks to movie second `sec` and appends the window there, as the pump would. */
async function seekAndFill(t: Awaited<ReturnType<typeof openSink>>, sec: number, audioLateSec = 0.2) {
  t.sink.seekTo(sec);
  await tick();
  const gen = t.sink.generation;
  await t.sink.appendWindow(windowAt(Math.floor(sec / 4), audioLateSec), gen);
  t.sink.windowAppended();
}

describe('MseSink playhead nudge', () => {
  it('nudges a playhead that sits before the first audio to where both video and audio are', async () => {
    const t = await openSink();
    await seekAndFill(t, 40.05); // window 10 starts at 40 (movie); audio from 40.2
    expect(t.outside).toEqual([40.05]);
    expect(t.video.currentTime).toBeCloseTo(40.2 + OFFSET + 0.001, 6); // the nudge
    await tick();
    t.video.completeSeek();
    expect(t.outside).toEqual([40.05]); // the nudge itself is not a seek outside the buffer
  });

  it('a seek that arrives while the nudge is in flight wins (sink.seekTo)', async () => {
    const t = await openSink();
    await seekAndFill(t, 40.05);
    expect(t.video.seeking).toBe(true); // the nudge's seek has not completed
    t.sink.seekTo(200); // a remote seek, tens of ms later
    await tick();
    expect(t.outside.at(-1)).toBe(200); // the pump is told to fetch at 200
    const gen = t.sink.generation;
    await t.sink.appendWindow(windowAt(50, 0), gen);
    t.sink.windowAppended();
    t.video.completeSeek(); // only the last seek completes; the nudge's seeked never fires
    // Not stuck: later seeks still go through.
    t.sink.seekTo(300);
    await tick();
    expect(t.outside.at(-1)).toBe(300);
  });

  it('a seek set directly on the element during the nudge (native controls) also wins', async () => {
    const t = await openSink();
    await seekAndFill(t, 40.05);
    t.video.currentTime = 120 + OFFSET;
    await tick();
    expect(t.outside.at(-1)).toBe(120);
    t.video.completeSeek();
    t.sink.seekTo(250);
    await tick();
    expect(t.outside.at(-1)).toBe(250);
  });
});
