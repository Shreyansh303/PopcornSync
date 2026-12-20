// MKV reader tests. The first block reads a real movie (MOVIE_PATH) by byte range and checks
// structure and invariants that hold for any file this spike accepts (HEVC video, E-AC-3 or AC-3
// audio, with Cues), not the numbers of one particular file. It is skipped when MOVIE_PATH is unset.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ByteSource } from './byteSource.ts';
import { MOVIE_PATH, NodeByteSource, movieAvailable } from '../test/movie.ts';
import { type ReadWindowOptions, readWindow } from './demux.ts';
import { NAL, hevcCodecString, nalType, parseHdrSei, parseHvcC, splitLengthPrefixed } from './hevc.ts';
import { MAX_HEADER_ELEMENT_BYTES, type MkvInfo, MkvError, type MkvTrack, readMkvInfo } from './mkv.ts';
import { type PlannedWindow, planWindows } from './planner.ts';

const GiB4 = 2 ** 32;
const CODEC_STRING = /^hvc1\.[A-C]?\d+\.[0-9A-F]{1,8}\.[LH]\d+(\.[0-9A-F]{1,2}){0,6}$/;

describe.skipIf(!movieAvailable)('real movie from MOVIE_PATH', () => {
  let src: NodeByteSource;
  let info: MkvInfo;
  let video: MkvTrack;
  let audio: MkvTrack;
  let windows: PlannedWindow[];
  let opts: ReadWindowOptions;
  let audioFrameTicks: number;
  let targetTicks: number;
  /** Windows to read: the first, one about a fifth in, and the first past 4 GiB (else a late one). */
  let picks: number[];

  beforeAll(async () => {
    src = new NodeByteSource(MOVIE_PATH);
    info = await readMkvInfo(src);
    video = info.tracks.find((t) => t.type === 1)!;
    audio = info.tracks.find((t) => t.type === 2)!;
    audioFrameTicks = (audio.defaultDurationNs ?? 32e6) / info.timestampScaleNs;
    opts = { videoTrack: video.number, audioTrack: audio.number, laceDurations: new Map([[audio.number, audioFrameTicks]]) };
    targetTicks = 4e9 / info.timestampScaleNs;
    windows = planWindows(info.cues, { videoTrack: video.number, duration: info.duration, clustersEnd: info.clustersEnd, targetTicks });
    const past4G = windows.findIndex((w) => w.byteStart > GiB4);
    picks = [...new Set([0, Math.floor(windows.length / 5), past4G >= 0 ? past4G : Math.max(0, windows.length - 2)])];
  });
  afterAll(() => src?.close());

  it('reads the header and index with a few small reads', () => {
    expect(info.timestampScaleNs).toBeGreaterThan(0);
    expect(info.duration).toBeGreaterThan(0);
    expect(info.bytesRead).toBeLessThan(8e6);
    expect(info.segmentDataStart).toBeLessThan(info.firstClusterPos);
    expect(info.firstClusterPos).toBeLessThan(info.clustersEnd);
    expect(info.clustersEnd).toBeLessThanOrEqual(info.segmentEnd);
    expect(info.segmentEnd).toBeLessThanOrEqual(src.size);
  });

  it('parses Tracks: HEVC video with an hvcC, E-AC-3 or AC-3 audio', () => {
    expect(video).toBeDefined();
    expect(video.codecId).toBe('V_MPEGH/ISO/HEVC');
    expect(video.video!.width).toBeGreaterThan(0);
    expect(video.video!.height).toBeGreaterThan(0);
    expect(video.codecPrivate!.length).toBeGreaterThan(23);
    expect(video.hasContentEncoding).toBe(false);
    expect(hevcCodecString(parseHvcC(video.codecPrivate!))).toMatch(CODEC_STRING);
    expect(audio).toBeDefined();
    expect(['A_EAC3', 'A_AC3']).toContain(audio.codecId);
    expect(audio.audio!.samplingFrequency).toBeGreaterThan(0);
    expect(audio.audio!.channels).toBeGreaterThan(0);
  });

  it('parses Cues into ordered keyframe positions inside the clusters', () => {
    const v = info.cues.filter((c) => c.track === video.number);
    expect(v.length).toBeGreaterThan(0);
    for (let i = 1; i < v.length; i++) {
      expect(v[i].time).toBeGreaterThanOrEqual(v[i - 1].time);
      expect(v[i].clusterPos).toBeGreaterThanOrEqual(v[i - 1].clusterPos);
    }
    expect(info.cues.every((c) => c.clusterPos >= info.firstClusterPos && c.clusterPos < info.clustersEnd)).toBe(true);
  });

  it('plans windows that tile the movie in time and cover the clusters in bytes', () => {
    expect(windows.length).toBeGreaterThan(0);
    for (let i = 0; i < windows.length; i++) {
      const w = windows[i];
      expect(w.start).toBeLessThan(w.end);
      expect(w.byteStart).toBeLessThan(w.byteEnd);
      expect(w.byteEnd).toBeLessThanOrEqual(info.clustersEnd);
      const next = windows[i + 1];
      if (next) {
        expect(next.start).toBe(w.end);
        expect(next.byteStart).toBeLessThanOrEqual(w.byteEnd); // no gap: the next keyframe's cluster is read by both
        expect(w.end - w.start).toBeGreaterThanOrEqual(targetTicks);
      }
    }
    expect(windows[windows.length - 1].end).toBeGreaterThanOrEqual(info.duration - 1);
  });

  it('reads windows at the start, a fifth in and past 4 GiB, from their keyframe on', async () => {
    if (src.size > GiB4 + 200e6) expect(windows[picks[picks.length - 1]].byteStart).toBeGreaterThan(GiB4);
    for (const i of picks) {
      const w = windows[i];
      const r = await readWindow(src, w, opts);
      expect(r.video[0].keyframe).toBe(true);
      expect(r.video[0].time).toBe(w.start);
      expect(Math.min(...r.video.map((f) => f.time))).toBe(w.start);
      expect(Math.max(...r.video.map((f) => f.time))).toBeLessThan(w.end);
      if (video.defaultDurationNs) {
        const expected = ((w.end - w.start) * info.timestampScaleNs) / video.defaultDurationNs;
        expect(Math.abs(r.video.length - expected)).toBeLessThanOrEqual(1);
      }
      // (E-)AC-3 sync frames, back to back
      expect(r.audio.length).toBeGreaterThan(0);
      expect(r.audio.every((f) => f.data[0] === 0x0b && f.data[1] === 0x77)).toBe(true);
      expect(r.audio.every((f, k) => k === 0 || Math.abs(f.time - r.audio[k - 1].time - audioFrameTicks) <= 1)).toBe(true);
      expect(r.bytes).toBe(w.byteEnd - w.byteStart);
    }
  });

  it('hands every audio block to exactly one of two neighbouring windows', async () => {
    const i = Math.min(picks[1] ?? 0, windows.length - 2);
    if (i < 0) return; // a single-window file has no neighbours
    const a = await readWindow(src, windows[i], opts);
    const b = await readWindow(src, windows[i + 1], opts);
    expect(Math.abs(b.audio[0].time - a.audio[a.audio.length - 1].time - audioFrameTicks)).toBeLessThanOrEqual(1);
    expect(b.video[0].blockPos).toBeGreaterThan(a.video[a.video.length - 1].blockPos);
  });

  it('finds in-band parameter sets in keyframes and reports any HDR SEI', async () => {
    const r = await readWindow(src, windows[picks[1] ?? 0], opts);
    const nals = splitLengthPrefixed(r.video[0].data, parseHvcC(video.codecPrivate!).lengthSize);
    const typesSeen = nals.map(nalType);
    expect(typesSeen.length).toBeGreaterThan(0);
    const sei = parseHdrSei(nals);
    console.log(
      `[mkv test] keyframe NAL types ${typesSeen.slice(0, 8).join(',')} (SPS in band: ${typesSeen.includes(NAL.SPS)}); ` +
        `mastering display SEI ${sei.masteringDisplay ? 'present' : 'absent'}, content light level SEI ${sei.contentLightLevel ? 'present' : 'absent'}`,
    );
  });
});

