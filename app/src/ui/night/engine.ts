// The movie night: one object per joined room, outside React. It owns voice, chat, subtitles, the
// host's player or the viewer's, the streamer and watching together, and derives all of them from the
// shared state (share.ts) and what this laptop holds. Screens read the snapshot and call the actions.
//
// Two different "who": the seat (who made the room) never changes; the role tonight (host or viewer)
// follows who chose the movie, and is what the player, the streamer, sync and subtitles get.
import { Reactions } from '../../chat/reactions.ts';
import type { ChatSession } from '../../chat/session.ts';
import { BlobByteSource, type ByteSource } from '../../media/byteSource.ts';
import { every, randomId, realClock, type Clock } from '../../net/channel.ts';
import type { Role } from '../../net/protocol.ts';
import { findSubtitle, isSrtName, isSubsName, moviesIn, movieKey, type Picked } from '../../subs/files.ts';
import { SubsSession, type SubsView } from '../../subs/session.ts';
import { srtBytes } from '../../views/pickFiles.ts';
import { initialState, isRunning } from '../../sync/state.ts';
import type { MicState } from '../../voice/messages.ts';
import type { VoiceSession } from '../../voice/session.ts';
import { ownSubtitle } from '../../media/inside.ts';
import { sha256Hex } from '../../net/protocol.ts';
import { MediaPort, type MediaLike, type MediaTarget } from '../../watch/mediaPort.ts';
import type { LogEntry } from '../../net/log.ts';
import type { ScreenSession, ScreenView } from '../../screen/session.ts';
import type { DiskShort, ViewerDisk } from '../evening/disk.ts';
import { Repeats, type ErrorSource } from '../evening/errors.ts';
import { easyBps } from '../../watch/easy.ts';
import { WatchTogether } from '../../watch/together.ts';
import type { ConnectionNow } from '../watch/model.ts';
import { otherSeat, type MovieFacts, type NightState, type Seat, type ShowReg, type SideReg, type Stage, type Summary } from './messages.ts';
import { MIN_SPOT_SEC, worthKeeping, type Spot } from '../spots.ts';
import { cleanTitle, type Inside, type Failure, type FileFacts, type FailureReason } from './movie.ts';
import { NightShare, type Kept, type NightRoom } from './share.ts';

export const COUNTDOWN_MS = 3000;
/** The connection is slow below this times what the movie needs on average. */
export const SPEED_MARGIN = 1.15;
const TICK_MS = 250;
const POS_EVERY_MS = 2000;
const VIEWER_RETRY_MS = 3000;
/** How often the place in the movie is saved on this laptop. */
const SPOT_EVERY_MS = 5000;
/** After a reload, a place saved longer ago than this is another evening's. */
const SPOT_FRESH_MS = 10 * 60_000;
/** A viewer's player that fails this often within FAILS_MS is not going to work on this page; a host's, one less. */
export const VIEWER_FAILS = 5;
export const HOST_FAILS = 3;
export const FAILS_MS = 180_000;
const INSIDE_BROKEN = 'Those subtitles couldn’t be read from the movie file. Try others, or add an .srt.';
/** The other side's position older than this: they are not watching. */
const PEER_SEEN_MS = 6000;

/** A movie file as picked, dropped or served by the test hook. */
export interface MovieFile {
  name: string;
  src: ByteSource;
  via: 'file input' | 'http range (test hook)';
}

/** A player with its picture: what sync drives. */
export interface PlayerHandle extends MediaTarget {
  /** An HTMLVideoElement in the browser. */
  readonly video: MediaLike;
  dispose(): void | Promise<void>;
  /** Numbers about the player, for "Copy details" (only what is on its list is used). */
  report?(): unknown;
}

export interface HostMovie extends PlayerHandle {
  facts: Omit<MovieFacts, 'key' | 'title' | 'sound'>;
  /** Its other sound tracks and its own subtitles. */
  inside?: Inside;
  /** Bytes per second the movie needs from `posSec` on. */
  needsBps(posSec: number): number;
}

export interface ViewerMovie extends PlayerHandle {
  /** Done when everything stored of the movie is deleted: only then does the end screen look whether it is. */
  dispose(): Promise<void>;
  /** Seconds of movie ready ahead of the playhead. */
  leadSec(): number | null;
  /** The stretches of movie (seconds) already on this laptop. */
  held?(): [number, number][];
  /** What the viewer's cache holds and may hold (Settings, "Storage"). */
  storage?(): { bytes: number; capBytes: number };
  /** The disk filling up (D17). */
  disk?: ViewerDisk;
}

export type Opened = { ok: true; movie: HostMovie } | ({ ok: false; reason: FailureReason } & FileFacts);

/** Everything the engine takes from the browser; tests pass fakes. */
export interface NightDeps {
  clock?: Clock;
  /** Wall time, ms since 1970. */
  now?: () => number;
  /** onError: the player stopped for good (the file moved, the drive unplugged). */
  openMovie(file: MovieFile, onError: () => void, sound?: number): Promise<Opened>;
  /** Serves the viewer from this movie; returns the stop. */
  stream(movie: HostMovie): () => void;
  /** startSec: where it will start, so that this is what loads first. */
  openViewer(facts: MovieFacts, onError: (message: string) => void, onAppend: (index: number, phase: 'start' | 'end') => void, startSec: number): Promise<ViewerMovie>;
  canPlay(facts: MovieFacts): Promise<boolean>;
  measure(signal: AbortSignal): Promise<number | null>;
  voice(movieNeedsBps: () => number | null, leadSec: () => number | null): VoiceSession | null;
  chat(position: () => number | null, movie?: () => string | null): ChatSession | null;
  /** Sharing a screen; null (or left out) in a browser that can't. wins: this side does when both start at once. */
  screen?(wins: boolean, changed: () => void): ScreenSession | null;
  /** Whether the microphone can start without Chrome asking. */
  micGranted(): Promise<boolean>;
  /** Watching began (checks hook in here); returns the undo. */
  watching?(together: WatchTogether): () => void;
  /** At the end: whether nothing of the movie is left in this browser's storage. */
  cleared?(): Promise<boolean>;
  /** The room's numbers and its log, for "Copy details". */
  network?(): { room: unknown; log: readonly LogEntry[] };
  /** Bytes per second of the movie coming in and going out now. */
  speeds?(): { in: number; out: number };
  /** The most the movie may take of the line, bytes per second (null: no limit). */
  limit?(bps: number | null): void;
  /** Where this room's movies were left, on this laptop (spots.ts), the last watched first. */
  spots?: { all(): Spot[]; save(spot: Spot): void; drop(movie: string): void };
  /** This tab's copy of the evening, for when both reload at once. */
  kept?: Kept;
  /** A player failed (`stopped`: again and again, the page can't go on). */
  failed?(error: unknown, source: ErrorSource, stopped: boolean): void;
  dispose?(): void;
}

