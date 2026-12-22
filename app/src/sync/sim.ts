// Test-only simulation harness for the sync (not exported from index.ts): two simulated players, a fake
// link with latency, jitter, spikes, loss, duplicates and optional reordering, and a skewed clock per
// laptop, all driven by one FakeClock (net/fakeClock.ts). Everything is synchronous and seeded, so a
// scenario runs the same way every time.

import type { Clock } from '../net/channel.ts';
import { FakeClock } from '../net/fakeClock.ts';
import type { SharedClockConfig } from './clock.ts';
import type { DriftConfig } from './drift.ts';
import type { SyncMessage } from './messages.ts';
import type { SyncNote } from './notes.ts';
import { SyncSession, type PlayerPort, type SyncTiming, type SyncView } from './session.ts';
import type { PlaybackState } from './state.ts';

/** mulberry32: a small seeded PRNG, [0, 1). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** A laptop's clock: the fake clock with an offset, a rate error (ppm) and jumps (sleep, reload). */
export class SkewedClock implements Clock {
  private readonly base: FakeClock;
  private readonly offset: number;
  private readonly ppm: number;
  private jumped = 0;

  constructor(base: FakeClock, offsetMs: number, ppm: number) {
    this.base = base;
    this.offset = offsetMs;
    this.ppm = ppm;
  }

  now(): number {
    return this.base.now() * (1 + this.ppm * 1e-6) + this.offset + this.jumped;
  }

  /** The clock jumps by ms (forward or back). Timers already set keep their real delays. */
  jump(ms: number): void {
    this.jumped += ms;
  }

  setTimeout(fn: () => void, ms: number): unknown {
    return this.base.setTimeout(fn, ms / (1 + this.ppm * 1e-6));
  }

  clearTimeout(handle: unknown): void {
    this.base.clearTimeout(handle);
  }
}

export interface SimPlayerOptions {
  /** The media clock's rate error against true time. */
  mediaPpm?: number;
  /** Position readings are off by up to this (uniform), seconds. */
  noiseSec?: number;
  /** Chance a reading is off by outlierSec instead. */
  outlierProb?: number;
  outlierSec?: number;
  /** How long a seek leaves the player waiting, ms. */
  seekMs?: (from: number, to: number) => number;
  /** Length of the movie; the player stops there and (like a real one, readyState < HAVE_FUTURE_DATA) reports waiting. */
  durationSec?: number | null;
  seed?: number;
}

/** A player with a true position (in true time), noisy readings, seeks that wait, starvation and hiccups. */
export class SimPlayer implements PlayerPort {
  truePos = 0;
  playing = false;
  rate = 1;
  waiting = false;
  /** Seconds loaded from the playhead on; null: it does not say. */
  loaded: number | null = null;
  readonly plays: { g: number; pos: number }[] = [];
  readonly pauses: { g: number; pos: number }[] = [];
  readonly seeks: { g: number; to: number }[] = [];
  readonly rates: { g: number; rate: number }[] = [];
  private readonly fake: FakeClock;
  private readonly o: Required<Omit<SimPlayerOptions, 'seed'>>;
  private readonly rand: () => number;
  private last: number;
  private dataAt = 0;
  private frozenUntil = -Infinity;
  private listeners = new Set<(w: boolean) => void>();

  constructor(fake: FakeClock, options: SimPlayerOptions = {}) {
    this.fake = fake;
    this.o = { mediaPpm: 0, noiseSec: 0.01, outlierProb: 0.01, outlierSec: 0.04, seekMs: () => 40, durationSec: null, ...options };
    this.rand = rng(options.seed ?? 7);
    this.last = fake.now();
  }

  /** True time now, ms. */
  get g(): number {
    return this.fake.now();
  }

  /** Brings the true position up to now. */
  integrate(): void {
    const g = this.fake.now();
    const from = this.last;
    this.last = g;
    if (!this.playing || this.waiting) return;
    const start = Math.max(from, this.frozenUntil);
    if (g > start) this.truePos += ((g - start) / 1000) * this.rate * (1 + this.o.mediaPpm * 1e-6);
    const d = this.o.durationSec;
    if (d !== null && this.truePos >= d) {
      this.truePos = d;
      if (!this.waiting) {
        // Nothing to play after the end.
        this.waiting = true;
        for (const fn of [...this.listeners]) fn(true);
      }
    }
  }

  duration(): number | null {
    return this.o.durationSec;
  }

  ahead(): number | null {
    return this.loaded;
  }

  position(): number {
    this.integrate();
    const r = this.rand();
    const noise = r < this.o.outlierProb ? (this.rand() < 0.5 ? -1 : 1) * this.o.outlierSec : (this.rand() * 2 - 1) * this.o.noiseSec;
    return Math.max(0, this.truePos + noise);
  }

  play(): void {
    this.integrate();
    this.playing = true;
    this.plays.push({ g: this.g, pos: this.truePos });
  }

  pause(): void {
    this.integrate();
    this.playing = false;
    this.pauses.push({ g: this.g, pos: this.truePos });
  }

