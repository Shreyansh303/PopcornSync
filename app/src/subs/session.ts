// The shared subtitles: which file and what timing, the same on both laptops, and the file's bytes sent
// across in acknowledged pages. Everything is in memory: nothing about subtitles is stored.
// See app/README.md, "Subtitles".
//
// Each laptop keeps the last few files of this movie with their timing, so that switching back needs no
// choosing and, when both have the file, no sending. Which one is in use is shared; the list is not.
//
// Order of changes: each register (file, timing) carries a counter and its author's id. A change by hand
// counts max(previous + 1, now in ms), so it beats everything seen before and, between changes made
// apart, the later one wins. A file found beside the movie counts from 1, so it never beats a change by
// hand. The movie is the host's: registers of another movie are dropped.
import { Emitter, every, randomId, realClock, type Clock } from '../net/channel.ts';
import { sha256Hex, type Role } from '../net/protocol.ts';
import type { RoomEvents } from '../net/room.ts';
import { bestOf, isSrtName, languageOf } from './files.ts';
import {
  fromBase64,
  MAX_FILE_NAME,
  MAX_OFFSET_MS,
  newer,
  PAGE_BYTES,
  parseSubsWire,
  SUBS_TYPE,
  toBase64,
  type FileReg,
  type SharedState,
  type SubsWire,
  type TimeReg,
} from './messages.ts';
import { CueIndex, readSrt, SRT_PROBLEMS, type Cue } from './srt.ts';

/** How often to ask again for a state or a page that has not come. */
const RETRY_MS = 2000;
const PAGE_TIMEOUT_MS = 6000;
/** Repeated timing steps go out as one change, this long after the last one (or the key's release). */
export const SEND_AFTER_MS = 400;
/** A file that arrives broken is asked for this many times per link. */
export const MAX_ATTEMPTS = 3;
/** Counters below this are files found beside the movie. */
const FOUND_REVS = 1000;
/** Files kept for this movie, the one in use included. */
export const MAX_KEPT = 5;
export const NOT_SRT = 'Only .srt files work as subtitles.';
export const LOST = 'Neither laptop has the subtitles file any more. Add the file again.';
export const ARRIVED_BROKEN = 'The subtitles didn’t arrive intact. Add the file again.';

export interface SubsRoom {
  readonly events: Emitter<RoomEvents>;
  readonly linked: boolean;
  readonly role: Role;
  send(msg: { t: string; [field: string]: unknown }): boolean;
}

export interface SubsSessionOptions {
  clock?: Clock;
  /** Wall time, ms since 1970. */
  now?: () => number;
}

export type SubsNote =
  /** `instead`: there were others before. */
  | { who: 'you' | 'peer'; kind: 'added'; language: string | null; instead?: boolean }
  | { who: 'you' | 'peer'; kind: 'removed' }
  | { who: 'you' | 'peer'; kind: 'reset' }
  | { who: 'you' | 'peer'; kind: 'timing'; ms: number };

export interface SubsView {
  file: {
    id: string;
    name: string;
    language: string | null;
    from: 'you' | 'peer';
    /** Found beside the movie on this laptop. */
    found: boolean;
    /** False while its bytes are still coming. */
    ready: boolean;
    cues: number;
    received: number;
    size: number;
  } | null;
  offsetMs: number;
  /** The files of this movie kept on this laptop, the last added first. */
  files: { id: string; name: string; language: string | null; inUse: boolean }[];
  problem: string | null;
}

export interface SubsStats {
  pagesSent: number;
  pagesReceived: number;
  /** Malformed messages, and pages or files that did not check out. */
  rejected: number;
  statesSent: number;
}

interface Content {
  id: string;
  bytes: Uint8Array<ArrayBuffer>;
  cues: CueIndex;
  name: string;
  language: string | null;
  /** Its timing when it was last in use. */
  offsetMs: number;
}

