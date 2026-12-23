// Sharing a screen, one at a time, over a connection of its own: the voices and the messages keep theirs.
// This decides who shares, makes and replaces the connection, and says how it goes; the browser's part is
// in browser.ts. The other side may be an older page that does not know the message: nothing happens then.
import { every, randomId, realClock, type Clock } from '../net/channel.ts';
import type { NightRoom } from '../ui/night/share.ts';
import type { KeyStore } from '../voice/mic.ts';
import { MAX_SDP, parseScreen, SCREEN_TYPE, type ScreenMsg, type Share, type Surface } from './messages.ts';
import { parseQuality, type Quality } from './quality.ts';

export const QUALITY_KEY = 'popcornsync.screen.quality';
const CONNECT_MS = 12_000;
/** A connection that says "disconnected" often comes back by itself within this. */
const BROKEN_MS = 4000;
const RETRY_MS = [500, 2000, 5000, 15_000];
const CHECK_MS = 500;
/** Until the other side has said something on this link, it is asked this often, and this many times: an older page never answers. */
const ASK_MS = 1000;
const ASKS = 30;

/** What Chrome gave: the screen, and its sound if it was switched on. */
export interface Capture {
  readonly stream: unknown;
  readonly sound: boolean;
  readonly surface: Surface | null;
  apply(q: Quality): Promise<void>;
  /** Chrome's own "Stop sharing", or the window that was shared is closed. */
  onEnded(fn: () => void): void;
  stop(): void;
}

/** What is known about the picture on its way, on either side. */
export interface Reading {
  width: number;
  height: number;
  fps: number;
  bps: number;
  /** Sharing: what holds the picture back, in Chrome's words (none, cpu, bandwidth). */
  limit?: string;
  codec?: string;
  /** In the graphics chip and not in the processor. */
  hardware?: boolean;
  /** Milliseconds of work a picture. */
  workMs?: number;
}

/** One attempt at a connection for the screen. */
export interface ScreenConn {
  /** The sharing side. */
  offer(): Promise<string>;
  accept(answer: string, q: Quality): Promise<void>;
  setQuality(q: Quality): Promise<void>;
  /** The watching side. */
  answer(offer: string): Promise<string>;
  onStream(fn: (stream: unknown) => void): void;
  /** Both. */
  onCandidate(fn: (candidate: string) => void): void;
  addCandidate(candidate: string): void;
  state(): string;
  read(): Promise<Reading | null>;
  close(): void;
}

export interface ScreenDeps {
  clock?: Clock;
  store?: KeyStore;
  /** Has to be called right in the press: Chrome's window opens. */
  capture(q: Quality): Promise<Capture>;
  /** capture: what to send; null on the watching side. */
  connect(capture: Capture | null, q: Quality): ScreenConn;
}

export type ScreenProblem = 'blocked' | 'failed';

export interface ScreenView {
  role: 'sharing' | 'watching' | null;
  /** The picture gets there. */
  live: boolean;
  sound: boolean;
  surface: Surface | null;
  /** Chrome's window is open. */
  picking: boolean;
  problem: ScreenProblem | null;
  /** They ended it, until something else is done. */
  endedByThem: boolean;
  /** What this laptop shares with, and the next time too; while watching, what they chose. */
  quality: Quality;
  /** Goes up with every new picture source: read stream() again. */
  version: number;
}

interface Line {
  n: number;
  conn: ScreenConn;
  since: number;
  brokenSince: number | null;
  /** The watching side has asked for another one. */
  asked: boolean;
}

export class ScreenSession {
  private readonly room: NightRoom;
  private readonly deps: ScreenDeps;
  private readonly clock: Clock;
  /** At the same moment the one who made the room wins. */
  private readonly wins: boolean;
  private readonly changed: () => void;
  private readonly offs: (() => void)[];
  private quality: Quality;
  private mine: { share: Share; capture: Capture } | null = null;
  private theirs: Share | null = null;
  private line: Line | null = null;
  private lastN = 0;
  /** The other side has been heard on this link, so it listens, too. */
  private heard = false;
  private asks = 0;
  private askedAt = 0;
  private failures = 0;
  private retryAt: number | null = null;
  private stream: unknown = null;
  private live = false;
  private version = 0;
  private picking = false;
  private problem: ScreenProblem | null = null;
  private endedByThem = false;
  private disposed = false;
  private lastRead: Reading | null = null;

  constructor(room: NightRoom, wins: boolean, deps: ScreenDeps, changed: () => void) {
    this.room = room;
    this.wins = wins;
    this.deps = deps;
    this.clock = deps.clock ?? realClock;
    this.changed = changed;
    this.quality = parseQuality(deps.store?.get(QUALITY_KEY) ?? null);
    this.offs = [
      room.events.on('message', (m) => this.onMessage(m)),
      room.events.on('peer-connected', () => this.onLink()),
      room.events.on('peer-left', ({ reason }) => {
        // Gone for good, not a line that is being repaired.
        if (reason !== 'lost' && this.theirs) this.endTheirs(true);
      }),
      every(this.clock, CHECK_MS, () => this.check()),
    ];
  }