export type Waiting = 'movieAndThem' | 'movie' | 'them' | 'ready' | 'checking' | 'cant';

export interface NightSnapshot {
  seat: Seat;
  /** Hosting tonight, or watching the other's movie. */
  role: Role;
  linked: boolean;
  /** The other side's state has arrived: both show the same. */
  synced: boolean;
  stage: 'lobby' | 'countdown' | 'watching' | 'ended';
  /** 3, 2, 1. */
  countdown: number | null;
  startedBy: 'you' | 'them' | null;
  movie: MovieFacts | null;
  /** In the lobby: where the two left this movie; null when it starts from the beginning. */
  resume: number | null;
  /** In the lobby without a movie: the one last left unfinished. mine: its file was on this laptop. */
  last: { title: string; sec: number; mine: boolean } | null;
  /** This laptop is checking a file. */
  checking: boolean;
  failure: Failure | null;
  /** Several movies were picked or dropped: the names, for chooseMovie(). */
  choices: string[] | null;
  notice: 'noMovie' | 'wrongFile' | null;
  /** The viewer's readiness; the host is ready with a movie chosen. */
  ready: { you: boolean; them: boolean };
  /** False: that laptop can't play this movie. Null: unknown. */
  canPlay: { you: boolean | null; them: boolean | null };
  start: { allowed: boolean; waiting: Waiting | null };
  /** bytes per second; `need` is the movie's average. */
  speed: { testing: boolean; measured: number | null; need: number | null; slow: boolean; warn: boolean };
  /** Host, after a reload or a moved file: choose it again to carry on. */
  needFile: { title: string; resumeSec: number } | null;
  /** Viewer: the host has to choose the file again. */
  waitingForFile: { resumeSec: number } | null;
  /** Viewer: the player could not start (it is tried again). */
  playerError: string | null;
  /** Chrome refused to start the movie without a press in this page. */
  needPress: boolean;
  mic: MicState | null;
  muted: boolean;
  /** Deafened: neither voice, the movie as usual. */
  deaf: boolean;
  theirDeaf: boolean;
  /** A screen shared live instead of a movie; null where this browser can't. */
  screen: ScreenView | null;
  subs: SubsView;
  /** On the laptop with the file: its sound tracks when there are several, and its own subtitles. */
  inside: InsideView | null;
  /** At the end: what may be said about the evening; null when unknown. */
  summary: Summary | null;
  /** At the end: the parts of the movie on the viewer's laptop are gone, checked there. */
  deleted: boolean;
  /** At the end, the host: the movie can be played again right away. */
  canWatchAgain: boolean;
  /** This laptop's disk is full (the viewer). */
  full: DiskShort | null;
  /** "Try again" is looking. */
  retrying: boolean;
  /** The host: the viewer's disk is full. */
  theirFull: boolean;
  /** Goes up when a player or a sync session is replaced: read parts() again. */
  parts: number;
}

export interface InsideView {
  /** Empty when there is nothing to choose. */
  sounds: { id: number; label: string; inUse: boolean }[];
  /** The sound being changed to. */
  changing: number | null;
  /** The last change did not work. */
  soundFailed: boolean;
  /** Not yet among the subtitle files. */
  subs: { id: number; label: string }[];
  /** The one being read, 0 to 100. */
  reading: { id: number; percent: number } | null;
  /** Its subtitles are drawn, not written: nothing this player can show. */
  pictures: boolean;
}

interface Local {
  file: MovieFile;
  key: string;
  name: string;
  open: string;
  movie: HostMovie;
  srt: { name: string; bytes: Uint8Array<ArrayBuffer> } | null;
  stopStream: () => void;
}

interface Watch {
  key: string;
  role: Role;
  handle: PlayerHandle | null;
  port: MediaPort | null;
  together: WatchTogether | null;
  unhook: (() => void) | null;
  /** Host: press play for both once both are there. */
  autoPlay: boolean;
  /** Viewer: the disk is full; the movie waits. */
  full: DiskShort | null;
  offDisk: (() => void) | null;
}

const BLANK_SIDE = { ready: false, can: null, pos: null, playing: null, testing: false, speed: null };
export const newId = (): string => randomId(8);

export class Night {
  readonly seat: Seat;
  readonly subs: SubsSession;
  readonly voice: VoiceSession | null;
  readonly chat: ChatSession | null;
  readonly reactions: Reactions;
  readonly screen: ScreenSession | null;
  private readonly room: NightRoom;
  private readonly deps: NightDeps;
  private readonly clock: Clock;
  private readonly share: NightShare;
  private readonly listeners = new Set<() => void>();
  private readonly offs: (() => void)[] = [];
  private snapshot!: NightSnapshot;
  private disposed = false;
  private reconciling = false;
  private again = false;

  private local: Local | null = null;
  /** The file being checked (host). Raised to drop its result. */
  private opening = 0;
  private checking = false;
  private failure: Failure | null = null;
  private choices: { movie: Picked; files: Picked[] }[] | null = null;
  private notice: NightSnapshot['notice'] = null;
  /** The last show hosted by the other person. */
  private theirShow = '';
  /** Hosted from here and being watched when this page was reloaded. */
  private before: ShowReg | null = null;
  private stage: NightSnapshot['stage'] = 'lobby';
  private countdownEnd = 0;
  private watch: Watch | null = null;
  private partsVersion = 0;
  private subsRole: Role | null = null;
  private detachSubs: (() => void) | null = null;
  private canAsked = '';
  private test: { open: string; abort: AbortController } | null = null;
  private dismissedSlow = '';
  private playerError: string | null = null;
  private retryAt = 0;
  private needPress = false;
  private posAt = 0;
  private spots: readonly Spot[];
  private spotAt = 0;
  private micChecked = false;
  /** How long both have been watching this movie, other evenings included. */
  private togetherMs = 0;
  private tickedAt = 0;
  /** The chat messages there were at Start; null when this page didn't see the start, or chat was deleted. */
  private chatAtStart: Set<string> | null = null;
  private retrying = false;
  /** Where to go on from once the sound is another one. */
  private carry: { sec: number; playing: boolean } | null = null;
  private changing: number | null = null;
  private soundFailed = false;
  private reading: { id: number; percent: number; stop: AbortController } | null = null;
  /** The movie's own subtitles that were read: which file they became. */
  private readonly readSubs = new Map<string, string>();
  /** Viewer's players being opened or closed. */
  private readonly leaving = new Set<Promise<unknown>>();
  /** The show whose leftovers were looked for, and whether there are none. */
  private cleanedFor = '';
  private clean = false;
  private readonly viewerFails = new Repeats(VIEWER_FAILS, FAILS_MS);
  private readonly hostFails = new Repeats(HOST_FAILS, FAILS_MS);
  /** The limit while easing off, or null. */
  private easy: number | null = null;

