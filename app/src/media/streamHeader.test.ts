import { describe, expect, it } from 'vitest';
import { FakeAacEncoder, MemorySource, buildSyntheticMkv } from '../test/synthMkv.ts';
import { type StreamHeader, audioMimeType, decodeStreamHeader, encodeStreamHeader, videoMimeType, windowIndexAtSec } from './streamHeader.ts';
import { WindowSource } from './windowSource.ts';

const sample = (): StreamHeader => ({
  version: 1,
  videoCodec: 'hvc1.2.4.L150.90',
  audioCodec: 'mp4a.40.2',
  offsetSec: 0.1,
  durationSec: 12,
  width: 3840,
  height: 2160,
  frameRate: 23.976,
  bitrate: 19_000_000,
  colour: { primaries: 9, transfer: 16, matrix: 9, fullRange: false },
  windows: [
    { startSec: 0, durationSec: 4, sourceBytes: 100 },
    { startSec: 4, durationSec: 4.2, sourceBytes: 120 },
    { startSec: 8.2, durationSec: 3.8, sourceBytes: 90 },
  ],
  initVideo: new Uint8Array([1, 2, 3, 4, 5]),
  initAudio: new Uint8Array([9, 8, 7]),
});

describe('stream header serialization', () => {
  it('round-trips a header, init segments as bytes', () => {
    const h = sample();
    const back = decodeStreamHeader(encodeStreamHeader(h));
    expect(back).toEqual(h);
    expect(back.initVideo).toBeInstanceOf(Uint8Array);
  });

  it('round-trips a header with no colour and empty init segments', () => {
    const h = { ...sample(), colour: null, initVideo: new Uint8Array(0), initAudio: new Uint8Array(0) };
    expect(decodeStreamHeader(encodeStreamHeader(h))).toEqual(h);
  });

  it('round-trips a real header made by a window source, through a sub-view of a larger buffer', async () => {
    const ws = await WindowSource.open(new MemorySource(buildSyntheticMkv()), new FakeAacEncoder());
    const h = await ws.header();
    const enc = encodeStreamHeader(h);
    const padded = new Uint8Array(enc.length + 10);
    padded.set(enc, 5);
    expect(decodeStreamHeader(padded.subarray(5, 5 + enc.length))).toEqual(h);
  });

  it('refuses foreign, truncated and unknown-version buffers', () => {
    const enc = encodeStreamHeader(sample());
    expect(() => decodeStreamHeader(new Uint8Array(20))).toThrow(/Not a stream header/);
    expect(() => decodeStreamHeader(enc.subarray(0, enc.length - 1))).toThrow(/wrong length/);
    const bad = encodeStreamHeader({ ...sample(), version: 2 as unknown as 1 });
    expect(() => decodeStreamHeader(bad)).toThrow(/Unsupported/);
  });

  it('refuses numbers that are none, windows out of order and too many of them', () => {
    const row = { startSec: 0, durationSec: 4, sourceBytes: 1 };
    const wrong: Record<string, unknown>[] = [
      { durationSec: 'long' }, { durationSec: -1 }, { offsetSec: null }, { width: 1e9 }, { bitrate: {} }, { colour: { primaries: 'x' } }, { colour: 7 },
      { windows: [null] }, { windows: [{ ...row, startSec: '0' }] }, { windows: [{ ...row, startSec: 4 }, row] }, { windows: Array.from({ length: 100_001 }, () => row) },
    ];
    for (const w of wrong) expect(() => decodeStreamHeader(encodeStreamHeader({ ...sample(), ...w } as never)), JSON.stringify(w).slice(0, 60)).toThrow(/Unsupported/);
  });

  it('derives MIME types from the codec strings', () => {
    expect(videoMimeType(sample())).toBe('video/mp4; codecs="hvc1.2.4.L150.90"');
    expect(audioMimeType(sample())).toBe('audio/mp4; codecs="mp4a.40.2"');
  });
});

describe('windowIndexAtSec', () => {
  const w = sample().windows;
  it('finds the window containing a time, clamped at both ends', () => {
    expect(windowIndexAtSec(w, -3)).toBe(0);
    expect(windowIndexAtSec(w, 0)).toBe(0);
    expect(windowIndexAtSec(w, 3.99)).toBe(0);
    expect(windowIndexAtSec(w, 4)).toBe(1);
    expect(windowIndexAtSec(w, 8.2)).toBe(2);
    expect(windowIndexAtSec(w, 500)).toBe(2);
    expect(windowIndexAtSec([], 1)).toBe(-1);
  });
});
