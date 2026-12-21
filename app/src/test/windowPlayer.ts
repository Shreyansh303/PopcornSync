// A stand-in for the MSE player in Node: plays a movie made of windows fetched from a WindowProvider
// (the host's LocalProvider, or the viewer's cache in front of the room). It can play only where it
// has the window, so it waits after a seek until the window at the new spot is in, and runs dry when
// the next window does not come in time. Positions are exact (no reading noise) and advance on the
// fake clock. Used by the watch-together integration test.
import { type StreamWindow, windowIndexAtSec } from '../media/streamHeader.ts';
import type { FakeClock } from '../net/fakeClock.ts';
import { type WindowProvider, isAbort } from '../stream/provider.ts';
import type { WatchPort } from '../watch/together.ts';

export interface WindowPlayerOptions {
  /** Windows kept fetched ahead of the playhead. */
  aheadWindows?: number;
  /** The playhead moved or a seek started (the viewer hands this to its prefetch). */
  onPosition?: (movieSec: number, seeking: boolean) => void;
  /** Time to append a window once it is here, ms. */
  appendMs?: number;
}

export class WindowPlayer implements WatchPort {
  pos = 0;
  playing = false;
  rate = 1;
  readonly seeks: { at: number; to: number }[] = [];
  /** Windows that arrived, in order: [index, fake ms]. */
  readonly arrived: [number, number][] = [];
  private readonly clock: FakeClock;
  private readonly provider: WindowProvider;
  private readonly windows: readonly StreamWindow[];
  private readonly o: Required<Omit<WindowPlayerOptions, 'onPosition'>> & Pick<WindowPlayerOptions, 'onPosition'>;
  private readonly have = new Set<number>();
  private readonly inflight = new Map<number, AbortController>();
  private readonly listeners = new Set<(w: boolean) => void>();
  private last: number;
  private lastWaiting = true;
  private timer: unknown = null;
  private stopped = false;

  constructor(clock: FakeClock, provider: WindowProvider, windows: readonly StreamWindow[], opts: WindowPlayerOptions = {}) {
    this.clock = clock;
    this.provider = provider;
    this.windows = windows;
    this.o = { aheadWindows: 2, appendMs: 20, ...opts };
    this.last = clock.now();
    this.tick();
  }

  private get end(): number {
    const w = this.windows[this.windows.length - 1];
    return w.startSec + w.durationSec;
  }

  private index(sec: number): number {
    return windowIndexAtSec(this.windows, Math.min(sec, this.end - 1e-6));
  }

  /** End of the run of fetched windows starting at the playhead's window (the playhead cannot pass it). */
  private playableEnd(): number {
    let i = this.index(this.pos);
    if (!this.have.has(i)) return this.pos;
    while (i + 1 < this.windows.length && this.have.has(i + 1)) i++;
    const w = this.windows[i];
    return Math.min(this.end, w.startSec + w.durationSec);
  }

  private integrate(): void {
    const now = this.clock.now();
    const dt = (now - this.last) / 1000;
    this.last = now;
    if (!this.playing || dt <= 0) return;
    this.pos = Math.min(this.pos + dt * this.rate, this.playableEnd());
  }

  get waiting(): boolean {
    this.integrate();
    return this.pos < this.end - 0.01 && this.playableEnd() - this.pos < 0.01;
  }

  get moving(): boolean {
    return this.playing && !this.waiting;
  }

  position(): number {
    this.integrate();
    return this.pos;
  }

  duration(): number | null {
    return this.end;
  }

  play(): void {
    this.integrate();
    this.playing = true;
  }

  pause(): void {
    this.integrate();
    this.playing = false;
  }

  setRate(rate: number): void {
    this.integrate();
    this.rate = rate;
  }

  seek(sec: number): void {
    this.integrate();
    this.pos = Math.max(0, Math.min(sec, this.end));
    this.seeks.push({ at: this.clock.now(), to: this.pos });
    const first = this.index(this.pos);
    for (const [i, ac] of this.inflight) if (i < first || i > first + this.o.aheadWindows) ac.abort();
    // Like MSE: what is buffered stays (a short rewind into it plays at once), but only near the playhead.
    for (const i of [...this.have]) if (i < first - 3 || i > first + this.o.aheadWindows + 3) this.have.delete(i);
    this.o.onPosition?.(this.pos, true);
    this.fetch();
    this.notify();
  }

  onWaitingChange(fn: (waiting: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  stop(): void {
    this.stopped = true;
    if (this.timer !== null) this.clock.clearTimeout(this.timer);
    for (const ac of this.inflight.values()) ac.abort();
  }

  private tick(): void {
    if (this.stopped) return;
    this.integrate();
    this.o.onPosition?.(this.pos, false);
    this.fetch();
    this.notify();
    this.timer = this.clock.setTimeout(() => this.tick(), 50);
  }

  private fetch(): void {
    const first = this.index(this.pos);
    for (let i = first; i <= Math.min(this.windows.length - 1, first + this.o.aheadWindows); i++) {
      if (this.have.has(i) || this.inflight.has(i)) continue;
      const ac = new AbortController();
      this.inflight.set(i, ac);
      this.provider.get(i, { urgent: i === first, signal: ac.signal }).then(
        () => {
          if (this.inflight.get(i) !== ac) return;
          this.clock.setTimeout(() => {
            if (this.inflight.get(i) !== ac) return;
            this.inflight.delete(i);
            this.have.add(i);
            this.arrived.push([i, this.clock.now()]);
            this.notify();
          }, this.o.appendMs);
        },
        (e: unknown) => {
          if (this.inflight.get(i) === ac) this.inflight.delete(i);
          if (!isAbort(e)) this.clock.setTimeout(() => this.fetch(), 500);
        },
      );
    }
  }

  private notify(): void {
    const w = this.waiting;
    if (w === this.lastWaiting) return;
    this.lastWaiting = w;
    for (const fn of [...this.listeners]) fn(w);
  }
}
