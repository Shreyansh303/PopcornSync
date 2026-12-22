// MediaPort against a stand-in for HTMLMediaElement (MSE cannot run in Node). The fake follows the
// parts of the media element spec the port relies on: setting currentTime turns `seeking` true at
// once and fires the events later; readyState says whether it can play at the playhead.
import { describe, expect, it } from 'vitest';
import { type MediaLike, type MediaTarget, MediaPort } from './mediaPort.ts';

class FakeMedia extends EventTarget implements MediaLike {
  private t = 0;
  playbackRate = 1;
  seeking = false;
  readyState = 4;
  paused = true;
  ended = false;
  refusePlay = false;
  ranges: [number, number][] = [];
  get buffered() {
    return { length: this.ranges.length, start: (i: number) => this.ranges[i][0], end: (i: number) => this.ranges[i][1] };
  }
  reads = 0;
  get currentTime(): number {
    this.reads++;
    return this.t;
  }
  set currentTime(v: number) {
    this.t = v;
    this.seeking = true;
    this.readyState = 1;
    queueMicrotask(() => this.fire('seeking'));
  }
  play(): Promise<void> {
    if (this.refusePlay) return Promise.reject(new DOMException('play() needs a user gesture', 'NotAllowedError'));
    this.paused = false;
    this.fire('play');
    return Promise.resolve();
  }
  pause(): void {
    this.paused = true;
    this.fire('pause');
  }
  /** The window at the playhead was appended: the seek completes and it can play. */
  dataArrives(): void {
    this.seeking = false;
    this.readyState = 4;
    this.fire('seeked');
    this.fire('canplay');
  }
  /** Played into the end of the buffered data. */
  runsDry(): void {
    this.readyState = 2;
    this.fire('waiting');
  }
  advance(sec: number): void {
    this.t += sec;
    this.fire('timeupdate');
  }
  fire(type: string): void {
    this.dispatchEvent(new Event(type));
  }
}

function setup(offsetSec = 0.5, durationSec: number | null = 600) {
  const media = new FakeMedia();
  const seeks: number[] = [];
  const target: MediaTarget = {
    offsetSec: () => offsetSec,
    durationSec: () => durationSec,
    seekTo: (sec) => {
      seeks.push(sec);
      media.currentTime = sec + offsetSec;
    },
  };
  const refused: unknown[] = [];
  const port = new MediaPort(media, target, { onPlayRefused: (e) => refused.push(e) });
  const changes: boolean[] = [];
  port.onWaitingChange((w) => changes.push(w));
  return { media, port, seeks, changes, refused };
}

describe('MediaPort', () => {
  it('says how much is loaded from the playhead on, not counting pieces after a gap', () => {
    const { media, port } = setup();
    expect(port.ahead()).toBe(0);
    media.ranges = [[0, 4], [10, 20.5], [24, 90]];
    media.currentTime = 12.5;
    expect(port.ahead()).toBe(8);
    media.currentTime = 9.95; // a frame before the piece begins: the element plays on from there
    expect(port.ahead()).toBeCloseTo(10.55, 6);
    media.currentTime = 22;
    expect(port.ahead()).toBe(0);
  });

  it('reports movie time: the element time minus the MSE offset, never below 0', () => {
    const { media, port } = setup(10);
    expect(port.position()).toBe(0);
    media.advance(25.25);
    expect(port.position()).toBeCloseTo(15.25, 9);
  });

  it('turns waiting true synchronously inside seek(), and false once the new spot can play', async () => {
    const { media, port, seeks, changes } = setup();
    expect(port.waiting).toBe(false);
    port.seek(3600);
    expect(seeks).toEqual([3600]);
    expect(port.waiting).toBe(true);
    expect(changes).toEqual([true]);
    expect(port.position()).toBeCloseTo(3600, 9);
    await Promise.resolve();
    media.dataArrives();
    expect(port.waiting).toBe(false);
    expect(changes).toEqual([true, false]);
  });

  it('says waiting when the element runs out of data while playing, and moving only when the picture moves', () => {
    const { media, port, changes } = setup();
    port.play();
    expect(port.moving).toBe(true);
    media.runsDry();
    expect(port.waiting).toBe(true);
    expect(port.moving).toBe(false);
    expect(changes).toEqual([true]);
    media.dataArrives();
    expect(port.moving).toBe(true);
    port.pause();
    expect(port.moving).toBe(false);
  });

  it('passes the rate to the element (drift nudges)', () => {
    const { media, port } = setup();
    port.setRate(1.03);
    expect(media.playbackRate).toBe(1.03);
    expect(port.rate).toBe(1.03);
  });

  it('reports a refused play() instead of throwing (autoplay policy)', async () => {
    const { media, port, refused } = setup();
    media.refusePlay = true;
    port.play();
    await new Promise((r) => setTimeout(r, 0));
    expect(refused).toHaveLength(1);
    expect(port.playRefusals).toBe(1);
    expect(media.paused).toBe(true);
  });

  it('gives the duration from the player, null while unknown', () => {
    expect(setup(0, 1234.5).port.duration()).toBe(1234.5);
    expect(setup(0, null).port.duration()).toBeNull();
  });

  it('does not seek back from the end: an element that stopped at the end is already there', () => {
    const { media, port, seeks } = setup(0, 600);
    media.advance(599.96);
    media.ended = true;
    media.paused = true;
    port.seek(600);
    expect(seeks).toEqual([]);
    // Anywhere else still seeks, also near the end while playing.
    media.ended = false;
    port.seek(10);
    expect(seeks).toEqual([10]);
  });

  it('reads the element only when asked (no polling of its own)', async () => {
    const { media, port } = setup();
    port.play();
    const before = media.reads;
    await new Promise((r) => setTimeout(r, 30));
    expect(media.reads).toBe(before);
    port.position();
    expect(media.reads).toBe(before + 1);
  });

  it('stops listening after dispose()', () => {
    const { media, port, changes } = setup();
    port.dispose();
    media.runsDry();
    expect(changes).toEqual([]);
  });
});