  seek(sec: number): void {
    this.integrate();
    const from = this.truePos;
    this.truePos = Math.max(0, sec);
    this.seeks.push({ g: this.g, to: this.truePos });
    this.waitFor(this.o.seekMs(from, this.truePos));
  }

  setRate(rate: number): void {
    this.integrate();
    this.rate = rate;
    this.rates.push({ g: this.g, rate });
  }

  onWaitingChange(fn: (waiting: boolean) => void): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  /** No data for ms: waiting (the network or the disk is slow). */
  starve(ms: number): void {
    this.integrate();
    this.waitFor(ms);
  }

  /** The picture freezes for ms without the player saying so (a decoder hiccup). */
  hiccup(ms: number): void {
    this.integrate();
    this.frozenUntil = Math.max(this.frozenUntil, this.g + ms);
  }

  private waitFor(ms: number): void {
    this.dataAt = Math.max(this.dataAt, this.g + Math.max(1, ms));
    this.setWaiting(true);
    this.fake.setTimeout(() => {
      if (this.fake.now() >= this.dataAt) {
        this.integrate();
        this.setWaiting(false);
      }
    }, this.dataAt - this.g);
  }

  private setWaiting(w: boolean): void {
    if (this.waiting === w) return;
    if (!w && this.o.durationSec !== null && this.truePos >= this.o.durationSec) return;
    this.integrate();
    this.waiting = w;
    for (const fn of [...this.listeners]) fn(w);
  }
}

export interface SimNetOptions {
  latencyMs?: number;
  /** Extra one-way latency host to viewer (side 0 to 1), for an asymmetric path. */
  a2bExtraMs?: number;
  /** Mean of an exponential extra delay per message. */
  jitterMs?: number;
  spikeProb?: number;
  spikeMs?: number;
  spikeDir?: 'a2b' | 'b2a' | 'both';
  loss?: number;
  dup?: number;
  /** In order per direction (like the real control channel). Off: messages can overtake. */
  ordered?: boolean;
  seed?: number;
}

/** The link between side 0 (host) and side 1 (viewer). Messages go through JSON, as on the wire. */
export class SimNet {
  up = false;
  readonly stats = { sent: 0, delivered: 0, lost: 0, duplicated: 0 };
  private o: Required<SimNetOptions>;
  private readonly fake: FakeClock;
  private rand: () => number;
  private gen = 0;
  private lastDeliver = [0, 0];
  private handlers: [((m: unknown) => void) | null, ((m: unknown) => void) | null] = [null, null];

  constructor(fake: FakeClock, options: SimNetOptions = {}) {
    this.fake = fake;
    this.o = { latencyMs: 20, a2bExtraMs: 0, jitterMs: 3, spikeProb: 0, spikeMs: 200, spikeDir: 'both', loss: 0, dup: 0, ordered: true, seed: 1, ...options };
    this.rand = rng(this.o.seed);
  }

  setOptions(options: SimNetOptions): void {
    this.o = { ...this.o, ...options };
  }

  onReceive(side: 0 | 1, fn: (m: unknown) => void): void {
    this.handlers[side] = fn;
  }

  connect(): void {
    this.up = true;
    this.gen++;
  }

  cut(): void {
    this.up = false;
    this.gen++;
  }

  /** Delivers a raw object to a side as if it came over the link (for malformed-message tests). */
  inject(to: 0 | 1, raw: unknown): void {
    this.handlers[to]?.(raw);
  }

  send(from: 0 | 1, msg: SyncMessage): boolean {
    if (!this.up) return false;
    this.stats.sent++;
    if (this.rand() < this.o.loss) {
      this.stats.lost++;
      return true;
    }
    const copies = this.rand() < this.o.dup ? 2 : 1;
    if (copies === 2) this.stats.duplicated++;
    const text = JSON.stringify(msg);
    for (let i = 0; i < copies; i++) this.schedule(from, text);
    return true;
  }

  private schedule(from: 0 | 1, text: string): void {
    const o = this.o;
    const dir = from === 0 ? 'a2b' : 'b2a';
    let delay = o.latencyMs + (from === 0 ? o.a2bExtraMs : 0) - Math.log(1 - this.rand()) * o.jitterMs;
    if ((o.spikeDir === 'both' || o.spikeDir === dir) && this.rand() < o.spikeProb) delay += o.spikeMs * (0.5 + this.rand());
    let at = this.fake.now() + delay;
    if (o.ordered) at = Math.max(at, this.lastDeliver[from]);
    this.lastDeliver[from] = at;
    const gen = this.gen;
    const to = from === 0 ? 1 : 0;
    this.fake.setTimeout(() => {
      if (gen !== this.gen || !this.up) return;
      this.stats.delivered++;
      this.handlers[to]?.(JSON.parse(text));
    }, at - this.fake.now());
  }
}

export interface PairOptions {
  net?: SimNetOptions;
  hostClock?: { offsetMs?: number; ppm?: number };
  viewerClock?: { offsetMs?: number; ppm?: number };
  hostPlayer?: SimPlayerOptions;
  viewerPlayer?: SimPlayerOptions;
  timing?: Partial<SyncTiming>;
  clockConfig?: Partial<SharedClockConfig>;
  driftConfig?: Partial<DriftConfig>;
  hostInitial?: PlaybackState;
}