  get active(): boolean {
    return this.mine !== null || this.theirs !== null;
  }

  view(): ScreenView {
    const share = this.mine?.share ?? this.theirs;
    return {
      role: this.mine ? 'sharing' : this.theirs ? 'watching' : null,
      live: this.live,
      sound: share?.sound ?? false,
      surface: share?.surface ?? null,
      picking: this.picking,
      problem: this.problem,
      endedByThem: this.endedByThem,
      quality: this.theirs ? { size: this.theirs.size, fps: this.theirs.fps } : this.quality,
      version: this.version,
    };
  }

  /** What to show in a <video>: their screen, or for a small preview this one. */
  picture(): unknown {
    return this.mine ? this.mine.capture.stream : this.stream;
  }

  async read(): Promise<Reading | null> {
    this.lastRead = (await this.line?.conn.read().catch(() => null)) ?? null;
    return this.lastRead;
  }

  /** For "Copy details": how it stands, and the picture as last read. */
  stats() {
    const { quality, ...view } = this.view();
    return { ...view, asked: quality, heard: this.heard, attempts: this.lastN, state: this.line?.conn.state() ?? null, picture: this.lastRead };
  }

  /** Opens Chrome's window; while sharing, to show something else. True once it is shared. */
  async start(q: Quality = this.quality): Promise<boolean> {
    if (this.disposed || this.picking || this.theirs) return false;
    this.remember(q);
    this.picking = true;
    this.problem = null;
    this.endedByThem = false;
    let capture: Capture | null = null;
    try {
      const asked = this.deps.capture(q);
      this.changed();
      capture = await asked;
    } catch (e) {
      const { name, message } = (e ?? {}) as { name?: string; message?: string };
      // "Cancel" in Chrome's window is an answer, not a problem. macOS refusing Chrome has the same name.
      if (name !== 'NotAllowedError') this.problem = 'failed';
      else if (/system/i.test(message ?? '')) this.problem = 'blocked';
    }
    this.picking = false;
    // They were first, or the page has moved on, while Chrome's window was open.
    if (!capture || this.disposed || this.theirs) {
      capture?.stop();
      if (!this.disposed) this.changed();
      return false;
    }
    this.mine?.capture.stop();
    const got = capture;
    this.mine = { capture, share: { id: this.mine?.share.id ?? randomId(8), sound: capture.sound, surface: capture.surface, ...this.quality } };
    capture.onEnded(() => {
      if (this.mine?.capture === got) this.end();
    });
    void capture.apply(this.quality).catch(() => {}); // it may have been changed meanwhile
    this.version++;
    this.failures = 0;
    this.say();
    this.connect();
    this.changed();
    return true;
  }

  setQuality(q: Quality): void {
    if (this.disposed || this.theirs || (q.size === this.quality.size && q.fps === this.quality.fps)) return;
    this.remember(q);
    if (this.mine) {
      const { capture } = this.mine;
      this.mine.share = { ...this.mine.share, ...this.quality };
      // The size first: what the encoder is told depends on it.
      void capture.apply(q).catch(() => {}).then(() => this.line?.conn.setQuality(this.quality)).catch(() => {});
      this.say();
    }
    this.changed();
  }

  /** Either side: it ends for both. */
  end(): void {
    if (this.mine) {
      this.dropMine();
      this.say();
    } else if (this.theirs) {
      this.send({ k: 'stop', id: this.theirs.id });
      this.endTheirs(false);
    } else return;
    this.changed();
  }

