import { afterEach, describe, expect, it, vi } from 'vitest';
import { realTick } from '../net/fakeClock.ts';
import { AudioElementOutput } from './browser.ts';
import { FakeTrack } from './fakeMedia.ts';

// Just enough of the page for AudioElementOutput: an <audio> whose play() is refused until a click.
class FakeAudio {
  autoplay = false;
  volume = 1;
  muted = false;
  srcObject: unknown = null;
  allowed = false;
  plays = 0;
  play(): Promise<void> {
    this.plays++;
    return this.allowed ? Promise.resolve() : Promise.reject(new Error('NotAllowedError'));
  }
  pause(): void {}
}

function page() {
  const listeners = new Set<() => void>();
  const audios: FakeAudio[] = [];
  vi.stubGlobal('Audio', function () {
    const a = new FakeAudio();
    audios.push(a);
    return a;
  });
  vi.stubGlobal('MediaStream', class {
    readonly tracks: unknown[];
    constructor(tracks: unknown[]) {
      this.tracks = tracks;
    }
  });
  vi.stubGlobal('document', {
    addEventListener: (_t: string, fn: () => void) => listeners.add(fn),
    removeEventListener: (_t: string, fn: () => void) => listeners.delete(fn),
  });
  const click = () => {
    for (const fn of [...listeners]) {
      listeners.delete(fn); // once
      fn();
    }
  };
  return { listeners, audios, click };
}

const settle = async () => {
  for (let i = 0; i < 5; i++) await realTick();
};

afterEach(() => vi.unstubAllGlobals());

describe('AudioElementOutput', () => {
  it('L6: refused autoplay leaves one click listener at most, and none after dispose', async () => {
    const { listeners, audios, click } = page();
    const out = new AudioElementOutput();
    for (let i = 0; i < 5; i++) out.play(new FakeTrack('t' + i) as never); // a reconnect each time
    await settle();
    expect(listeners.size).toBe(1);
    audios[0]!.allowed = true;
    click();
    await settle();
    expect(audios[0]!.plays).toBe(6);
    expect(listeners.size).toBe(0);
    audios[0]!.allowed = false;
    out.play(new FakeTrack('t9') as never);
    await settle();
    expect(listeners.size).toBe(1);
    out.dispose();
    expect(listeners.size).toBe(0);
    out.play(new FakeTrack('t10') as never);
    await settle();
    out.play(null);
    expect(listeners.size).toBe(0); // no track: nothing to play on a click
  });
});