export class SubsSession {
  readonly events = new Emitter<{ change: void; note: SubsNote }>();
  private readonly clock: Clock;
  private readonly now: () => number;
  private readonly self = randomId(8);
  private room: SubsRoom | null = null;
  private unsubs: (() => void)[] = [];
  private state: SharedState = { movie: null, file: null, time: null };
  /** The movie this laptop has open (it counts while this is the host). */
  private ownMovie: string | null = null;
  /** The shared file's bytes, when held. */
  private content: Content | null = null;
  /** The file found beside this laptop's movie: kept, so it can be sent after a reload of either side. */
  private foundContent: Content | null = null;
  private kept: Content[] = [];
  /** Shown while the bytes of the ones chosen instead are still coming. */
  private until: { content: Content; offsetMs: number } | null = null;
  private problem: string | null = null;
  // Against the other side.
  private peerHeard = false;
  /** Has had a state from the other side at least once: later differences are news, worth a note. */
  private met = false;
  private peerHolds: string | null = null;
  private owed = false;
  // The file coming in.
  private partial: { id: string; bytes: Uint8Array<ArrayBuffer>; got: number } | null = null;
  private asked: number | null = null;
  private attempts = 0;
  /** A timing change waiting to be sent: `sendTimer` runs unless a key is still held. */
  private unsent = false;
  private holding = false;
  private sendTimer: unknown = null;
  /** Counts local file choices, so a slow read cannot undo a later one. */
  private picks = 0;
  private readonly counts: SubsStats = { pagesSent: 0, pagesReceived: 0, rejected: 0, statesSent: 0 };

  constructor(opts: SubsSessionOptions = {}) {
    this.clock = opts.clock ?? realClock;
    this.now = opts.now ?? Date.now;
  }

  get role(): Role {
    return this.room?.role ?? 'host';
  }

  // ---- room ------------------------------------------------------------------------------------

  /** Shares with the other person in this room. Returns the detach. */
  attach(room: SubsRoom): () => void {
    this.detach();
    if (room.role === 'viewer') this.reset();
    this.room = room;
    this.met = false;
    this.unsubs = [
      room.events.on('message', (m) => this.onMessage(m)),
      room.events.on('peer-connected', () => this.onLink()),
      room.events.on('link-restored', () => this.onLink()),
      room.events.on('link-lost', () => this.onLink()),
      room.events.on('peer-left', () => this.onLink()),
      room.events.on('taken-over', () => this.detach()),
      every(this.clock, RETRY_MS, () => this.tick()),
    ];
    this.onLink();
    return () => {
      if (this.room === room) this.detach();
    };
  }

  detach(): void {
    const room = this.room;
    if (!room) return;
    this.flushSend();
    this.unsubs.forEach((u) => u());
    this.unsubs = [];
    this.room = null;
    this.peerHeard = false;
    this.peerHolds = null;
    this.asked = null;
    // A viewer keeps nothing of the host's subtitles once it has left.
    if (room.role === 'viewer') this.reset();
    this.changed();
  }

  private reset(): void {
    this.state = { movie: null, file: null, time: null };
    this.content = this.until = null;
    this.foundContent = null;
    this.kept = [];
    this.partial = null;
    this.problem = null;
    this.ownMovie = null;
  }

  // ---- this laptop's actions --------------------------------------------------------------------

  /** The movie opened on this laptop. Another movie than before clears the subtitles and timing. */
  setMovie(key: string): void {
    if (this.role === 'viewer') return;
    this.picks++;
    if (this.ownMovie !== key) this.foundContent = null;
    this.ownMovie = key;
    const before = this.state.movie;
    if (before === key) return;
    this.state.movie = key;
    if (before !== null) {
      this.cancelSend();
      this.state.file = this.state.time = null;
      this.content = this.partial = this.until = null;
      this.kept = [];
      this.problem = null;
    }
    this.sendState(false);
    this.changed();
  }

  /** A file chosen by hand. Resolves to false (and says why in view().problem) when it cannot be used. */
  add(name: string, bytes: Uint8Array<ArrayBuffer>): Promise<boolean> {
    return this.take(name, bytes, false);
  }

