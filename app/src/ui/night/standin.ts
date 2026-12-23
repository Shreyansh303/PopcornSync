// A stand-in for the two players, for scripts/night-check.mjs, which runs without a movie (and so
// without anything Chrome could decode). On a local server only, and only when the page's script set
// window.popcornStandIn before it loaded: the file is still checked for real, then an empty box that
// keeps time takes the place of the video.
import { ViewerCache } from '../../viewer/cache.ts';
import { cacheDisk } from '../evening/disk.ts';
import type { MediaLike } from '../../watch/mediaPort.ts';
import type { HostMovie, MovieFile, NightDeps, ViewerMovie } from './engine.ts';
import { probe } from './movie.ts';

declare global {
  interface Window {
    /** speed: what the connection test reports, bytes per second. size: the picture's, width and height.
        noViewer: the viewer's player fails to start. A box with data-starved has no data to play.
        duration: the movie's length, seconds. cache: the viewer stores made-up windows in the real cache,
        so that a disk can fill and be emptied. frame: what the picture shows, for finding bars in it. */
    popcornStandIn?: { speed: number; size?: [number, number]; noViewer?: boolean; duration?: number; cache?: boolean; frame?: HTMLCanvasElement };
  }
}

const duration = () => window.popcornStandIn?.duration ?? 600;
/** What the stand-in viewer's cache writes, and how often, and the space its disk is taken to need. */
const WINDOW_BYTES = 200_000;
const WINDOW_EVERY_MS = 300;
const NEED_BYTES = 4_000_000;

const size = (): [number, number] => window.popcornStandIn?.size ?? [3840, 2160];

/** A div that answers like a <video> and counts seconds. */
function box(): HTMLDivElement & MediaLike {
  const el = document.createElement('div');
  let base = 0;
  let since = 0;
  let paused = true;
  const at = () => (paused ? base : base + (performance.now() - since) / 1000);
  Object.defineProperties(el, {
    videoWidth: { get: () => size()[0] },
    videoHeight: { get: () => size()[1] },
    frame: { get: () => window.popcornStandIn?.frame },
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
    readyState: { get: () => (el.dataset.starved ? 2 : 4) },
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
    durationSec: duration,
    seekTo: (sec: number) => {
      video.currentTime = sec;
    },
    dispose: () => {},
  };
}

export function standInDeps(real: NightDeps): NightDeps {
  return {
    ...real,
    async openMovie(file: MovieFile, _onError, sound) {
      const p = await probe(file.src, file.name, sound);
      if (!p.ok) return p;
      const bitrate = 20e6;
      const [width, height] = size();
      const movie: HostMovie = {
        ...player(),
        inside: p.inside,
        facts: { durationSec: duration(), width, height, frameRate: 24, bitrate, hdr: p.hdr, channels: p.channels, videoCodec: 'hvc1.2.4.L150.B0', audioCodec: 'mp4a.40.2' },
        needsBps: () => bitrate / 8,
      };
      return { ok: true, movie };
    },
    stream: () => () => {},
    openViewer: async () => {
      if (window.popcornStandIn?.noViewer) throw new Error('stand-in: no player');
      const p = player();
      // Ten seconds on either side of the picture, as a cache would have.
      const movie = { ...p, dispose: async () => {}, leadSec: () => 10, held: () => [[Math.max(0, p.video.currentTime - 10), p.video.currentTime + 30]] as [number, number][] } satisfies ViewerMovie;
      if (!window.popcornStandIn?.cache) return movie;
      const cache = await ViewerCache.open();
      const stream = '5a'.repeat(16);
      // All far ahead of the playhead: nothing a full disk could give up.
      cache.setStream(stream, Array.from({ length: 5000 }, (_, i) => ({ startSec: 1000 + i, durationSec: 1 })) as never);
      let next = 0;
      const timer = setInterval(() => void cache.put(stream, next++, new Uint8Array(WINDOW_BYTES)), WINDOW_EVERY_MS);
      return {
        ...movie,
        disk: cacheDisk(cache, () => NEED_BYTES),
        dispose: () => {
          clearInterval(timer);
          return cache.close();
        },
      };
    },
    measure: async () => window.popcornStandIn?.speed ?? null,
  };
}