  constructor(room: NightRoom, seat: Seat, deps: NightDeps) {
    this.room = room;
    this.seat = seat;
    this.deps = deps;
    this.clock = deps.clock ?? realClock;
    this.spots = deps.spots?.all() ?? [];
    this.subs = new SubsSession({ clock: this.clock, now: deps.now });
    this.share = new NightShare(room, () => this.reconcile(), { clock: this.clock, now: deps.now, onFirst: (found) => this.onFirstState(found), kept: deps.kept });
    this.voice = deps.voice(() => this.movieNeedsBps(), () => (this.watch?.role === 'viewer' ? ((this.watch.handle as ViewerMovie | null)?.leadSec() ?? null) : null));
    this.chat = deps.chat(() => this.watch?.port?.position() ?? null, () => this.share.state.show?.movie?.title ?? null);
    this.reactions = new Reactions(room, this.clock);
    this.screen = deps.screen?.(seat === 'maker', () => this.reconcile()) ?? null;
    this.offs.push(
      this.subs.events.on('change', () => this.publish()),
      room.events.on('taken-over', () => this.dispose()),
      every(this.clock, TICK_MS, () => this.tick()),
    );
    if (this.chat) this.offs.push(this.chat.events.on('cleared', () => (this.chatAtStart = null)));
    if (this.voice) this.offs.push(this.voice.events.on('change', () => this.publish()));
    this.reconcile();
  }

  // ---- reading ---------------------------------------------------------------------------------

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  readonly getSnapshot = (): NightSnapshot => this.snapshot;

  /** The live objects behind the watching screen. Read again when snapshot.parts changes. */
  parts(): { together: WatchTogether | null; video: MediaLike | null; viewer: ViewerMovie | null; position: () => number | null } {
    const w = this.watch;
    return {
      together: w?.together ?? null,
      video: w?.handle?.video ?? null,
      viewer: w?.role === 'viewer' ? (w.handle as ViewerMovie | null) : null,
      position: () => w?.port?.position() ?? null,
    };
  }

  /** How the movie gets to the laptop without the file (the globe in the controls). */
  connection(): ConnectionNow {
    const w = this.watch;
    const movie = this.snapshot.movie;
    const theirs = this.snapshot.role === 'host';
    const at = w?.port?.position() ?? 0;
    const aheadSec = theirs ? (w?.together?.peerAheadSec ?? null) : ((w?.handle as ViewerMovie | null)?.leadSec() ?? null);
    const speeds = this.deps.speeds?.() ?? { in: 0, out: 0 };
    return {
      theirs,
      aheadSec,
      toEnd: movie !== null && aheadSec !== null && at + aheadSec >= movie.durationSec - 1,
      bps: theirs ? speeds.out : speeds.in,
      needBps: this.snapshot.speed.need,
    };
  }

  // ---- actions ---------------------------------------------------------------------------------

  /** What was picked or dropped: a movie (and what is beside it), or subtitles alone. */
  async chooseFiles(files: Picked[], language = 'en'): Promise<void> {
    if (this.disposed) return;
    const srts = files.filter((f) => isSrtName(f.name));
    // One file on its own is looked into, whatever its name says.
    const movies = files.length === 1 && !isSubsName(files[0]!.name) ? files : moviesIn(files);
    this.choices = null;
    this.notice = null;
    if (!movies.length) {
      if (srts.length || files.some((f) => isSubsName(f.name))) await this.addSubtitles(files, language);
      else if (files.length) this.notice = 'noMovie';
      return this.publish();
    }
    // While watching, only the host who lost the file chooses one.
    if (!this.canChoose()) return;
    this.failure = null;
    if (this.snapshot.needFile) {
      const key = this.share.state.show!.movie!.key;
      const lost = movies.find((m) => movieKey(m.name, m.file.size) === key);
      if (lost) return this.choosePicked(lost, files, language);
      this.notice = 'wrongFile';
      return this.publish();
    }
    if (movies.length > 1) {
      this.choices = movies.map((movie) => ({ movie, files }));
      return this.publish();
    }
    await this.choosePicked(movies[0]!, files, language);
  }

  async chooseMovie(index: number, language = 'en'): Promise<void> {
    const choice = this.choices?.[index];
    this.choices = null;
    if (choice) await this.choosePicked(choice.movie, choice.files, language);
    else this.publish();
  }

  private async choosePicked(movie: Picked, files: Picked[], language: string): Promise<void> {
    const srt = findSubtitle(movie, files, language);
    const bytes = srt ? await srt.file.arrayBuffer().then((b) => new Uint8Array(b), () => null) : null;
    await this.open({ name: movie.name, src: new BlobByteSource(movie.file), via: 'file input' }, srt && bytes ? { name: srt.name, bytes } : null, language);
  }

  /** Checks a file and, if it plays, makes it tonight's movie. Whoever opens one hosts tonight. */
  async open(file: MovieFile, srt: Local['srt'] = null, language = 'en'): Promise<void> {
    if (this.disposed || !this.canChoose()) return;
    const again = this.snapshot.needFile !== null;
    const key = movieKey(file.name, file.src.size);
    this.failure = null;
    this.notice = null;
    if (again && this.share.state.show!.movie!.key !== key) {
      this.notice = 'wrongFile';
      return this.publish();
    }
    const run = ++this.opening;
    // As it was before a reload, or the last evening.
    const sound = again ? this.share.state.show!.movie!.sound?.id : this.spotOf(key)?.sound;
    this.checking = true;
    this.dropLocal();
    // The other side sees "choosing" while the file is checked, and nobody is ready for it yet.
    if (!again) this.share.put('show', { id: newId(), host: this.seat, movie: null, open: '' });
    this.publish();
    const stale = () => this.disposed || run !== this.opening;
    let player: HostMovie | null = null;
    let result: Opened;
    try {
      result = await this.deps.openMovie(file, () => this.hostPlayerFailed(player), sound);
    } catch {
      result = { ok: false, reason: 'unreadable', durationSec: null, width: null, height: null, channels: null };
    }
    if (stale()) {
      if (result.ok) void result.movie.dispose();
      return;
    }
    this.checking = false;
    if (!result.ok) {
      const { ok: _ok, ...facts } = result;
      this.failure = { ...facts, fileName: file.name };
      return this.reconcile();
    }
    player = result.movie;
    const show = this.share.state.show;
    // The other person took over the hosting while this was being checked.
    if (!show || show.host !== this.seat) {
      void player.dispose();
      return this.reconcile();
    }
    const open = newId();
    this.local = { file, key, name: file.name, open, movie: player, srt, stopStream: this.deps.stream(player) };
    if (!this.carryOn()) this.share.put('show', { id: show.id, host: this.seat, movie: { key, title: cleanTitle(file.name), ...player.facts, ...soundOf(player) }, open, resume: this.spotOf(key)?.sec });
    this.subs.setMovie(key);
    if (srt) return void (await this.subs.found(srt.name, srt.bytes, key));
    const own = ownSubtitle(player.inside?.subs ?? [], language);
    if (own) await this.readInside(own.id, (name, bytes) => this.subs.found(name, bytes, key));
  }

