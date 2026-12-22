// A tiny synthetic Matroska file for tests that need no real movie: HEVC video (a real 4K HDR10
// hvcC, frames of a few placeholder bytes) and E-AC-3 audio (placeholder blocks), one 4 s cluster
// per keyframe, Cues at the end. It is structurally valid for our reader; nothing decodes it.
import type { ByteSource } from '../media/byteSource.ts';
import type { AudioEncoder } from '../media/pipeline.ts';

const hex = (s: string) => new Uint8Array(s.match(/../g)!.map((b) => parseInt(b, 16)));

// hvcC of a 4K HDR10 Main 10 stream (VPS, SPS, PPS): codec configuration only, no picture data.
const HVCC = hex(
  '01022000000090000000000096f000fcfdfafa00000f03a00001001840010c01ffff022000000300900000030000030096959409a10001002c420101022000000300900000030000030096a001e020021c4d96565924cae6a1220120800001f480002ee004a2000100074401c172b46240',
);

const cat = (...parts: Uint8Array[]): Uint8Array => {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
};
const idBytes = (id: number): Uint8Array => {
  const b: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) b.unshift(v & 0xff);
  return new Uint8Array(b);
};
const size8 = (n: number): Uint8Array => {
  const b = new Uint8Array(8);
  b[0] = 0x01;
  for (let i = 7; i >= 1; i--) {
    b[i] = n % 256;
    n = Math.floor(n / 256);
  }
  return b;
};
const el = (id: number, ...payload: Uint8Array[]): Uint8Array => {
  const p = cat(...payload);
  return cat(idBytes(id), size8(p.length), p);
};
const uint = (id: number, n: number): Uint8Array => {
  const b: number[] = [];
  for (let v = n; v > 0; v = Math.floor(v / 256)) b.unshift(v & 0xff);
  return el(id, new Uint8Array(b.length ? b : [0]));
};
const float64 = (id: number, n: number): Uint8Array => {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, n);
  return el(id, b);
};
const str = (id: number, s: string): Uint8Array => el(id, new TextEncoder().encode(s));

export const SYNTH = {
  /** Windows (and clusters, and keyframes): one per 4 s. */
  windows: 3,
  windowSec: 4,
  durationSec: 12,
  fps: 24,
  audioFrameMs: 32,
  audioBlockBytes: 10,
};

/** Builds the file (SYNTH.windows windows of 4 s unless `windows` says otherwise). Returns its bytes. */
export function buildSyntheticMkv(windows = SYNTH.windows, opts: { videoExtra?: Uint8Array; videoCodec?: string; audioCodec?: string } = {}): Uint8Array {
  const ebmlHeader = el(0x1a45dfa3, str(0x4282, 'matroska'));
  const info = el(0x1549a966, uint(0x2ad7b1, 1_000_000), float64(0x4489, windows * SYNTH.windowSec * 1000));
  const tracks = el(
    0x1654ae6b,
    el(0xae, uint(0xd7, 1), uint(0x83, 1), str(0x86, opts.videoCodec ?? 'V_MPEGH/ISO/HEVC'), el(0x63a2, HVCC), opts.videoExtra ?? new Uint8Array(), uint(0x23e383, 41_666_667), el(0xe0, uint(0xb0, 3840), uint(0xba, 2160))),
    el(0xae, uint(0xd7, 2), uint(0x83, 2), str(0x86, opts.audioCodec ?? 'A_EAC3'), uint(0x23e383, SYNTH.audioFrameMs * 1e6), el(0xe1, float64(0xb5, 48000), uint(0x9f, 6))),
  );
  const segmentHeader = cat(idBytes(0x18538067), new Uint8Array([0x01, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff, 0xff]));

  const block = (track: number, rel: number, key: boolean, data: Uint8Array) =>
    el(0xa3, new Uint8Array([0x80 | track, (rel >> 8) & 0xff, rel & 0xff, key ? 0x80 : 0]), data);
  const lp = (nal: number[]) => cat(new Uint8Array([0, 0, 0, nal.length]), new Uint8Array(nal));

  const clusters: { bytes: Uint8Array; keyOffsetInData: number }[] = [];
  for (let c = 0; c < windows; c++) {
    const t0 = c * SYNTH.windowSec * 1000;
    const events: { t: number; order: number; bytes: Uint8Array }[] = [];
    for (let i = 0; i < SYNTH.windowSec * SYNTH.fps; i++) {
      const rel = Math.round((i * 1000) / SYNTH.fps);
      events.push({ t: rel, order: 0, bytes: block(1, rel, i === 0, lp(i === 0 ? [0x26, 0x01, 0xaf] : [0x02, 0x01, 0xaf])) });
    }
    for (let i = 0; i < (SYNTH.windowSec * 1000) / SYNTH.audioFrameMs; i++) {
      const rel = i * SYNTH.audioFrameMs;
      events.push({ t: rel, order: 1, bytes: block(2, rel, true, new Uint8Array(SYNTH.audioBlockBytes).fill(7)) });
    }
    events.sort((a, b) => a.t - b.t || a.order - b.order);
    const ts = uint(0xe7, t0);
    const body = cat(ts, ...events.map((e) => e.bytes));
    clusters.push({ bytes: el(0x1f43b675, body), keyOffsetInData: ts.length });
  }

  // Cues come after the clusters; positions are relative to the Segment data start.
  const head = cat(info, tracks);
  let pos = head.length;
  const cuePoints: Uint8Array[] = [];
  clusters.forEach((cl, c) => {
    cuePoints.push(el(0xbb, uint(0xb3, c * SYNTH.windowSec * 1000), el(0xb7, uint(0xf7, 1), uint(0xf1, pos), uint(0xf0, cl.keyOffsetInData))));
    pos += cl.bytes.length;
  });
  const cues = el(0x1c53bb6b, ...cuePoints);
  return cat(ebmlHeader, segmentHeader, head, ...clusters.map((c) => c.bytes), cues);
}

export class MemorySource implements ByteSource {
  readonly size: number;
  private readonly data: Uint8Array;
  constructor(data: Uint8Array) {
    this.data = data;
    this.size = data.length;
  }
  async read(offset: number, length: number): Promise<Uint8Array<ArrayBuffer>> {
    const len = Math.max(0, Math.min(length, this.size - offset));
    return this.data.slice(offset, offset + len);
  }
}

/** Stands in for ffmpeg.wasm: returns ADTS AAC-LC stereo 48 kHz frames, 3 per 2 input E-AC-3 blocks (1536 vs 1024 samples). */
export class FakeAacEncoder implements AudioEncoder {
  calls = 0;
  async encode(input: Uint8Array<ArrayBuffer>): Promise<Uint8Array> {
    this.calls++;
    const frames = Math.round(((input.length / SYNTH.audioBlockBytes) * 3) / 2);
    const payload = 20;
    const len = 7 + payload;
    const out = new Uint8Array(frames * len);
    for (let i = 0; i < frames; i++) {
      const p = i * len;
      out.set([0xff, 0xf1, (1 << 6) | (3 << 2) | 0, (2 << 6) | (len >> 11), (len >> 3) & 0xff, ((len & 7) << 5) | 0x1f, 0xfc], p);
    }
    return out;
  }
}