  /** Several at once: all are kept, and the one that fits best is used (the language in use, then this person's). */
  async addAll(files: { name: string; bytes: Uint8Array<ArrayBuffer> }[], language = 'en'): Promise<boolean> {
    const pick = ++this.picks;
    const movie = this.ownMovie;
    const good: Content[] = [];
    let problem: string | null = null;
    for (const f of files.slice(0, MAX_KEPT * 4)) {
      const read = await this.read(f.name, f.bytes);
      if (typeof read === 'string') problem ??= read;
      else if (!good.some((c) => c.id === read.id)) good.push(read);
    }
    if (pick !== this.picks || movie !== this.ownMovie) return false;
    const best = bestOf(good, this.state.file?.id ? this.state.file.language : null, language);
    // The best one last: it is the last to be forgotten.
    for (const c of good) if (c !== best) this.keep(c);
    this.problem = best ? null : problem;
    if (best) this.use(this.keep(best));
    else this.changed();
    return best !== null;
  }

  /** One of view().files, for both. */
  choose(id: string): void {
    const content = this.kept.find((c) => c.id === id);
    if (!content || this.state.file?.id === id) return;
    this.picks++;
    this.problem = null;
    this.use(content);
  }

  /** Files that are no .srt were chosen or dropped. */
  refuse(why = NOT_SRT): void {
    this.problem = why;
    this.changed();
  }

  /** What went wrong has been read. */
  clearProblem(): void {
    if (this.problem === null || this.problem === ARRIVED_BROKEN) return;
    this.problem = null;
    this.changed();
  }

  /** Reads a file; a string says what is wrong with it. */
  private async read(rawName: string, bytes: Uint8Array<ArrayBuffer>): Promise<Content | string> {
    if (!isSrtName(rawName)) return NOT_SRT;
    const parsed = readSrt(bytes);
    if (!parsed.ok) return SRT_PROBLEMS[parsed.problem];
    const name = rawName.replace(/[\u0000-\u001f\u007f]/g, ' ').slice(-MAX_FILE_NAME);
    return { id: await sha256Hex(bytes), bytes, cues: new CueIndex(parsed.cues), name, language: languageOf(name), offsetMs: 0 };
  }

  /** On top of the list. The same file again is the one already there, under its new name. */
  private keep(content: Content): Content {
    const same = this.kept.find((c) => c.id === content.id);
    const one = same ? Object.assign(same, { name: content.name, language: content.language }) : content;
    this.kept = [one, ...this.kept.filter((c) => c !== one)];
    while (this.kept.length > MAX_KEPT) {
      const at = this.kept.findLastIndex((c) => c !== one && c.id !== this.state.file?.id);
      this.kept.splice(at, 1);
    }
    return one;
  }

  /** Remembers the timing of the one in use, before another takes its place. */
  private leave(): void {
    const id = this.state.file?.id;
    const old = this.kept.find((c) => c.id === id);
    if (old) old.offsetMs = this.offsetMs;
  }

  /** Makes a kept file the shared one, with the timing it had. */
  private use(content: Content): void {
    const current = this.state.file;
    this.leave();
    this.cancelSend();
    const { id, name, language, bytes, offsetMs } = content;
    const instead = Boolean(current?.id) && current!.id !== id;
    this.state.file = { rev: this.nextRev(current), by: this.self, id, name, language, size: bytes.length, from: this.role };
    if (this.offsetMs !== offsetMs) this.state.time = { rev: this.nextRev(this.state.time), by: this.self, ms: offsetMs, of: id, reset: false, from: this.role };
    this.content = content;
    this.partial = this.until = null;
    this.events.emit('note', { who: 'you', kind: 'added', language, ...(instead ? { instead } : {}) });
    this.sendState(false);
    this.changed();
  }

  /**
   * The file found beside this laptop's movie (`movie`: its key). It never replaces a choice made by hand,
   * and is dropped when another movie was opened while it was read.
   */
  found(name: string, bytes: Uint8Array<ArrayBuffer>, movie = this.ownMovie): Promise<boolean> {
    return this.role === 'viewer' || movie !== this.ownMovie ? Promise.resolve(false) : this.take(name, bytes, true);
  }