  /** The host: another of the file's sound tracks, for both. The movie is made anew with it and goes on where it was. */
  async chooseSound(id: number): Promise<void> {
    const old = this.local;
    if (this.disposed || !old || this.changing !== null || this.checking || old.movie.inside?.sound === id || !old.movie.inside?.sounds.some((s) => s.id === id)) return;
    this.changing = id;
    this.soundFailed = false;
    this.publish();
    let player: HostMovie | null = null;
    const result = await this.deps.openMovie(old.file, () => this.hostPlayerFailed(player), id).catch(() => null);
    this.changing = null;
    if (this.disposed || this.local !== old) {
      if (result?.ok) void result.movie.dispose();
      return this.publish();
    }
    if (!result?.ok) {
      this.soundFailed = true;
      return this.publish();
    }
    player = result.movie;
    const show = this.share.state.show!;
    if (this.watch?.role === 'host') {
      const sec = this.place();
      const session = this.watch.together?.session;
      this.carry = sec === null || !session ? null : { sec, playing: session.state.playing || this.watch.autoPlay };
      this.stopWatch();
    }
    old.stopStream();
    void old.movie.dispose();
    this.local = { ...old, open: newId(), movie: player, stopStream: this.deps.stream(player) };
    this.share.put('show', { ...show, movie: { ...show.movie!, ...player.facts, ...soundOf(player) }, open: this.local.open });
    this.reconcile();
  }

  /** The host: subtitles from inside the file, for both. False: they could not be read. */
  async useInside(id: number): Promise<boolean> {
    const had = this.local && this.readSubs.get(`${this.local.key} ${id}`);
    if (had && this.subs.view().files.some((f) => f.id === had)) {
      this.subs.choose(had);
      return true;
    }
    return this.readInside(id, (name, bytes) => this.subs.add(name, bytes));
  }

  private async readInside(id: number, use: (name: string, bytes: Uint8Array<ArrayBuffer>) => Promise<boolean>): Promise<boolean> {
    const key = this.local?.key;
    const inside = this.local?.movie.inside;
    const track = inside?.subs.find((s) => s.id === id);
    if (this.disposed || !inside || !track || this.reading?.id === id) return false;
    this.reading?.stop.abort();
    const reading = (this.reading = { id, percent: 0, stop: new AbortController() });
    this.publish();
    const bytes = await inside.read(id, (done) => {
      const percent = Math.floor(done * 100);
      if (this.reading !== reading || percent === reading.percent) return;
      reading.percent = percent;
      this.publish();
    }, reading.stop.signal).catch(() => null);
    if (this.reading !== reading) return false; // another one was asked for, or the movie is gone
    this.reading = null;
    if (!bytes?.length) {
      this.subs.refuse(INSIDE_BROKEN);
      this.publish();
      return false;
    }
    this.readSubs.set(`${key} ${id}`, await sha256Hex(bytes));
    const ok = await use(track.name, bytes);
    this.publish();
    return ok;
  }

  /** Subtitles chosen by hand, at any time, for both. With several, all are kept and the best match is used. False: none could be. */
  async addSubtitles(files: { name: string; file: Blob }[], language = 'en'): Promise<boolean> {
    const srts = files.filter((f) => isSrtName(f.name));
    if (this.disposed || !files.length) return false;
    if (!srts.length) {
      this.subs.refuse();
      return false;
    }
    const read = await Promise.all(srts.map(async (f) => ({ name: f.name, bytes: await srtBytes(f.file) })));
    return this.disposed ? false : read.length === 1 ? this.subs.add(read[0]!.name, read[0]!.bytes) : this.subs.addAll(read, language);
  }

  setReady(ready: boolean): void {
    const s = this.snapshot;
    if (this.disposed || s.role !== 'viewer' || !s.synced || !s.movie || this.stage !== 'lobby' || (ready && (s.canPlay.you === false || this.screen?.active))) return;
    this.putSide({ ready });
  }

  /** Either person, once both are ready: from where they left the movie, if they did. Pressing at the same time starts once. */
  start(fromBeginning = false): void {
    if (this.disposed || !this.snapshot.start.allowed || this.screen?.active) return;
    this.share.put('stage', { stage: 'starting', of: this.share.state.show!.id, starter: this.seat, from: fromBeginning ? undefined : (this.snapshot.resume ?? undefined) });
  }

  /** Both go back to the lobby with the same movie; readiness is asked again. The place they were at stays. */
  backToLobby(): void {
    const show = this.share.state.show;
    if (this.disposed || !show) return;
    const at = this.place();
    const resume = this.sharedStage() === 'ended' ? undefined
      // Not started yet, or only just: the place from before, if there was one, is still the better offer.
      : at === null || at < MIN_SPOT_SEC ? show.resume
      : worthKeeping(at, show.movie?.durationSec ?? 0) ? at : undefined;
    this.share.put('show', { id: newId(), host: show.host, movie: show.movie, open: show.open, resume });
  }

  /** The end screen's way back: only from there, so that a late press never takes back a new choice. */
  leaveEnd(): void {
    if (this.stage === 'ended') this.backToLobby();
  }

  /** The host, at the end: the same movie from the beginning, for both. */
  watchAgain(): void {
    const show = this.share.state.show;
    if (this.disposed || !this.snapshot.canWatchAgain || !show || !this.local) return;
    const id = newId();
    this.share.put('show', { id, host: this.seat, movie: show.movie, open: this.local.open });
    this.share.put('stage', { stage: 'starting', of: id, starter: this.seat });
  }

  /** D17, "Try again": the movie goes on once there is room. */
  retryStorage(): void {
    const w = this.watch;
    const disk = w?.role === 'viewer' ? (w.handle as ViewerMovie | null)?.disk : undefined;
    if (this.disposed || !w || !disk || !w.full || this.retrying) return;
    this.retrying = true;
    this.publish();
    const done = (short: DiskShort | null) => {
      this.retrying = false;
      if (this.disposed || this.watch !== w) return this.publish();
      w.full = short;
      w.port?.recheck();
      this.reconcile();
    };
    void disk.retry().then(done, () => done(w.full));
  }

  /** What "Copy details" is made from. Holds private things: only details.ts's list leaves it. */
  diagnostics() {
    const w = this.watch;
    const chat = this.chat;
    return {
      night: this.snapshot,
      network: this.deps.network?.() ?? null,
      sync: w?.together?.stats() ?? null,
      player: (w?.handle ?? this.local?.movie)?.report?.() ?? null,
      voice: this.voice?.stats() ?? null,
      screen: this.screen?.stats() ?? null,
      chat: chat ? { ...chat.stats(), linked: chat.linked, storageFailed: chat.storageFailed } : null,
    };
  }

