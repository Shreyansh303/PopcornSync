// The room of this page: one owner, outside React, so that renders and StrictMode's double effects
// never join twice. Voice, chat, sync and subtitles attach in `attach`.

import { withChat } from '../chat/index.ts';
import { withReactions } from '../chat/reactions.ts';
import type { LaptopKey } from '../net/laptop.ts';
import { joinRoom, type DoorView, type Near, type Room, type RoomOptions, type RoomPhase } from '../net/room.ts';
import { withSubs } from '../subs/index.ts';
import { withVoice } from '../voice/index.ts';
import { WATCH_EXTENSIONS } from '../watch/index.ts';
import { pageErrors } from './evening/errors.ts';
import { deriveRoom } from './key.ts';
import type { Night } from './night/engine.ts';
import { withScreen } from '../screen/messages.ts';
import { withNight } from './night/messages.ts';
import { cleanText, MAX_NAME } from './text.ts';

export interface SessionWant {
  key: string;
  /** The maker hosts; the other one views. */
  role: 'maker' | 'joiner';
  name: string;
  /** Laptops of the other person that may come in without asking. */
  laptops?: readonly string[];
}

export interface SessionState {
  /** 'idle': not in a room. 'taken-over': another tab took the room. */
  phase: RoomPhase | 'idle' | 'taken-over';
  key: string | null;
  /** The other person's name as they sent it; empty until they have been here. */
  peerName: string;
  /** Linked to them right now. */
  present: boolean;
  /** Not linked, but online: see Near. */
  near?: Near;
  /** Linked through a relay ("the long way round"). */
  relay?: boolean;
  /** When this side was last with someone, or joined (Date.now()). */
  aloneSince: number;
  /** Someone is at the door, or this side is. */
  door?: DoorView | null;
  /** Laptops that belong to the room since this page joined it. */
  laptops?: readonly string[];
  /** The other side has a page open from before there was a door. */
  oldPage?: boolean;
}

/** What the later parts (voice, chat, sync, subtitles) need to attach to a room. */
export interface Joined {
  room: Room;
  roomName: string;
  passphrase: string;
  /** The room's key, which is what this laptop keeps things about the room under. */
  key: string;
  role: 'host' | 'viewer';
}

const IDLE: SessionState = { phase: 'idle', key: null, peerName: '', present: false, aloneSince: 0 };

export class RoomSession {
  private state: SessionState = IDLE;
  private readonly listeners = new Set<() => void>();
  private readonly options: Partial<RoomOptions>;
  private want: SessionWant | null = null;
  private joined: Joined | null = null;
  private detach: (() => void) | null = null;
  private generation = 0;
  /** Joins and leaves happen one after the other. */
  private queue: Promise<void> = Promise.resolve();
  private takeOver = false;

  private readonly makeNight: ((joined: Joined) => Night) | null;
  private nightNow: Night | null = null;

  private readonly laptop: (() => Promise<LaptopKey>) | null;

  /** options: tests pass a fake signaling and tabs. night: the movie night of each room joined. laptop: this one's key; without it there is no door. */
  constructor(options: Partial<RoomOptions> = {}, night: ((joined: Joined) => Night) | null = null, laptop: (() => Promise<LaptopKey>) | null = null) {
    this.laptop = laptop;
    this.options = options;
    this.makeNight = night;
  }

  /** The movie night of the room this page is in; null when in none. */
  night(): Night | null {
    return this.nightNow;
  }

  readonly subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  readonly getState = (): SessionState => this.state;

  /** The room this page is in, with what was derived for it; null when in none. */
  current(): Joined | null {
    return this.joined;
  }

  /**
   * Joins the room of this key; does nothing when already there with this role and name. take: the person
   * chose this room in this tab, so it is taken from another tab that has it.
   */
  enter(want: SessionWant, take = false): void {
    const w = this.want;
    if (w && w.key === want.key && w.role === want.role && w.name === want.name) return;
    this.want = { ...want };
    this.takeOver = take; // for this join only
    const generation = ++this.generation;
    this.run(async () => {
      await this.drop();
      if (generation !== this.generation) return;
      const names = await deriveRoom(want.key);
      if (generation !== this.generation) return;
      this.start(want, names);
    });
  }

  /** Names travel in the room's hello, so a new name means joining again. */
  rename(name: string): void {
    const clean = cleanText(name, MAX_NAME);
    if (this.want && clean) this.enter({ ...this.want, name: clean });
  }