  private async take(rawName: string, bytes: Uint8Array<ArrayBuffer>, found: boolean): Promise<boolean> {
    const pick = ++this.picks;
    const movie = this.ownMovie;
    const read = await this.read(rawName, bytes);
    if (pick !== this.picks || movie !== this.ownMovie) return false;
    if (typeof read === 'string') {
      this.problem = read;
      this.changed();
      return false;
    }
    this.problem = null;
    const content = this.keep(read);
    if (!found) {
      this.use(content);
      return true;
    }
    const { id, name, language } = content;
    this.foundContent = content;
    const current = this.state.file;
    if (!current || current.rev < FOUND_REVS) {
      if (current?.id === id) this.content = content;
      else {
        this.state.file = { rev: (current?.rev ?? 0) + 1, by: this.self, id, name, language, size: bytes.length, from: this.role };
        this.content = content;
        this.partial = this.until = null;
      }
    } else if (current.id === id) this.content = content;
    // The shared file was lost on both laptops (both reloaded mid-way): this one takes over.
    else if (this.peerHeard && this.peerHolds !== current.id && !this.held() && current.id) this.useFound();
    this.sendState(false);
    this.changed();
    return true;
  }

  remove(): void {
    const current = this.state.file;
    if (!current?.id) return;
    this.picks++;
    this.leave();
    this.cancelSend();
    this.state.file = { rev: this.nextRev(current), by: this.self, id: null, name: '', language: null, size: 0, from: this.role };
    this.content = this.partial = this.until = null;
    this.problem = null;
    this.events.emit('note', { who: 'you', kind: 'removed' });
    this.sendState(false);
    this.changed();
  }

  /** Moves the subtitles by `ms` (positive: later) for both. Quick steps go out as one change. */
  nudge(ms: number): void {
    this.retime(this.offsetMs + ms, false);
  }

  resetTiming(): void {
    this.retime(0, true);
  }

  private retime(target: number, reset: boolean): void {
    const id = this.state.file?.id;
    if (!id || !Number.isFinite(target)) return;
    const before = this.offsetMs;
    const ms = Math.round(Math.max(-MAX_OFFSET_MS, Math.min(MAX_OFFSET_MS, target)));
    if (ms === before) return;
    this.state.time = { rev: this.nextRev(this.state.time), by: this.self, ms, of: id, reset, from: this.role };
    this.cancelSend();
    if (reset) {
      this.events.emit('note', { who: 'you', kind: 'reset' });
      this.sendState(false);
    } else {
      this.events.emit('note', { who: 'you', kind: 'timing', ms: ms - before });
      this.unsent = true;
      if (!this.holding) this.sendSoon();
    }
    this.changed();
  }

  private nextRev(current: { rev: number } | null): number {
    return Math.max((current?.rev ?? 0) + 1, this.now(), FOUND_REVS);
  }

  /** A timing key is down: its steps go out together once it is up. */
  holdTiming(): void {
    this.holding = true;
    if (this.sendTimer !== null) this.clock.clearTimeout(this.sendTimer);
    this.sendTimer = null;
  }

  releaseTiming(): void {
    this.holding = false;
    if (this.unsent) this.sendSoon();
  }

  private sendSoon(): void {
    if (this.sendTimer !== null) this.clock.clearTimeout(this.sendTimer);
    this.sendTimer = this.clock.setTimeout(() => this.flushSend(), SEND_AFTER_MS);
  }

  private cancelSend(): void {
    if (this.sendTimer !== null) this.clock.clearTimeout(this.sendTimer);
    this.sendTimer = null;
    this.unsent = false;
  }

  private flushSend(): void {
    if (!this.unsent) return;
    this.cancelSend();
    this.sendState(false);
  }

  // ---- reading ---------------------------------------------------------------------------------

  get offsetMs(): number {
    const { file, time } = this.state;
    return time && time.of === file?.id ? time.ms : 0;
  }

  /** The cues to show at a movie time, in seconds, with the shared timing applied. */
  cuesAt(movieSec: number): Cue[] {
    const held = this.held();
    const c = held ?? this.until?.content;
    const offset = held ? this.offsetMs : (this.until?.offsetMs ?? 0);
    // Rounded to the millisecond, so a cue boundary is not missed by a float's last digit.
    return c ? c.cues.at(Math.round(movieSec * 1000 - offset) / 1000) : [];
  }

  private held(): Content | null {
    const id = this.state.file?.id;
    return id && this.content?.id === id ? this.content : null;
  }

  shared(): SharedState {
    return { ...this.state };
  }

