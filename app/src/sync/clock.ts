// The shared clock: the host's clock is the shared timeline; the viewer estimates the offset to it,
// NTP-style, from sync pings (t0 sent, t1 received there, t2 answered there, t3 back here).
//
// offset = ((t1 - t0) + (t2 - t3)) / 2, delay = (t3 - t0) - (t2 - t1). Whatever the path asymmetry, the
// true offset lies within delay / 2 of a sample's offset. The estimate is the sample with the lowest
// delay among the last 16 (and at most 30 s old): queueing and jitter only ever add delay, so the
// least-delayed sample is the least distorted. A new sample that disagrees with the estimate by more
// than both bounds allow cannot be right unless a clock jumped: one such sample makes the clock
// "not ready" at once (so nothing corrects playback on a broken clock), and a second that agrees with
// the first confirms the jump and restarts the estimate from those two. Both sides ping, so both know
// the round trip (for the action lead); only the viewer's sharedNow() uses the estimate.
// Smaller jumps (under the round trip) show as a run of samples all shifted the same way by more than
// their extra delay explains; five in a row restart the estimate from them.
// The estimate never falls back to 0: when samples age out (a long split) or are reset (the other side
// is a new page), the last one is kept, with a growing bound, and the clock is not ready until fresh
// samples agree. After every reconnect one fresh agreeing sample is needed (revalidate()).

import type { Clock } from '../net/channel.ts';

export interface SharedClockConfig {
  windowSamples: number;
  maxSampleAgeMs: number;
  /** Samples needed (since the last reset) before the clock is ready... */
  minSamples: number;
  /** ...and an error bound at most this, */
  readyBoundMs: number;
  /** ...or this many samples (a long round trip never gets a small bound). */
  readyAnywaySamples: number;
  /** Soft jump check: this many samples in a row, all shifted the same way by more than their extra delay explains (plus the margin). */
  softRun: number;
  softMarginMs: number;
  /** Ping fast until this many samples since the last reset. */
  fastSamples: number;
  fastIntervalMs: number;
  slowIntervalMs: number;
  /** Allowance for the two crystals running at different rates. */
  skewPpm: number;
  jumpMarginMs: number;
  /** A ping not answered within this is forgotten. */
  pingTimeoutMs: number;
}

export const DEFAULT_CLOCK: SharedClockConfig = {
  windowSamples: 16,
  maxSampleAgeMs: 30_000,
  minSamples: 4,
  readyBoundMs: 30,
  readyAnywaySamples: 10,
  softRun: 5,
  softMarginMs: 5,
  fastSamples: 8,
  fastIntervalMs: 100,
  slowIntervalMs: 1000,
  skewPpm: 100,
  jumpMarginMs: 5,
  pingTimeoutMs: 10_000,
};

interface Sample {
  offset: number;
  delay: number;
  /** Local time the answer came back. */
  at: number;
}

export interface PingStamp { id: number; t0: number }
export interface PongStamp { id: number; t0: number; t1: number; t2: number }

export class SharedClock {
  readonly reference: boolean;
  private readonly clock: Clock;
  private readonly cfg: SharedClockConfig;
  private samples: Sample[] = [];
  private suspects: Sample[] = [];
  private softRun: Sample[] = [];
  private recentDelays: number[] = [];
  private pending = new Map<number, number>();
  private nextId = 1;
  private sinceReset = 0;
  /** The last estimate, kept when its samples age out (a long split) or are reset: never fall back to 0. */
  private lastGood: Sample | null = null;
  /** After a reconnect: not ready until a fresh sample agrees (the other clock may have jumped while apart). */
  private needFresh = false;
  /** Confirmed clock jumps. */
  jumps = 0;
  /** Samples rejected (impossible timestamps, unknown pongs). */
  rejected = 0;

  constructor(clock: Clock, reference: boolean, config: Partial<SharedClockConfig> = {}) {
    this.clock = clock;
    this.reference = reference;
    this.cfg = { ...DEFAULT_CLOCK, ...config };
  }

  /** Local clock, ms. */
  localNow(): number {
    return this.clock.now();
  }

  /** Shared-clock ms: the host's clock, as well as this side can tell. */
  sharedNow(): number {
    return this.reference ? this.clock.now() : this.clock.now() + this.offset;
  }

  /** The estimated offset (other side's clock minus this one's), ms. 0 before any sample. */
  get offset(): number {
    return (this.best() ?? this.lastGood)?.offset ?? 0;
  }

  /** True once there has ever been an estimate (it may be old: see errorBound). */
  get hasEstimate(): boolean {
    return this.best() !== null || this.lastGood !== null;
  }

  /** The offset sharedNow() applies: 0 on the host. */
  get appliedOffset(): number {
    return this.reference ? 0 : this.offset;
  }

  /** The host's clock is the timeline, so it is always ready; the viewer once it has converged. */
  get ready(): boolean {
    return this.reference || this.converged();
  }

  /** Enough samples, a small enough bound (or plenty of samples), and no sign of a jump. */
  private converged(): boolean {
    this.prune();
    const b = this.best();
    if (!b || this.needFresh || this.suspects.length > 0 || this.sinceReset < this.cfg.minSamples) return false;
    return this.boundOf(b, this.clock.now()) <= this.cfg.readyBoundMs || this.sinceReset >= this.cfg.readyAnywaySamples;
  }