// ---- damaged headers (synthetic, always run) ------------------------------------------------

/** EBML vint for a size, written with a fixed 8-byte length. */
const size8 = (n: number) => {
  const b = new Uint8Array(8);
  b[0] = 0x01;
  let v = n;
  for (let i = 7; i >= 1; i--) {
    b[i] = v % 256;
    v = Math.floor(v / 256);
  }
  return b;
};
const concat = (...parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};

/** EBML header, then a Segment of unknown size whose first child is an Info element claiming `infoSize` bytes. */
function fileWithInfoSize(infoSize: number): Uint8Array {
  const docType = concat(new Uint8Array([0x42, 0x82, 0x88]), new TextEncoder().encode('matroska'));
  const ebml = concat(new Uint8Array([0x1a, 0x45, 0xdf, 0xa3, 0x80 | docType.length]), docType);
  const segment = new Uint8Array([0x18, 0x53, 0x80, 0x67, 0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]);
  const info = concat(new Uint8Array([0x15, 0x49, 0xa9, 0x66]), size8(infoSize));
  return concat(ebml, segment, info, new Uint8Array(64));
}

/** In-memory source that pretends to be `size` bytes long (zeros past the data) and records read lengths. */
class FakeSource implements ByteSource {
  readonly size: number;
  maxRead = 0;
  private readonly data: Uint8Array;
  constructor(data: Uint8Array, size: number) {
    this.data = data;
    this.size = size;
  }
  async read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const len = Math.max(0, Math.min(length, this.size - offset));
    this.maxRead = Math.max(this.maxRead, len);
    const out = new Uint8Array(len);
    if (offset < this.data.length) out.set(this.data.subarray(offset, Math.min(this.data.length, offset + len)));
    return out;
  }
}

describe('damaged header elements', () => {
  it('refuses an Info element over the size limit before reading it', async () => {
    const src = new FakeSource(fileWithInfoSize(2 ** 30), 20e9);
    await expect(readMkvInfo(src)).rejects.toThrow(MkvError);
    await expect(readMkvInfo(src)).rejects.toThrow(/Info element claims 1074 MB .*damaged/);
    expect(src.maxRead).toBeLessThanOrEqual(256 * 1024);
  });

  it('refuses an Info element that runs past the end of the file', async () => {
    const src = new FakeSource(fileWithInfoSize(MAX_HEADER_ELEMENT_BYTES / 2), 1e6);
    await expect(readMkvInfo(src)).rejects.toThrow(/Info element runs past the end of the file/);
    expect(src.maxRead).toBeLessThanOrEqual(256 * 1024);
  });
});