  view(): SubsView {
    const f = this.state.file;
    const held = this.held();
    return {
      file: f?.id
        ? {
            id: f.id,
            name: f.name,
            language: f.language,
            from: f.from === this.role ? 'you' : 'peer',
            found: this.foundContent?.id === f.id,
            ready: held !== null,
            cues: held?.cues.cues.length ?? 0,
            received: held ? f.size : this.partial?.id === f.id ? this.partial.got : 0,
            size: f.size,
          }
        : null,
      offsetMs: this.offsetMs,
      files: this.kept.map((c) => ({ id: c.id, name: c.name, language: c.language, inUse: c.id === f?.id })),
      problem: this.problem ?? (f?.id && !held && this.room?.linked && this.peerHeard && this.peerHolds !== f.id ? LOST : null),
    };
  }

  stats(): SubsStats {
    return { ...this.counts };
  }

  // ---- the link --------------------------------------------------------------------------------

  private onLink(): void {
    this.peerHeard = false;
    this.peerHolds = null;
    this.asked = null;
    this.attempts = 0;
    this.owed = false;
    if (this.problem === ARRIVED_BROKEN) this.problem = null;
    if (this.room?.linked) this.sendState(true);
    this.changed();
  }

  private tick(): void {
    if (!this.room?.linked) return;
    if (!this.peerHeard) this.sendState(true);
    else if (this.owed) this.sendState(false);
    if (this.asked !== null && this.clock.now() - this.asked >= PAGE_TIMEOUT_MS) this.asked = null;
    this.fetch();
  }

  private wire(msg: SubsWire): boolean {
    return this.room?.linked ? this.room.send({ t: SUBS_TYPE, ...msg }) : false;
  }

  private sendState(need: boolean): void {
    if (!this.room?.linked) return;
    const sent = this.wire({ k: 'state', ...this.state, have: this.held() !== null, need });
    this.owed = !sent;
    if (sent) this.counts.statesSent++;
  }

  private onMessage(raw: RoomEvents['message']): void {
    if ((raw as { t?: unknown }).t !== SUBS_TYPE || !this.room) return;
    const w = parseSubsWire(raw);
    if (!w) {
      this.counts.rejected++;
      return;
    }
    if (w.k === 'state') this.onState(w);
    else if (w.k === 'get') this.onGet(w.id, w.from);
    else if (w.k === 'page') void this.onPage(w.id, w.from, w.data);
    else this.onNone(w.id);
  }

  private onState(w: SubsWire & { k: 'state' }): void {
    const first = !this.met;
    this.met = this.peerHeard = true;
    const mine = this.state;
    const otherMovie = w.movie !== null && mine.movie !== null && w.movie !== mine.movie;
    if (otherMovie && this.role === 'host' && this.ownMovie !== null) {
      this.peerHolds = null;
      this.sendState(false); // the host's movie counts: they take this
      return;
    }
    const before = { id: mine.file?.id ?? null, ms: this.offsetMs, content: this.held() };
    this.leave();
    let fileNews: FileReg | null = null;
    let timeNews: TimeReg | null = null;
    if (otherMovie) {
      this.cancelSend();
      this.state = { movie: w.movie, file: w.file, time: w.time };
      this.content = this.partial = this.until = null;
      this.kept = [];
      this.problem = null;
    } else {
      mine.movie ??= w.movie;
      if (newer(w.file, mine.file)) fileNews = mine.file = w.file;
      if (newer(w.time, mine.time)) timeNews = mine.time = w.time;
    }
    const id = this.state.file?.id ?? null;
    // Added again, too: the same file from a side that has it gets a fresh start.
    if (id !== before.id || (fileNews && !this.held())) {
      this.asked = null;
      this.attempts = 0;
      this.problem = null;
      if (this.content?.id !== id) this.content = id === null ? null : ([...this.kept, this.foundContent].find((c) => c?.id === id) ?? null);
      // Theirs take a moment to come over: the ones from before stay until then.
      if (id === null || this.content || otherMovie) this.until = null;
      else if (before.content) this.until = { content: before.content, offsetMs: before.ms };
      if (this.partial?.id !== id) this.partial = null;
    }
    if (!first && fileNews && id !== before.id) {
      const who = fileNews.from === this.role ? 'you' : 'peer';
      this.events.emit('note', id === null ? { who, kind: 'removed' } : { who, kind: 'added', language: fileNews.language, ...(before.id !== null ? { instead: true } : {}) });
    } else if (!first && timeNews && id === before.id && this.offsetMs !== before.ms) {
      const who = timeNews.from === this.role ? 'you' : 'peer';
      this.events.emit('note', timeNews.reset ? { who, kind: 'reset' } : { who, kind: 'timing', ms: this.offsetMs - before.ms });
    }
    this.peerHolds = w.have && w.file?.id ? w.file.id : null;
    // Tell them what they lack: a newer change, or that the bytes can be had here.
    const ahead = newer(this.state.file, w.file) || newer(this.state.time, w.time) || (this.state.movie !== null && w.movie === null);
    if (w.need || ahead) this.sendState(false);
    // Neither side has the shared file (both lost it mid-way): the one beside this movie takes over.
    if (!w.have && w.file?.id === id && id !== null && !this.held()) this.useFound();
    this.changed();
    this.fetch();
  }