  /** C6: the host has read the warning. */
  streamAnyway(): void {
    this.dismissedSlow = this.share.state.show?.id ?? '';
    this.publish();
  }

  askMic(): void {
    void this.voice?.start();
  }

  /**
   * A press in the page, after Chrome refused to start the movie. It starts this side's picture only if the
   * movie is running for both: paused or held, the press has done its part (Chrome now lets sync start it).
   * True if it started the picture.
   */
  pressed(): boolean {
    const video = this.watch?.handle?.video;
    const session = this.watch?.together?.session;
    if (!this.needPress || !video) return false;
    this.needPress = false;
    const running = Boolean(session && isRunning(session.state, session.sharedNow()));
    if (running) {
      void Promise.resolve(video.play()).catch(() => {
        this.needPress = true;
        this.publish();
      });
    }
    this.publish();
    return running;
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.opening++;
    this.test?.abort.abort();
    this.test = null;
    this.stopWatch();
    this.dropLocal();
    this.share.dispose();
    for (const off of this.offs.splice(0)) off();
    this.detachSubs?.();
    this.voice?.dispose();
    this.screen?.dispose();
    this.chat?.dispose();
    this.reactions.dispose();
    this.deps.dispose?.();
    this.listeners.clear();
  }

  // ---- the rest of the state -------------------------------------------------------------------

  private canChoose(): boolean {
    if (this.screen?.active) return false;
    return this.stage === 'lobby' || this.stage === 'ended' || this.snapshot.needFile !== null;
  }

  private role(): Role {
    return (this.share.state.show?.host ?? 'maker') === this.seat ? 'host' : 'viewer';
  }

  /** The stage both share: one about another show counts as the lobby. */
  private sharedStage(): Stage {
    const { show, stage } = this.share.state;
    return show?.movie && stage && stage.of === show.id ? stage.stage : 'lobby';
  }

  /** A side's register, if it is about tonight's show. */
  private side(seat: Seat): SideReg | null {
    const s = this.share.state[seat];
    return s && s.of === this.share.state.show?.id ? s : null;
  }

  private putSide(change: Partial<Omit<SideReg, 'rev' | 'by' | 'of'>>): void {
    const show = this.share.state.show;
    if (!show) return;
    const { rev: _rev, by: _by, ...now } = this.side(this.seat) ?? { rev: 0, by: '', of: show.id, ...BLANK_SIDE };
    this.share.put(this.seat, { ...now, ...change });
  }

  private dropLocal(): void {
    const l = this.local;
    this.local = null;
    this.carry = null;
    this.soundFailed = false;
    this.reading?.stop.abort();
    this.reading = null;
    if (!l) return;
    if (this.watch?.role === 'host') this.stopWatch();
    l.stopStream();
    void l.movie.dispose();
  }

  /** The evening as this page found it, on the other side or in this tab: from before a reload, if there was one. */
  private onFirstState(found: NightState): void {
    const { show, stage } = found;
    if (show?.movie && show.host === this.seat && stage?.of === show.id && (stage.stage === 'watching' || stage.stage === 'starting')) this.before = show;
    this.carryOn();
  }

  /** The movie being watched before the reload was chosen again before the link was back: go on with it. */
  private carryOn(): boolean {
    const show = this.before;
    if (!show || !this.local) return false;
    this.before = null;
    // Not if the other person has moved on meanwhile, back to the lobby for example.
    const now = this.share.state.show;
    if (show.movie!.key !== this.local.key || !now || (now.id !== show.id && now.by !== this.share.self)) return false;
    this.share.put('show', { ...show, open: this.local.open });
    return true;
  }

  private hostPlayerFailed(player: HostMovie | null): void {
    if (this.disposed || !player || this.local?.movie !== player) return;
    this.deps.failed?.(new Error('host player'), 'player', this.hostFails.add(this.clock.now()));
    if (this.disposed) return;
    if (this.stage === 'lobby') {
      this.failure = { reason: 'unreadable', fileName: this.local.name, durationSec: null, width: null, height: null, channels: null };
      this.dropLocal();
      this.share.put('show', { id: newId(), host: this.seat, movie: null, open: '' });
      return;
    }
    this.dropLocal();
    this.reconcile();
  }

  /** Makes everything here match the shared state. Safe to call at any time. */
  private reconcile(): void {
    if (this.disposed || !this.share) return;
    if (this.reconciling) {
      this.again = true;
      return;
    }
    this.reconciling = true;
    // An error on the way must not leave the engine stuck for good.
    try {
      do {
        this.again = false;
        this.step();
      } while (this.again && !this.disposed);
    } finally {
      this.reconciling = false;
    }
    this.publish();
  }

  private step(): void {
    const show = this.share.state.show;
    const role = this.role();
    this.useSubs(role);
    const shared = this.sharedStage();

    // The file this laptop holds counts only while it is what the show says.
    if (this.local && (role !== 'host' || show?.movie?.key !== this.local.key)) this.dropLocal();
    if (role !== 'host' && this.checking) {
      this.opening++;
      this.checking = false;
    }
    // They chose something since: what was said here about a file of this laptop's is over.
    if (role !== 'host' && show && show.id !== this.theirShow) {
      this.theirShow = show.id;
      this.failure = null;
      this.choices = null;
      this.notice = null;
    }
    // A show from before a reload, counted higher (a clock that was ahead), won over this file's: the
    // same movie, but this is the file that is open.
    if (this.local && show?.movie && show.open !== this.local.open) {
      this.share.put('show', { ...show, open: this.local.open });
    }
    if (!this.local && !this.checking) this.before = null;
    // Hosting without the file (after a reload): say so.
    if (role === 'host' && !this.local && !this.checking && show?.movie && this.share.synced) {
      // At the end the screen stays through a reload: nothing needs the file until the lobby.
      if (shared === 'lobby') this.share.put('show', { id: newId(), host: this.seat, movie: null, open: '' });
      else if (show.open) this.share.put('show', { ...show, open: '' });
    }

    if (show) {
      const mine = this.share.state[this.seat];
      // Left over from before a reload: in the lobby this page needs its own press to be ready.
      if (mine && mine.by !== this.share.self && mine.of === show.id && shared === 'lobby' && this.share.synced && (mine.ready || mine.testing)) {
        this.putSide({ ready: false, testing: false });
      }
      // Each page asks its own Chrome: an answer left from before a reload is not taken on trust.
      if (role === 'viewer' && show.movie && this.share.synced) this.checkCanPlay(show.id, show.movie);
    }

    if (this.voice && !this.micChecked && this.room.linked) this.autoMic();
    this.follow(shared);
    // The other person started the movie at the same moment: the movie it is.
    if (this.stage !== 'lobby') this.screen?.end();
    this.syncWatch(role);
    this.syncTest(role, shared);
    this.tellViewerState(role);
  }

