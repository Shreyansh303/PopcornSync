// PlayerPort over a real <video> fed by MSE (the host's LocalPlayer or the viewer's ProviderPlayer).
// Position, play, pause and rate go straight to the element; a seek goes through the player, which
// turns it into window requests (the host's own production, or the viewer's prefetch). "Waiting" is
// what the element says: seeking, or not enough data to play at the playhead (readyState below
// HAVE_FUTURE_DATA). It is read from the element on its own events, never polled; the position is
// read only when the sync session asks (every 250 ms while playing, for drift).

import type { PlayerPort } from '../sync/session.ts';

/** HAVE_FUTURE_DATA: the element can play at the playhead. */
const CAN_PLAY = 3;

/** The parts of HTMLMediaElement the port uses (a fake one in the tests). */
export interface MediaLike {
  currentTime: number;
  playbackRate: number;
  readonly seeking: boolean;
  readonly readyState: number;
  readonly paused: boolean;
  readonly ended: boolean;
  readonly buffered?: { readonly length: number; start(i: number): number; end(i: number): number };
  play(): Promise<void> | void;
  pause(): void;
  addEventListener(type: string, fn: () => void): void;
  removeEventListener(type: string, fn: () => void): void;
}

/** The player behind the element. */
export interface MediaTarget {
  /** MSE timeline = movie seconds + this. */
  offsetSec(): number;
  /** Length of the movie in seconds, null while unknown. */
  durationSec(): number | null;
  /** Seek to movie seconds: the player fetches the windows there. */
  seekTo(movieSec: number): void;
}

export interface MediaPortOptions {
  /** play() was refused (autoplay policy: the page needs a click first). */
  onPlayRefused?: (e: unknown) => void;
  /** Something besides the element keeps it from going on (a full disk). Call recheck() when it changes. */
  blocked?: () => boolean;
}

/** Events after which `waiting` may have changed. */
const EVENTS = ['seeking', 'seeked', 'waiting', 'canplay', 'canplaythrough', 'playing', 'loadedmetadata', 'loadeddata', 'emptied', 'progress', 'stalled', 'timeupdate', 'ended', 'pause', 'play'];

/** Within this of the end, a seek to the end is already done: the element stopped there by itself. */
const END_SLACK_SEC = 0.6;

export class MediaPort implements PlayerPort {
  private readonly media: MediaLike;
  private readonly target: MediaTarget;
  private readonly opts: MediaPortOptions;
  private readonly listeners = new Set<(waiting: boolean) => void>();
  private last: boolean;
  private readonly onEvent = () => this.check();
  playRefusals = 0;

  constructor(media: MediaLike, target: MediaTarget, opts: MediaPortOptions = {}) {
    this.media = media;
    this.target = target;
    this.opts = opts;
    this.last = this.waiting;
    for (const t of EVENTS) media.addEventListener(t, this.onEvent);
  }

  get waiting(): boolean {
    const m = this.media;
    return m.seeking || m.readyState < CAN_PLAY || (this.opts.blocked?.() ?? false);
  }

  /** The picture is moving: playing, not seeking and with data. */
  get moving(): boolean {
    return !this.media.paused && !this.media.ended && !this.waiting;
  }

  /** The element's own rate (1 unless drift correction nudged it). */
  get rate(): number {
    return this.media.playbackRate;
  }

  position(): number {
    return Math.max(0, this.media.currentTime - this.target.offsetSec());
  }

  /** Seconds loaded from the playhead on; null when the element does not say. */
  ahead(): number | null {
    const { buffered: b, currentTime: t } = this.media;
    if (!b) return null;
    for (let i = 0; i < b.length; i++) if (b.start(i) <= t + 0.1 && b.end(i) > t) return b.end(i) - t;
    return 0;
  }

  duration(): number | null {
    return this.target.durationSec();
  }

  play(): void {
    try {
      const p = this.media.play();
      if (p && typeof p.catch === 'function') {
        p.catch((e: unknown) => {
          this.playRefusals++;
          this.opts.onPlayRefused?.(e);
        });
      }
    } catch (e) {
      this.playRefusals++;
      this.opts.onPlayRefused?.(e);
    }
  }

  pause(): void {
    this.media.pause();
  }

  seek(sec: number): void {
    const d = this.duration();
    // The end of the movie: the element stops a few frames short of the header's duration, and a seek
    // there would be clamped back (MseSink keeps seeks 0.5 s inside the end). It is already at the end.
    if (d !== null && sec >= d - END_SLACK_SEC && this.position() >= d - END_SLACK_SEC && (this.media.ended || this.media.paused)) return;
    this.target.seekTo(sec);
    this.check(); // seeking turns true synchronously when currentTime is set
  }

  setRate(rate: number): void {
    this.media.playbackRate = rate;
  }

  onWaitingChange(fn: (waiting: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  recheck(): void {
    this.check();
  }

  dispose(): void {
    for (const t of EVENTS) this.media.removeEventListener(t, this.onEvent);
    this.listeners.clear();
  }

  private check(): void {
    const w = this.waiting;
    if (w === this.last) return;
    this.last = w;
    for (const fn of [...this.listeners]) fn(w);
  }
}