  /** What went wrong, or who ended it, has been read. */
  clear(): void {
    if (!this.problem && !this.endedByThem) return;
    this.problem = null;
    this.endedByThem = false;
    this.changed();
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const off of this.offs) off();
    this.mine?.capture.stop();
    this.mine = this.theirs = null;
    this.closeLine();
  }

  // ----

  private remember(q: Quality): void {
    this.quality = { size: q.size, fps: q.fps };
    this.deps.store?.set(QUALITY_KEY, JSON.stringify(this.quality));
  }

  private send(m: ScreenMsg): void {
    this.room.send({ t: SCREEN_TYPE, ...m });
  }

  private say(): void {
    this.askedAt = this.clock.now();
    this.send({ k: 'state', need: !this.heard, share: this.mine?.share ?? null });
  }

  /** A new link, perhaps to a page that has just been loaded. */
  private onLink(): void {
    this.heard = false;
    this.asks = 0;
    this.failures = 0;
    this.say();
  }

  private dropMine(): void {
    this.mine?.capture.stop();
    this.mine = null;
    this.closeLine();
  }

  private endTheirs(byThem: boolean): void {
    this.theirs = null;
    this.endedByThem = byThem;
    this.closeLine();
    this.changed();
  }

  private closeLine(): void {
    this.line?.conn.close();
    this.line = null;
    this.retryAt = null;
    this.live = false;
    if (this.stream) {
      this.stream = null;
      this.version++;
    }
  }

  private newLine(n: number, capture: Capture | null): Line {
    const conn = this.deps.connect(capture, this.quality);
    const line: Line = { n, conn, since: this.clock.now(), brokenSince: null, asked: false };
    const id = (this.mine?.share ?? this.theirs)!.id;
    conn.onCandidate((c) => {
      if (this.line === line) this.send({ k: 'ice', id, n, c });
    });
    this.line?.conn.close();
    this.line = line;
    this.retryAt = null;
    return line;
  }

  /** The sharing side makes every connection. */
  private connect(): void {
    const mine = this.mine;
    if (!mine || !this.room.linked || !this.heard) return;
    const line = this.newLine(++this.lastN, mine.capture);
    void line.conn.offer().then(
      (sdp) => {
        if (this.line !== line) return;
        if (sdp.length > MAX_SDP) throw new Error('the offer is too long');
        this.send({ k: 'offer', id: mine.share.id, n: line.n, sdp });
      },
    ).catch(() => this.broken(line));
  }

  private broken(line: Line): void {
    if (this.line !== line) return;
    if (this.mine) this.retryAt ??= this.clock.now() + RETRY_MS[Math.min(this.failures++, RETRY_MS.length - 1)]!;
    else if (this.theirs && !line.asked) {
      line.asked = true;
      this.send({ k: 'again', id: this.theirs.id, n: line.n });
    }
  }

  private check(): void {
    const { line } = this;
    const now = this.clock.now();
    if (this.room.linked && !this.heard && this.asks < ASKS && now - this.askedAt >= ASK_MS) {
      this.asks++;
      this.say();
    }
    if (!line) return;
    const state = line.conn.state();
    const live = state === 'connected' && (this.mine !== null || this.stream !== null);
    if (state === 'connected') {
      line.brokenSince = null;
      if (this.mine) this.failures = 0;
    } else {
      if (state === 'disconnected') line.brokenSince ??= now;
      if (state === 'failed' || state === 'closed'
        || (line.brokenSince !== null ? now - line.brokenSince >= BROKEN_MS : now - line.since >= CONNECT_MS)) this.broken(line);
    }
    if (this.retryAt !== null && now >= this.retryAt && this.room.linked) this.connect();
    if (live === this.live) return;
    this.live = live;
    this.changed();
  }

  private onMessage(raw: unknown): void {
    if (this.disposed) return;
    const m = parseScreen(raw);
    if (!m) return;
    if (m.k === 'state') {
      const first = !this.heard;
      this.heard = true;
      if (m.need) this.say();
      this.onState(m.share);
      // On a new link the picture's connection is made anew.
      if (first && this.mine) this.connect();
      return;
    }
    if (this.mine) {
      if (m.id !== this.mine.share.id) return;
      if (m.k === 'stop') {
        this.dropMine();
        this.endedByThem = true;
        this.say();
        return this.changed();
      }
      const { line } = this;
      if (!line || !('n' in m) || m.n !== line.n) return;
      if (m.k === 'answer') void line.conn.accept(m.sdp, this.quality).catch(() => this.broken(line));
      else if (m.k === 'ice') line.conn.addCandidate(m.c);
      else if (m.k === 'again') this.broken(line);
      return;
    }
    if (!this.theirs || m.id !== this.theirs.id) return;
    if (m.k === 'offer') {
      const line = this.newLine(m.n, null);
      line.conn.onStream((stream) => {
        if (this.line !== line) return;
        this.stream = stream;
        this.version++;
        this.changed();
      });
      const { id } = this.theirs;
      void line.conn.answer(m.sdp).then((sdp) => {
        if (this.line === line) this.send({ k: 'answer', id, n: line.n, sdp });
      }).catch(() => this.broken(line));
    } else if (m.k === 'ice' && this.line?.n === m.n) this.line.conn.addCandidate(m.c);
  }

  private onState(share: Share | null): void {
    if (!share) {
      if (this.theirs) this.endTheirs(true);
      return;
    }
    if (this.mine) {
      if (this.wins) return; // they give way when mine arrives
      this.dropMine();
      this.say();
    }
    if (this.theirs?.id !== share.id) {
      this.closeLine();
      this.problem = null;
      this.endedByThem = false;
    }
    this.theirs = share;
    this.changed();
  }
}
