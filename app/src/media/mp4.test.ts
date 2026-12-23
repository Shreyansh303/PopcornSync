import { describe, expect, it } from 'vitest';
import { parseAdts } from './aac.ts';
import { initSegment, listBoxes, mediaSegment } from './mp4.ts';
import { readMp4Info } from './mp4Read.ts';
import { MemorySource } from '../test/synthMkv.ts';
import { aacRun, videoRun } from './remux.ts';

const types = (buf: Uint8Array) => listBoxes(buf).map((b) => '  '.repeat(b.depth) + b.type);

describe('fMP4 writer', () => {
  it('writes a video init segment with hvcC, colr, mdcv and clli', () => {
    const init = initSegment({
      kind: 'video', trackId: 1, timescale: 1000, width: 3840, height: 2160,
      entry: 'hvc1', config: { type: 'hvcC', data: new Uint8Array([1, 2, 3]) },
      colour: { primaries: 9, transfer: 16, matrix: 9, fullRange: false },
      mdcv: new Uint8Array(24), clli: new Uint8Array(4),
    });
    const t = types(init);
    expect(t).toContain('              hvcC');
    expect(t).toContain('              colr');
    expect(t).toContain('              mdcv');
    expect(t).toContain('              clli');
    const colr = listBoxes(init).find((b) => b.type === 'colr')!;
    const c = init.subarray(colr.start + 8, colr.start + colr.size);
    expect(String.fromCharCode(...c.subarray(0, 4))).toBe('nclx');
    expect(Array.from(c.subarray(4))).toEqual([0, 9, 0, 16, 0, 9, 0]);
    // every box size must add up to the buffer length at the top level
    expect(listBoxes(init).filter((b) => b.depth === 0).reduce((s, b) => s + b.size, 0)).toBe(init.length);
  });

  it.each([undefined, 90, 180, 270] as const)('says how a phone’s picture is turned (%s)', async (turn) => {
    const init = initSegment({ kind: 'video', trackId: 1, timescale: 1000, width: 1920, height: 1080, turn, entry: 'avc1', config: { type: 'avcC', data: new Uint8Array([1, 77, 64, 40, 255, 224, 0]) } });
    const [track] = (await readMp4Info(new MemorySource(init))).tracks;
    expect(track.video).toMatchObject({ width: 1920, height: 1080 });
    expect(track.video!.turn).toBe(turn);
  });

  it('writes an audio init segment with an esds AudioSpecificConfig', () => {
    const init = initSegment({ kind: 'audio', trackId: 2, timescale: 48000, channels: 2, sampleRate: 48000, asc: new Uint8Array([0x11, 0x90]) });
    expect(types(init)).toContain('            mp4a');
    // DecoderSpecificInfo descriptor: tag 5, length 2, then the config bytes
    const needle = [0x05, 0x02, 0x11, 0x90];
    const at = init.findIndex((_, i) => needle.every((v, k) => init[i + k] === v));
    expect(at).toBeGreaterThan(0);
  });

  it('writes moof/mdat with a data offset that points at the first sample', () => {
    const samples = [
      { data: new Uint8Array([1, 1, 1]), duration: 42, cto: 84, keyframe: true },
      { data: new Uint8Array([2, 2]), duration: 41, cto: 0, keyframe: false },
    ];
    const seg = mediaSegment(1, 7, 123456789012, samples, true);
    const boxes = listBoxes(seg);
    const moof = boxes.find((b) => b.type === 'moof')!;
    const trun = boxes.find((b) => b.type === 'trun')!;
    const tfdt = boxes.find((b) => b.type === 'tfdt')!;
    const dv = new DataView(seg.buffer);
    expect(dv.getUint8(tfdt.start + 8)).toBe(1); // version 1, 64-bit decode time
    expect(dv.getUint32(tfdt.start + 12) * 2 ** 32 + dv.getUint32(tfdt.start + 16)).toBe(123456789012);
    expect(dv.getUint32(trun.start + 12)).toBe(2);
    const dataOffset = dv.getInt32(trun.start + 16);
    expect(Array.from(seg.subarray(moof.start + dataOffset, moof.start + dataOffset + 5))).toEqual([1, 1, 1, 2, 2]);
    expect(dv.getInt32(trun.start + 20 + 12)).toBe(84); // first sample cto
    expect(seg.length).toBe(moof.size + 8 + 5);
  });

  it('refuses negative decode times', () => {
    expect(() => mediaSegment(1, 1, -1, [], false)).toThrow();
  });
});

describe('decode timestamps', () => {
  // A typical hierarchical-B mini-GOP in decode order: I0 P4 B2 b1 b3 P8 B6 b5 b7 (frame index * 42 ms)
  const order = [0, 4, 2, 1, 3, 8, 6, 5, 7];
  const frames = order.map((i, k) => ({ pts: 1000 + i * 42, keyframe: k === 0, data: new Uint8Array([k]) }));

  it('gives increasing DTS that never pass PTS when the delay covers the reordering', () => {
    const run = videoRun(frames, 1000 + 9 * 42, 2 * 42, 42);
    expect(run.neededDelay).toBe(2 * 42);
    expect(run.ctoViolations).toBe(0);
    let dts = run.baseDts;
    for (let i = 0; i < run.samples.length; i++) {
      expect(frames[i].pts - dts).toBe(run.samples[i].cto);
      expect(run.samples[i].cto).toBeGreaterThanOrEqual(0);
      dts += run.samples[i].duration;
    }
    // the window's DTS run ends exactly where the next window's first DTS starts
    expect(dts).toBe(1000 + 9 * 42 - 2 * 42);
  });

  it('reports when the delay is too small', () => {
    expect(videoRun(frames, 1000 + 9 * 42, 42, 42).ctoViolations).toBeGreaterThan(0);
  });

  it('places AAC frames after the 1024-sample priming frame', () => {
    const run = aacRun([new Uint8Array(1), new Uint8Array(1), new Uint8Array(1)], 48000);
    expect(run.baseDts).toBe(48000 - 1024);
    expect(run.samples.map((s) => s.duration)).toEqual([1024, 1024, 1024]);
    expect(aacRun([new Uint8Array(1), new Uint8Array(1)], 0).samples).toHaveLength(1); // priming dropped at t=0
  });
});

describe('ADTS', () => {
  it('splits frames and builds the AudioSpecificConfig', () => {
    const frame = (payload: number[]) => {
      const len = 7 + payload.length;
      // AAC LC (profile 1), 48 kHz (index 3), 2 channels, no CRC
      return [0xff, 0xf1, (1 << 6) | (3 << 2) | 0, (2 << 6) | ((len >> 11) & 3), (len >> 3) & 0xff, ((len & 7) << 5) | 0x1f, 0xfc, ...payload];
    };
    const s = parseAdts(new Uint8Array([...frame([1, 2, 3]), ...frame([4])]));
    expect(s.sampleRate).toBe(48000);
    expect(s.channels).toBe(2);
    expect(s.objectType).toBe(2);
    expect(Array.from(s.asc)).toEqual([0x11, 0x90]);
    expect(s.frames.map((f) => Array.from(f))).toEqual([[1, 2, 3], [4]]);
  });
});