  /** The viewer's full disk and clean-up, said to the host (and a word left from before a reload, unsaid). */
  private tellViewerState(role: Role): void {
    const show = this.share.state.show;
    if (role !== 'viewer' || !show || !this.share.synced) return;
    const mine = this.side(this.seat);
    const full = this.watch?.full ?? null;
    const cleared = this.stage === 'ended' && this.clean && this.cleanedFor === show.id;
    const said = mine?.full ?? null;
    if (said?.need === full?.need && said?.free === full?.free && Boolean(mine?.cleared) === cleared) return;
    this.putSide({ full, cleared });
  }

  /** At the end: once the viewer's player is gone, look whether anything of the movie is left. */
  private cleanUp(showId: string): void {
    if (this.cleanedFor === showId) return;
    this.cleanedFor = showId;
    this.clean = false;
    void Promise.allSettled([...this.leaving])
      .then(() => this.deps.cleared?.() ?? false)
      .then(
        (clean) => {
          if (this.disposed || this.cleanedFor !== showId) return;
          this.clean = clean;
          this.reconcile();
        },
        () => {},
      );
  }

  private track(p: Promise<unknown>): void {
    this.leaving.add(p);
    void p.catch(() => {}).finally(() => this.leaving.delete(p));
  }

  /** Without asking: only where the microphone was allowed before. */
  private autoMic(): void {
    this.micChecked = true;
    void this.deps.micGranted().then((granted) => {
      if (granted && !this.disposed && this.voice!.stats().mic === 'idle') void this.voice!.start();
    }, () => {});
  }

  private useSubs(role: Role): void {
    if (this.subsRole === role) return;
    this.subsRole = role;
    this.detachSubs?.();
    const room = this.room;
    this.detachSubs = this.subs.attach({
      events: room.events,
      get linked() {
        return room.linked;
      },
      role,
      send: (m) => room.send(m),
    });
  }

  private checkCanPlay(showId: string, facts: MovieFacts): void {
    if (this.canAsked === showId) return;
    this.canAsked = showId;
    void this.deps.canPlay(facts).catch(() => false).then((can) => {
      if (this.disposed || this.share.state.show?.id !== showId || this.role() !== 'viewer') {
        if (this.canAsked === showId) this.canAsked = '';
        return;
      }
      this.putSide({ can });
    });
  }

  /** This page's stage follows the shared one. The countdown is this page's own, but ends with the host's. */
  private follow(shared: Stage): void {
    const idle = this.stage === 'lobby' || this.stage === 'ended';
    if (shared === 'lobby') {
      if (this.stage === 'lobby') return;
      this.stopWatch();
      this.stage = 'lobby';
    } else if (shared === 'starting') {
      if (!idle) return;
      this.stopWatch();
      this.stage = 'countdown';
      this.countdownEnd = this.clock.now() + COUNTDOWN_MS;
      this.togetherMs = this.startSec() > 0 ? (this.spotOf()?.togetherSec ?? 0) * 1000 : 0;
      this.chatAtStart = this.chat ? new Set(this.chat.messages().map((m) => m.id)) : null;
    } else if (shared === 'watching') {
      // A reload or a late join comes straight to the movie.
      if (idle) {
        this.stopWatch();
        this.stage = 'watching';
        const spot = this.spotOf();
        this.togetherMs = spot && this.wallNow() - spot.at < SPOT_FRESH_MS ? spot.togetherSec * 1000 : 0;
      }
      // Start came late here: the movie is about to move, and would do so behind the countdown.
      if (this.stage === 'countdown') this.stage = 'watching';
    } else {
      this.stage = 'ended';
      this.dropSpot();
    }
  }

  // ---- the place in the movie, for another evening ---------------------------------------------

  private wallNow(): number {
    return (this.deps.now ?? Date.now)();
  }

  /** Where this laptop has the movie saved: tonight's, unless told which. */
  private spotOf(key = this.share.state.show?.movie?.key): Spot | null {
    return this.spots.find((s) => s.movie === key) ?? null;
  }

  /** Where tonight's movie starts, movie seconds. */
  private startSec(): number {
    const { show, stage } = this.share.state;
    const from = stage?.of === show?.id ? (stage?.from ?? 0) : 0;
    return worthKeeping(from, show?.movie?.durationSec ?? 0) ? from : 0;
  }

  /** The viewer: what to load first. In the middle of the movie (a reload, another sound) that is where it was. */
  private loadFrom(): number {
    const pos = this.stage === 'watching' ? (this.side(this.seat)?.pos ?? null) : null;
    return pos ?? this.startSec();
  }

  /** Where the movie is, to a tenth of a second; null until the two have agreed on it. */
  private place(): number | null {
    const w = this.watch;
    if (this.stage !== 'watching' || !w?.together || !w.port) return null;
    const { session } = w.together;
    const pos = Math.round(w.port.position() * 10) / 10;
    // 0 is a spot only once the two have agreed on it; before, it is a player that has not started.
    return session.state.ver > 0 && (pos > 0 || session.positionNow() < 1) ? pos : null;
  }

  /** Both laptops keep it, so that either can have the file next time. */
  private keepSpot(): void {
    const movie = this.share.state.show?.movie;
    const sec = this.place();
    if (!this.deps.spots || !movie || sec === null || sec < MIN_SPOT_SEC) return;
    this.spotAt = this.clock.now();
    const had = this.spotOf();
    if (!worthKeeping(sec, movie.durationSec)) return this.dropSpot(); // the credits: seen
    if (had && Math.abs(had.sec - sec) < 1) return;
    this.deps.spots.save({
      movie: movie.key, title: movie.title, sec, durationSec: movie.durationSec, at: this.wallNow(),
      mine: this.watch!.role === 'host' || Boolean(had?.mine), togetherSec: Math.round(this.togetherMs / 1000),
      ...(movie.sound ? { sound: movie.sound.id } : {}),
    });
    this.spots = this.deps.spots.all();
  }

  private dropSpot(): void {
    const spot = this.spotOf();
    if (!spot || !this.deps.spots) return;
    this.deps.spots.drop(spot.movie);
    this.spots = this.deps.spots.all();
  }

