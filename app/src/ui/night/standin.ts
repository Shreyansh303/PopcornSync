// A stand-in for the two players, for scripts/night-check.mjs, which runs without a movie (and so
// without anything Chrome could decode). On a local server only, and only when the page's script set
// window.popcornStandIn before it loaded: the file is still checked for real, then an empty box that
// keeps time takes the place of the video.
import type { MediaLike } from '../../watch/mediaPort.ts';
import type { HostMovie, MovieFile, NightDeps, ViewerMovie } from './engine.ts';
import { probe } from './movie.ts';

declare global {
  interface Window {
    /** speed: what the connection test reports, bytes per second. */
    popcornStandIn?: { speed: number };
  }
}

const DURATION_SEC = 600;

/** A div that answers like a <video> and counts seconds. */
function box(): HTMLDivElement & MediaLike {
  const el = document.createElement('div');
  let base = 0;
  let since = 0;
  let paused = true;
  const at = () => (paused ? base : base + (performance.now() - since) / 1000);
  Object.defineProperties(el, {
    currentTime: {
      get: at,
      set: (v: number) => {
        base = v;
        since = performance.now();
      },
    },
    paused: { get: () => paused },
    playbackRate: { value: 1, writable: true },
    seeking: { value: false },
    readyState: { value: 4 },
    ended: { value: false },
    volume: { value: 1, writable: true },
    play: {
      value: () => {
        since = performance.now();
        paused = false;
        el.dispatchEvent(new Event('playing'));
        return Promise.resolve();
      },
    },
    pause: {
      value: () => {
        base = at();
        paused = true;
        el.dispatchEvent(new Event('pause'));
      },
    },
  });
  return el as unknown as HTMLDivElement & MediaLike;
}

function player() {
  const video = box();
  return {
    video,
    offsetSec: () => 0,
    durationSec: () => DURATION_SEC,
    seekTo: (sec: number) => {
      video.currentTime = sec;
    },
    dispose: () => {},
  };
}

export function standInDeps(real: NightDeps): NightDeps {
  return {
    ...real,
    async openMovie(file: MovieFile) {
      const p = await probe(file.src, file.name);
      if (!p.ok) return p;
      const bitrate = 20e6;
      const movie: HostMovie = {
        ...player(),
        facts: { durationSec: DURATION_SEC, width: 3840, height: 2160, frameRate: 24, bitrate, hdr: p.hdr, channels: p.channels, videoCodec: 'hvc1.2.4.L150.B0', audioCodec: 'mp4a.40.2' },
        needsBps: () => bitrate / 8,
      };
      return { ok: true, movie };
    },
    stream: () => () => {},
    openViewer: async () => ({ ...player(), leadSec: () => 10 }) satisfies ViewerMovie,
    measure: async () => window.popcornStandIn?.speed ?? null,
  };
}

