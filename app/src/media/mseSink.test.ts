// MseSink's decisions that need no MediaSource: constructed from a stream header and a stand-in
// <video>, it answers "do I need more data", maps movie and MSE time, and invalidates generations.
import { describe, expect, it } from 'vitest';
import { AHEAD_SEC, MseSink } from './mseSink.ts';
import type { StreamHeader } from './streamHeader.ts';

const header: StreamHeader = {
  version: 1,
  videoCodec: 'hvc1.2.4.L150.90',
  audioCodec: 'mp4a.40.2',
  offsetSec: 0.1,
  durationSec: 100,
  width: 1920,
  height: 1080,
  frameRate: 24,
  bitrate: 1e6,
  colour: null,
  windows: [{ startSec: 0, durationSec: 100, sourceBytes: 1 }],
  initVideo: new Uint8Array(0),
  initAudio: new Uint8Array(0),
};

const fakeVideo = (t = 0) => ({ currentTime: t, addEventListener() {}, removeEventListener() {} }) as unknown as HTMLVideoElement;

describe('MseSink without a MediaSource', () => {
  it('maps the playhead to movie time and clamps seeks to the movie', () => {
    const v = fakeVideo(10.1);
    const sink = new MseSink(v, header);
    expect(sink.movieTime).toBeCloseTo(10, 6);
    sink.seekTo(50);
    expect(v.currentTime).toBeCloseTo(50.1, 6);
    sink.seekTo(-4);
    expect(v.currentTime).toBeCloseTo(0.1, 6);
    sink.seekTo(1e6);
    expect(v.currentTime).toBeCloseTo(99.5 + 0.1, 6);
  });

  it('wants data until about AHEAD_SEC are produced ahead of the playhead', () => {
    const v = fakeVideo(20);
    const sink = new MseSink(v, header);
    expect(sink.needsData(20)).toBe(true);
    expect(sink.needsData(20 + AHEAD_SEC - 1)).toBe(true);
    expect(sink.needsData(20 + AHEAD_SEC + 1)).toBe(false);
    v.currentTime = 60;
    expect(sink.needsData(60 + AHEAD_SEC + 1)).toBe(false);
    expect(sink.needsData(30)).toBe(true);
  });

  it('invalidates the generation when halted or disposed, and disposing twice is harmless', () => {
    const sink = new MseSink(fakeVideo(), header);
    const g = sink.generation;
    expect(sink.isCurrent(g)).toBe(true);
    sink.halt();
    expect(sink.isCurrent(g)).toBe(false);
    expect(sink.isDisposed).toBe(true);
    sink.dispose();
    sink.dispose();
    expect(sink.initsAppended).toBe(false);
  });
});