  private useFound(): void {
    const found = this.foundContent;
    if (this.role !== 'host' || !found || !this.state.file) return;
    const { id, name, language, bytes } = this.keep(found);
    this.state.file = { rev: this.nextRev(this.state.file), by: this.self, id, name, language, size: bytes.length, from: this.role };
    this.content = found;
    this.partial = this.until = null;
    this.sendState(false);
  }

  // ---- the file --------------------------------------------------------------------------------

  /** Asks for the next page, if one is wanted and none is on its way. */
  private fetch(): void {
    const f = this.state.file;
    if (!f?.id || this.held() || this.asked !== null || this.peerHolds !== f.id || this.attempts >= MAX_ATTEMPTS) return;
    if (this.partial?.id === f.id && this.partial.got >= f.size) return; // complete, being checked
    if (this.partial?.id !== f.id) this.partial = { id: f.id, bytes: new Uint8Array(f.size), got: 0 };
    if (this.wire({ k: 'get', id: f.id, from: this.partial.got })) this.asked = this.clock.now();
  }

  private onGet(id: string, from: number): void {
    const c = this.kept.find((k) => k.id === id) ?? (this.foundContent?.id === id ? this.foundContent : null);
    if (!c || from >= c.bytes.length) {
      this.wire({ k: 'none', id });
      return;
    }
    if (this.wire({ k: 'page', id, from, data: toBase64(c.bytes.subarray(from, from + PAGE_BYTES)) })) this.counts.pagesSent++;
  }

  private onNone(id: string): void {
    if (this.peerHolds === id) this.peerHolds = null;
    this.asked = null;
  }

  private async onPage(id: string, from: number, data: string): Promise<void> {
    const p = this.partial;
    // A page asked for twice, or of a file since replaced.
    if (!p || p.id !== id || from !== p.got || this.asked === null) return;
    this.asked = null;
    this.counts.pagesReceived++;
    const bytes = fromBase64(data);
    if (!bytes || bytes.length !== Math.min(PAGE_BYTES, p.bytes.length - from)) return this.broken();
    p.bytes.set(bytes, from);
    p.got += bytes.length;
    if (p.got < p.bytes.length) {
      this.changed();
      this.fetch();
      return;
    }
    const hash = await sha256Hex(p.bytes);
    if (this.partial !== p) return;
    const parsed = hash === id ? readSrt(p.bytes) : null;
    if (!parsed?.ok) return this.broken();
    const reg = this.state.file!;
    this.content = this.keep({ id, bytes: p.bytes, cues: new CueIndex(parsed.cues), name: reg.name, language: reg.language, offsetMs: this.offsetMs });
    this.partial = this.until = null;
    this.sendState(false); // the bytes can now be had here too
    this.changed();
  }

  /** What came does not check out: from the start again, a few times. */
  private broken(): void {
    this.counts.rejected++;
    this.partial = null;
    this.asked = null;
    if (++this.attempts >= MAX_ATTEMPTS) this.problem = ARRIVED_BROKEN;
    this.changed();
    this.fetch();
  }

  private changed(): void {
    this.events.emit('change', undefined);
  }
}