  private syncWatch(role: Role): void {
    const show = this.share.state.show;
    const active = this.stage === 'countdown' || this.stage === 'watching';
    const usable = show?.movie && show.open && (role === 'host' ? this.local?.open === show.open : this.side(this.seat)?.can === true);
    const key = usable ? `${role}|${show.open}` : '';
    // At the end the players go, and with the viewer's everything it stored. The host keeps its file open.
    if (this.stage === 'ended') {
      this.stopWatch();
      if (role === 'viewer' && show) this.cleanUp(show.id);
      return;
    }
    if (this.watch && this.watch.key !== key) this.stopWatch();
    if (!key || !active || this.watch || (role === 'viewer' && this.clock.now() < this.retryAt)) return;
    const watch: Watch = { key, role, handle: null, port: null, together: null, unhook: null, autoPlay: role === 'host', full: null, offDisk: null };
    this.watch = watch;
    if (role === 'host') {
      // Carrying on after the file was chosen again: from where the other person was.
      const theirs = this.stage === 'watching' ? this.side(otherSeat(this.seat)) : null;
      const carry = this.carry;
      this.carry = null;
      const resume = carry?.sec ?? theirs?.pos ?? this.startSec();
      if ((carry ?? theirs)?.playing === false) watch.autoPlay = false; // it was paused: it stays paused
      this.attachSync(watch, this.local!.movie, resume);
      return;
    }
    let early: WatchTogether | null = null;
    const opening = this.deps.openViewer(
      show!.movie!,
      (message) => this.viewerFailed(watch, message),
      (i, phase) => early?.noteAppend(i, phase),
      this.loadFrom(),
    ).then(
      (movie) => {
        if (this.watch !== watch) return movie.dispose();
        this.playerError = null;
        this.attachSync(watch, movie, null);
        early = watch.together;
        this.reconcile();
      },
      (e: unknown) => this.viewerFailed(watch, e instanceof Error ? e.message : String(e)),
    );
    this.track(opening);
  }

  private attachSync(watch: Watch, handle: PlayerHandle, resumeSec: number | null): void {
    watch.handle = handle;
    watch.port = new MediaPort(handle.video, handle, {
      blocked: () => watch.full !== null,
      onPlayRefused: (e) => {
        // A pause right after a play cuts it off: that is not Chrome asking for a press.
        if ((e as { name?: string } | null)?.name === 'AbortError') return;
        this.needPress = true;
        this.publish();
      },
    });
    watch.together = new WatchTogether({
      role: watch.role,
      room: this.room,
      port: watch.port,
      clock: this.clock,
      aheadSec: () => (watch.role === 'viewer' ? (handle as ViewerMovie).leadSec() : null),
      initial: resumeSec === null ? undefined : { ...initialState(), pos: resumeSec, at: this.clock.now() },
    });
    watch.unhook = this.deps.watching?.(watch.together) ?? null;
    this.voice?.setMovieElement(handle.video as unknown as { volume: number });
    this.partsVersion++;
    if (watch.role !== 'viewer') return;
    watch.offDisk = (handle as ViewerMovie).disk?.onFull((short) => {
      if (this.watch !== watch) return;
      watch.full = short;
      watch.port?.recheck();
      this.reconcile();
    }) ?? null;
  }

  private stopWatch(): void {
    this.keepSpot();
    const w = this.watch;
    this.watch = null;
    this.needPress = false;
    this.playerError = null;
    if (!w) return;
    w.offDisk?.();
    w.unhook?.();
    w.together?.dispose();
    w.port?.dispose();
    w.handle?.video.pause();
    // The host's player is kept for the next start; the viewer's goes, with its cache.
    if (w.role === 'viewer' && w.handle) this.track(Promise.resolve(w.handle.dispose()));
    this.voice?.setMovieElement(null);
    this.partsVersion++;
  }

  private viewerFailed(watch: Watch, message: string): void {
    if (this.disposed || this.watch !== watch) return;
    this.stopWatch();
    // A link that is down is not this page's player failing.
    this.deps.failed?.(new Error(message), 'player', this.room.linked && this.viewerFails.add(this.clock.now()));
    if (this.disposed) return;
    this.playerError = message;
    this.retryAt = this.clock.now() + VIEWER_RETRY_MS;
    this.publish();
  }

  private syncTest(role: Role, shared: Stage): void {
    const show = this.share.state.show;
    const open = role === 'viewer' && shared === 'lobby' && this.room.linked && this.share.synced && show?.movie && this.side(this.seat)?.can ? show.open : '';
    if (this.test && this.test.open !== open) {
      this.test.abort.abort();
      this.test = null;
      // Cut short by Start: not left saying "testing".
      if (this.side(this.seat)?.testing) this.putSide({ testing: false });
    }
    if (!open || this.test || this.side(this.seat)!.speed !== null) return;
    const test = { open, abort: new AbortController() };
    this.test = test;
    this.putSide({ testing: true });
    void this.deps.measure(test.abort.signal).catch(() => null).then((speed) => {
      if (this.disposed || this.test !== test) return;
      // Kept until the file changes, measured or not: one test a movie.
      this.putSide({ testing: false, speed });
    });
  }

  /** Once plenty is loaded on the other laptop the movie leaves more of the line, and of Chrome, to the voices. */
  private ease(): void {
    const together = this.watch?.role === 'host' ? this.watch.together : null;
    const phase = together?.session.view.phase;
    const jumping = phase === 'seeking' || phase === 'catching-up'; // what they said is about the old spot
    const bps = easyBps({ aheadSec: jumping ? null : (together?.peerAheadSec ?? null), needBps: this.movieNeedsBps(), easy: this.easy !== null });
    if (bps === this.easy || (bps !== null && this.easy !== null && Math.abs(bps / this.easy - 1) < 0.1)) return; // the need changes a little all the time
    this.easy = bps;
    this.deps.limit?.(bps);
  }

  private movieNeedsBps(): number | null {
    return this.local ? this.local.movie.needsBps(this.watch?.port?.position() ?? 0) : null;
  }

  /** Chat messages since Start that both laptops have. */
  private messagesSince(): number | null {
    const before = this.chatAtStart;
    const chat = this.chat;
    if (!before || !chat) return null;
    return chat.messages().filter((m) => !before.has(m.id) && (!chat.isMine(m) || m.delivered)).length;
  }

  private tick(): void {
    if (this.disposed) return;
    const now = this.clock.now();
    const w = this.watch;
    const since = Math.min(2000, now - this.tickedAt);
    this.tickedAt = now;
    this.ease();
    if (this.stage === 'watching' && w?.port?.moving && w.together) {
      const age = w.together.peerAgeMs;
      if (age !== null && age < PEER_SEEN_MS) this.togetherMs += since;
    }
    if (this.stage === 'countdown' && now >= this.countdownEnd) {
      this.stage = 'watching';
      const show = this.share.state.show;
      if (show && this.role() === 'host' && this.sharedStage() === 'starting') {
        this.share.put('stage', { ...this.share.state.stage!, stage: 'watching' });
      }
    }
    if (this.stage === 'watching' && w?.together) {
      const t = w.together;
      if (w.autoPlay && t.syncLinked && t.stats().peer && !w.port!.waiting) {
        w.autoPlay = false;
        t.session.play();
      }
      if (w.role === 'host' && !w.autoPlay && t.session.view.phase === 'ended' && this.sharedStage() === 'watching') {
        const stage = this.share.state.stage!;
        const length = this.share.state.show?.movie?.durationSec ?? 0;
        const sum: Summary = { together: length > 0 && this.togetherMs >= length * 500, messages: this.messagesSince() };
        this.share.put('stage', { stage: 'ended', of: stage.of, starter: stage.starter, sum });
      }
      // Where the viewer is, so a host who reloads can carry on from there.
      if (w.role === 'viewer' && t.syncLinked && t.stats().clockReady) {
        const { state } = t.session;
        const pos = this.place();
        const had = this.side(this.seat);
        const turned = had?.playing !== state.playing;
        if (pos !== null && (turned || now - this.posAt >= POS_EVERY_MS)) {
          this.posAt = now;
          if (turned || had?.pos == null || Math.abs(had.pos - pos) >= 1) this.putSide({ pos, playing: state.playing });
        }
      }
      if (now - this.spotAt >= SPOT_EVERY_MS) this.keepSpot();
    }
    this.reconcile();
  }