  /** Worst-case error of the offset now, ms (Infinity before any sample). Between the two clocks, on either side. */
  get errorBound(): number {
    this.prune();
    const b = this.best() ?? this.lastGood;
    return b ? this.boundOf(b, this.clock.now()) : Infinity;
  }

  /** Round trip of the best sample (the network part of it), ms, or null. */
  get minRtt(): number | null {
    return this.best()?.delay ?? null;
  }

  /** The highest round trip of the last 8 samples, ms, or null. */
  get recentMaxRtt(): number | null {
    return this.recentDelays.length ? Math.max(...this.recentDelays) : null;
  }

  /** How long to wait before the next ping. */
  nextPingDelay(): number {
    return this.sinceReset < this.cfg.fastSamples || !this.converged() ? this.cfg.fastIntervalMs : this.cfg.slowIntervalMs;
  }

  makePing(): PingStamp {
    const t0 = this.clock.now();
    for (const [id, t] of this.pending) if (Math.abs(t0 - t) > this.cfg.pingTimeoutMs) this.pending.delete(id);
    const id = this.nextId++;
    if (this.nextId > 0x7fffffff) this.nextId = 1;
    this.pending.set(id, t0);
    return { id, t0 };
  }

  /** The answer to the other side's ping, stamped with this side's local clock. */
  answer(p: PingStamp): PongStamp {
    const t = this.clock.now();
    return { id: p.id, t0: p.t0, t1: t, t2: t };
  }

  /** Takes an answer to one of this side's pings. Returns whether it was used. */
  onPong(p: PongStamp): boolean {
    const t3 = this.clock.now();
    const t0 = this.pending.get(p.id);
    if (t0 === undefined || t0 !== p.t0) {
      this.rejected++;
      return false;
    }
    this.pending.delete(p.id);
    const delay = t3 - t0 - (p.t2 - p.t1);
    if (!(delay >= 0) || delay > this.cfg.pingTimeoutMs || p.t2 < p.t1) {
      this.rejected++;
      return false;
    }
    const s: Sample = { offset: (p.t1 - t0 + (p.t2 - t3)) / 2, delay, at: t3 };
    this.recentDelays.push(delay);
    if (this.recentDelays.length > 8) this.recentDelays.shift();
    this.add(s);
    return true;
  }

  /** Forgets everything (for example when the other side is a different page). */
  /** The link is back: keep the estimate, but want a fresh agreeing sample before trusting it again. */
  revalidate(): void {
    this.needFresh = true;
  }

  /** Forgets the samples (the other side is a new page, with a new clock origin). The old estimate is kept as a fallback, not ready. */
  reset(): void {
    this.lastGood = this.best() ?? this.lastGood;
    this.samples = [];
    this.suspects = [];
    this.softRun = [];
    this.pending.clear();
    this.sinceReset = 0;
  }

  private add(s: Sample): void {
    this.prune();
    const best = this.best();
    if (best) {
      const tol = s.delay / 2 + this.boundOf(best, s.at) + this.cfg.jumpMarginMs;
      if (Math.abs(s.offset - best.offset) > tol) {
        const prev = this.suspects.at(-1);
        if (prev && Math.abs(prev.offset - s.offset) <= prev.delay / 2 + s.delay / 2 + this.cfg.jumpMarginMs) {
          // Two impossible samples that agree with each other: a clock jumped. Start again from them.
          this.samples = [prev, s];
          this.suspects = [];
          this.sinceReset = 2;
          this.needFresh = false;
          this.jumps++;
        } else {
          this.suspects = [s];
        }
        return;
      }
      // Soft check, for jumps smaller than the round trip: queueing and jitter can shift a sample by at
      // most half its extra delay over the best one; a run of samples shifted the same way by more than
      // that is a changed offset, not a slow path.
      const shift = s.offset - best.offset;
      const allowed = (s.delay - best.delay) / 2 + this.cfg.softMarginMs + this.cfg.skewPpm * 1e-6 * Math.abs(s.at - best.at);
      const run = this.softRun;
      if (s.delay >= best.delay && Math.abs(shift) > allowed && (run.length === 0 || Math.sign(run[0].offset - best.offset) === Math.sign(shift))) {
        run.push(s);
        if (run.length >= this.cfg.softRun) {
          this.samples = [...run];
          this.softRun = [];
          this.suspects = [];
          this.sinceReset = this.samples.length;
          this.needFresh = false;
          this.jumps++;
          return;
        }
      } else {
        this.softRun = [];
      }
    }
    this.suspects = [];
    this.needFresh = false;
    this.samples.push(s);
    if (this.samples.length > this.cfg.windowSamples) this.samples.shift();
    this.sinceReset++;
  }

  private prune(): void {
    const now = this.clock.now();
    if (this.samples.some((s) => Math.abs(now - s.at) > this.cfg.maxSampleAgeMs)) {
      this.lastGood = this.best() ?? this.lastGood;
      this.samples = this.samples.filter((s) => Math.abs(now - s.at) <= this.cfg.maxSampleAgeMs);
      if (this.samples.length === 0) this.sinceReset = 0;
    }
    if (this.suspects.some((s) => Math.abs(now - s.at) > this.cfg.maxSampleAgeMs)) this.suspects = [];
  }

  private best(): Sample | null {
    let b: Sample | null = null;
    for (const s of this.samples) if (!b || s.delay < b.delay) b = s;
    return b;
  }

  private boundOf(b: Sample, t: number): number {
    return b.delay / 2 + (this.cfg.skewPpm * 1e-6) * Math.abs(t - b.at) + 0.5;
  }
}