  /** Tries the connection again. The room stays, and with it the movie chosen in it, unless it is over. */
  tryAgain(): void {
    if (this.joined?.room.tryAgain()) return;
    const want = this.want;
    if (want) void this.leave().then(() => this.enter(want));
  }

  answerDoor(laptop: string, letIn: boolean): void {
    this.joined?.room.answerDoor(laptop, letIn);
  }

  leave(): Promise<void> {
    this.want = null;
    this.generation++;
    this.run(async () => {
      await this.drop();
      this.set(IDLE);
    });
    return this.queue;
  }

  /** "Use this tab", both in the newer tab and in the one that was taken over. */
  useThisTab(): void {
    if (this.state.phase === 'elsewhere') void this.joined?.room.useThisTab();
    else if (this.state.phase === 'taken-over' && this.want) {
      const want = this.want;
      this.want = null;
      this.enter(want, true);
    }
  }

  private run(step: () => Promise<void>): void {
    this.queue = this.queue.then(step).catch((e: unknown) => {
      console.error('room session:', e instanceof Error ? e.message : 'failed');
      pageErrors.stop(e, 'room'); // the room never came to be: nothing on this page can go on
    });
  }

  private set(state: SessionState): void {
    this.state = state;
    for (const fn of this.listeners) fn();
  }

  private async drop(): Promise<void> {
    const old = this.joined;
    this.joined = null;
    this.detach?.();
    this.detach = null;
    await old?.room.leave();
  }

  private start(want: SessionWant, names: { roomName: string; passphrase: string }): void {
    const role = want.role === 'maker' ? 'host' : 'viewer';
    const room = joinRoom(names.roomName, names.passphrase, want.name, {
      ...this.options,
      ...(this.laptop ? { door: { key: this.laptop(), known: want.laptops ?? [] } } : {}),
      role,
      // All of them now: the maps cannot be added after joining.
      extensions: withScreen(withNight(withSubs(withChat(withReactions(withVoice(WATCH_EXTENSIONS)))))),
    });
    const joined: Joined = { room, ...names, key: want.key, role };
    this.joined = joined;
    this.set({ phase: room.phase, key: want.key, peerName: '', present: false, aloneSince: Date.now() });
    this.detach = this.attach(joined);
    this.set({ ...this.state }); // the night is there now
  }

  /** Everything that lives as long as the room. Returns the undo. */
  private attach(joined: Joined): () => void {
    const { room } = joined;
    const night = this.makeNight?.(joined) ?? null; // it stops itself when another tab takes the room
    this.nightNow = night;
    const update = () => {
      if (this.joined?.room !== room || this.state.phase === 'taken-over') return;
      const present = room.phase === 'connected';
      const peerName = cleanText(room.stats().peer?.name, MAX_NAME) || this.state.peerName;
      const aloneSince = this.state.present && !present ? Date.now() : this.state.aloneSince;
      const relay = present && Boolean(room.stats().connection?.relayed);
      this.set({ ...this.state, phase: room.phase, present, peerName, aloneSince, relay, near: room.near, door: room.door, oldPage: this.state.oldPage && !present });
    };
    const offs = [
      room.events.on('status', update),
      room.events.on('near', update),
      room.events.on('peer-connected', update),
      room.events.on('peer-left', update),
      room.events.on('door', update),
      room.events.on('laptop-known', ({ laptop }) => {
        if (this.joined?.room !== room) return;
        const laptops = [...(this.state.laptops ?? []), laptop];
        if (this.want) this.want.laptops = [...(this.want.laptops ?? []), laptop]; // for joining again
        this.set({ ...this.state, laptops });
      }),
      room.events.on('error', ({ code }) => {
        if (code === 'version-mismatch' && this.joined?.room === room) this.set({ ...this.state, oldPage: true });
      }),
      room.events.on('elsewhere', () => {
        if (!this.takeOver) return;
        this.takeOver = false;
        void room.useThisTab();
      }),
      room.events.on('taken-over', () => {
        if (this.joined?.room === room) this.set({ ...this.state, phase: 'taken-over', present: false });
      }),
    ];
    return () => {
      for (const off of offs) off();
      // The room is left even when what was attached to it is broken.
      try {
        night?.dispose();
      } catch (e) {
        console.error('room session:', e instanceof Error ? e.message : 'failed');
      }
      if (this.nightNow === night) this.nightNow = null;
    };
  }
}