  private insideView(): InsideView | null {
    const inside = this.local?.movie.inside;
    if (!inside) return null;
    const files = new Set(this.subs.view().files.map((f) => f.id));
    return {
      sounds: inside.sounds.map((s) => ({ ...s, inUse: s.id === inside.sound })),
      changing: this.changing,
      soundFailed: this.soundFailed,
      subs: inside.subs.filter((s) => !files.has(this.readSubs.get(`${this.local!.key} ${s.id}`) ?? '')).map(({ id, label }) => ({ id, label })),
      reading: this.reading && { id: this.reading.id, percent: this.reading.percent },
      pictures: inside.pictures,
    };
  }

  private publish(): void {
    if (this.disposed || !this.share) return;
    const show = this.share.state.show;
    const movie = show?.movie ?? null;
    const role = this.role();
    const mine = this.side(this.seat);
    const theirs = this.side(otherSeat(this.seat));
    const viewer = role === 'viewer' ? mine : theirs;
    const host = role === 'host';
    const linked = this.room.linked;
    const synced = linked && this.share.synced;
    const shared = this.sharedStage();

    const waiting: Waiting | null =
      !movie ? (linked ? 'movie' : 'movieAndThem')
      : !synced ? 'them'
      : !show!.open || (host && !this.local) ? 'movie'
      : viewer?.can === false ? 'cant'
      : viewer?.can == null ? 'checking'
      : !viewer.ready ? 'ready'
      : null;

    const speed = viewer?.speed ?? null;
    const need = movie && movie.bitrate > 0 ? movie.bitrate / 8 : null;
    const slow = speed !== null && need !== null && speed < need * SPEED_MARGIN;
    const resumeSec = (host ? theirs : mine)?.pos ?? this.startSec();
    const lobby = this.stage === 'lobby';
    const last = lobby && !movie ? this.spots[0] : undefined;
    const lost = (shared === 'watching' || shared === 'starting') && movie !== null;
    const voice = this.voice?.stats();
    const stageReg = this.share.state.stage;

    const next: NightSnapshot = {
      seat: this.seat,
      role,
      linked,
      synced,
      stage: this.stage,
      countdown: this.stage === 'countdown' ? Math.max(1, Math.ceil((this.countdownEnd - this.clock.now()) / 1000)) : null,
      startedBy: this.stage === 'lobby' || !stageReg ? null : stageReg.starter === this.seat ? 'you' : 'them',
      movie,
      resume: lobby && movie && show!.resume !== undefined && worthKeeping(show!.resume, movie.durationSec) ? show!.resume : null,
      last: last ? { title: last.title, sec: last.sec, mine: last.mine } : null,
      checking: this.checking,
      failure: this.failure,
      choices: this.choices?.map((c) => c.movie.name) ?? null,
      notice: this.notice,
      ready: { you: !host && Boolean(mine?.ready), them: host && Boolean(theirs?.ready) },
      canPlay: { you: host ? (this.local ? true : null) : (mine?.can ?? null), them: host ? (theirs?.can ?? null) : show?.open ? true : null },
      start: { allowed: !this.screen?.active && (this.stage === 'lobby' || this.stage === 'ended') && waiting === null, waiting },
      speed: { testing: Boolean(viewer?.testing) && synced, measured: speed, need, slow, warn: host && slow && this.stage === 'lobby' && this.dismissedSlow !== show?.id },
      needFile: host && lost && !this.local ? { title: movie!.title, resumeSec } : null,
      waitingForFile: !host && lost && !show!.open ? { resumeSec } : null,
      playerError: this.playerError,
      needPress: this.needPress,
      summary: this.stage === 'ended' ? (stageReg?.sum ?? null) : null,
      deleted: this.stage === 'ended' && (host ? Boolean(theirs?.cleared) : this.clean && this.cleanedFor === show?.id),
      canWatchAgain: this.stage === 'ended' && host && this.local !== null && synced && theirs?.can !== false,
      full: this.watch?.full ?? null,
      retrying: this.retrying,
      theirFull: host && Boolean(theirs?.full),
      mic: voice?.mic ?? null,
      muted: voice?.muted ?? false,
      deaf: voice?.deaf ?? false,
      theirDeaf: voice?.peer.deaf ?? false,
      screen: this.screen?.view() ?? null,
      subs: this.subs.view(),
      inside: this.insideView(),
      parts: this.partsVersion,
    };
    if (this.snapshot && JSON.stringify(this.snapshot) === JSON.stringify(next)) return;
    this.snapshot = next;
    for (const fn of this.listeners) fn();
  }
}

/** The sound that plays, when there was a choice: the other side is told, and a reload keeps it. */
const soundOf = (movie: HostMovie): Pick<MovieFacts, 'sound'> => {
  const used = movie.inside?.sounds.find((s) => s.id === movie.inside!.sound);
  return { sound: used && { id: used.id, label: used.label } };
};

/** What a screen shows before the room is joined. */
export const idleSnapshot = (seat: Seat): NightSnapshot => ({
  seat,
  role: seat === 'maker' ? 'host' : 'viewer',
  linked: false,
  synced: false,
  stage: 'lobby',
  countdown: null,
  startedBy: null,
  movie: null,
  resume: null,
  last: null,
  checking: false,
  failure: null,
  choices: null,
  notice: null,
  ready: { you: false, them: false },
  canPlay: { you: null, them: null },
  start: { allowed: false, waiting: 'movieAndThem' },
  speed: { testing: false, measured: null, need: null, slow: false, warn: false },
  needFile: null,
  waitingForFile: null,
  playerError: null,
  needPress: false,
  summary: null,
  deleted: false,
  canWatchAgain: false,
  full: null,
  retrying: false,
  theirFull: false,
  mic: null,
  muted: false,
  deaf: false,
  theirDeaf: false,
  screen: null,
  subs: { file: null, offsetMs: 0, files: [], problem: null },
  inside: null,
  parts: 0,
});