export interface Side {
  session: SyncSession;
  player: SimPlayer;
  clock: SkewedClock;
  notes: SyncNote[];
  views: { g: number; view: SyncView }[];
  sent: SyncMessage[];
}

export interface Pair {
  fake: FakeClock;
  net: SimNet;
  host: Side;
  viewer: Side;
  connect(): void;
  /** Cuts the link; each side notices after its own delay (channel close at once, or silence). */
  cut(hostNoticesMs?: number, viewerNoticesMs?: number): void;
  run(ms: number): void;
  /** The viewer's offset estimate minus the true offset, ms. */
  clockError(): number;
  /** How far apart the two pictures are, seconds (true positions). */
  gap(): number;
  /**
   * The page of one side reloads: a new session, actor id, player (at 0) and a clock whose origin starts
   * again at clockNowMs (performance.now() on a new page). The other side gets nothing (a lost link).
   */
  reload(role: 'host' | 'viewer', clockNowMs?: number): Side;
  dispose(): void;
}

/** Viewer seeks outside its cache take 2 s (the fetch), inside 60 ms; the host's local file 30 ms. */
export const viewerSeekMs = (from: number, to: number): number => (Math.abs(to - from) < 20 ? 60 : 2000);

export function createPair(o: PairOptions = {}): Pair {
  const fake = new FakeClock();
  fake.advance(1000);
  const hostClock = new SkewedClock(fake, o.hostClock?.offsetMs ?? 5_000_000, o.hostClock?.ppm ?? 20);
  const viewerClock = new SkewedClock(fake, o.viewerClock?.offsetMs ?? 123_456, o.viewerClock?.ppm ?? -35);
  const net = new SimNet(fake, o.net);
  let pages = 2;
  const mk = (role: 'host' | 'viewer', clock: SkewedClock, player: SimPlayer, side: 0 | 1, actorId = role === 'host' ? 'host0001' : 'view0002'): Side => {
    const sent: SyncMessage[] = [];
    const session = new SyncSession({
      role,
      clock,
      player,
      actorId,
      send: (m) => {
        sent.push(m);
        return net.send(side, m);
      },
      timing: o.timing,
      clockConfig: o.clockConfig,
      driftConfig: o.driftConfig,
      initial: role === 'host' ? o.hostInitial : undefined,
    });
    const s: Side = { session, player, clock, notes: [], views: [], sent };
    session.events.on('note', (n) => s.notes.push(n));
    session.events.on('view', (v) => s.views.push({ g: fake.now(), view: v }));
    net.onReceive(side, (m) => session.receive(m));
    return s;
  };
  const hostPlayerOpts: SimPlayerOptions = { seekMs: () => 30, mediaPpm: 40, seed: 11, ...o.hostPlayer };
  const viewerPlayerOpts: SimPlayerOptions = { seekMs: viewerSeekMs, mediaPpm: -60, seed: 22, ...o.viewerPlayer };
  const host = mk('host', hostClock, new SimPlayer(fake, hostPlayerOpts), 0);
  const viewer = mk('viewer', viewerClock, new SimPlayer(fake, viewerPlayerOpts), 1);
  return {
    fake,
    net,
    host,
    viewer,
    connect() {
      net.connect();
      host.session.linkUp();
      viewer.session.linkUp();
    },
    cut(hostNoticesMs = 0, viewerNoticesMs = 0) {
      net.cut();
      fake.setTimeout(() => host.session.linkDown(), hostNoticesMs);
      fake.setTimeout(() => viewer.session.linkDown(), viewerNoticesMs);
    },
    run(ms) {
      fake.advance(ms);
    },
    clockError() {
      return viewer.session.clock.appliedOffset - (host.clock.now() - viewer.clock.now());
    },
    reload(role, clockNowMs = 2000) {
      const old = role === 'host' ? host : viewer;
      old.session.dispose();
      const ppm = role === 'host' ? (o.hostClock?.ppm ?? 20) : (o.viewerClock?.ppm ?? -35);
      const clock = new SkewedClock(fake, 0, ppm);
      clock.jump(clockNowMs - clock.now());
      const player = new SimPlayer(fake, { ...(role === 'host' ? hostPlayerOpts : viewerPlayerOpts), seed: 100 + pages });
      const fresh = mk(role, clock, player, role === 'host' ? 0 : 1, `${role === 'host' ? 'host' : 'view'}${String(++pages).padStart(4, '0')}`);
      Object.assign(old, fresh);
      return old;
    },
    gap() {
      host.player.integrate();
      viewer.player.integrate();
      return Math.abs(host.player.truePos - viewer.player.truePos);
    },
    dispose() {
      host.session.dispose();
      viewer.session.dispose();
    },
  };
}

/** Percentile of a list (nearest rank). */
export function percentile(xs: number[], p: number): number {
  if (!xs.length) return NaN;
  const s = [...xs].sort((a, b) => a - b);
  return s[Math.min(s.length - 1, Math.max(0, Math.ceil((p / 100) * s.length) - 1))];
}
