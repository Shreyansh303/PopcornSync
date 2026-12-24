// One browser, several tabs. Two things must hold:
//
// - No two live tabs ever share a client id (they would replace each other's link forever). A tab
//   keeps its id across a reload (kept in sessionStorage) only if no other live tab holds it: a
//   duplicated tab copies sessionStorage, finds the id taken and makes a new one. The claim is a Web
//   Lock held for the page's life (released by the browser when the page goes); without Web Locks, a
//   BroadcastChannel probe asks the other tabs.
// - A room is open in at most one tab: the second tab is told ('elsewhere') and can wait, or take the
//   room over (the first tab then stops). Web Locks only; without them there is no such signal.
//
// It also remembers, per tab, who this tab was paired with in a room, so that after a reload it keeps
// that seat for them instead of taking whoever says hello first. Only the client id, role and name of
// the other person and a hash of the room name are stored; never the passphrase.

import { randomId, realClock, type Clock } from './channel.ts';
import { isLaptop } from './laptop.ts';
import type { Role } from './protocol.ts';

const CLIENT_KEY = 'popcornsync.client';
const SEAT_KEY = 'popcornsync.seat';
const CLIENT_RE = /^[0-9a-f]{16}$/;
/** How long a reloaded page waits for its old page to let go of the client id. */
const RELOAD_WAIT_MS = 500;
/** How long the BroadcastChannel probe waits for an answer. */
const PROBE_MS = 150;

/** Who this tab was paired with in a room. */
export interface TabSeat {
  client: string;
  role: Role;
  name: string;
  /** Their laptop (door.ts). */
  laptop?: string;
}

/** Holding a room in this tab. */
export interface RoomHold {
  release(): void;
}

export interface Tabs {
  /** This tab's client id: the one it had before a reload if no other live tab holds it, else a new one. */
  claimClient(): Promise<{ id: string; kept: boolean }>;
  /** The seat this tab had in the room before a reload, if any. */
  seat(room: string): TabSeat | null;
  setSeat(room: string, seat: TabSeat | null): void;
  /**
   * Holds the room for this tab, or null if another tab of this browser has it open (null too when
   * this browser cannot tell). onTakenOver: another tab took it over (see takeRoom).
   */
  holdRoom(room: string, onTakenOver: () => void): Promise<RoomHold | null>;
  /** Waits until no other tab has the room open, then holds it. Returns a cancel function. */
  waitRoom(room: string, onTakenOver: () => void, onHeld: (hold: RoomHold) => void): () => void;
  /** Takes the room over from the tab that has it open (that tab's onTakenOver runs). */
  takeRoom(room: string, onTakenOver: () => void): Promise<RoomHold>;
}

/** The slice of the Web Locks API used. */
export interface LockManagerLike {
  request(
    name: string,
    options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => Promise<unknown> | unknown,
  ): Promise<unknown>;
}

/** The slice of BroadcastChannel used. */
export interface BroadcastLike {
  postMessage(msg: unknown): void;
  addEventListener(type: 'message', fn: (e: MessageEvent) => void): void;
}

export interface StorageLike {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
  removeItem(key: string): void;
}

/**
 * The key a Room uses with Tabs: a hash of the room name and the passphrase together (SHA-256, 128
 * bits, hex), so two rooms that share a name but not a passphrase are different rooms here too. Neither
 * the name nor the passphrase is kept, stored or used as a lock name; only this.
 */
export async function roomKey(room: string, passphrase: string): Promise<string> {
  const data = new TextEncoder().encode(`popcornsync.tab-room\u0000${room}\u0000${passphrase}`);
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...digest.subarray(0, 16)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** A short, non-reversible tag of a room key (FNV-1a), for storage and lock names. */
export function roomTag(room: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < room.length; i++) {
    h ^= room.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

function isRole(x: unknown): x is Role {
  return x === 'host' || x === 'viewer';
}

export interface TabsDeps {
  storage: StorageLike | null;
  locks: LockManagerLike | null;
  /** Used when there are no Web Locks. */
  broadcast: BroadcastLike | null;
  clock?: Clock;
}

export class BrowserTabs implements Tabs {
  private readonly storage: StorageLike | null;
  private readonly locks: LockManagerLike | null;
  private readonly broadcast: BroadcastLike | null;
  private readonly clock: Clock;
  private claim: Promise<{ id: string; kept: boolean }> | null = null;
  /** The id this tab answers for in the BroadcastChannel probe (claimed, or being claimed). */
  private probing: { id: string; clash: boolean } | null = null;
  private claimed: string | null = null;

  constructor(deps: TabsDeps) {
    this.storage = deps.storage;
    this.locks = deps.locks;
    this.broadcast = deps.locks ? null : deps.broadcast;
    this.clock = deps.clock ?? realClock;
    this.broadcast?.addEventListener('message', (e) => this.onProbe(e.data));
  }

  claimClient(): Promise<{ id: string; kept: boolean }> {
    this.claim ??= this.doClaim();
    return this.claim;
  }

  private read(key: string): string | null {
    try {
      return this.storage?.getItem(key) ?? null;
    } catch {
      return null;
    }
  }

  private write(key: string, value: string | null): void {
    try {
      if (value === null) this.storage?.removeItem(key);
      else this.storage?.setItem(key, value);
    } catch {
      // Storage may be unavailable (private mode quotas); a reload is then a new person.
    }
  }

  private async doClaim(): Promise<{ id: string; kept: boolean }> {
    const stored = this.read(CLIENT_KEY);
    let id = stored && CLIENT_RE.test(stored) ? stored : null;
    let kept = id !== null && (await this.take(id, RELOAD_WAIT_MS));
    if (!kept) {
      id = randomId(8);
      // A fresh random id: nobody else has it, but take it so that later tabs see it is in use.
      await this.take(id, 0);
      if (stored) this.write(SEAT_KEY, null); // the seat belonged to the other tab's person
    }
    this.write(CLIENT_KEY, id!);
    this.claimed = id;
    return { id: id!, kept };
  }

  /** Takes the client id: false if another live tab holds it (after waiting up to waitMs). */
  private take(id: string, waitMs: number): Promise<boolean> {
    if (this.locks) return this.lock(`popcornsync.client.${id}`, waitMs);
    if (this.broadcast) return this.probe(id);
    return Promise.resolve(true);
  }

  /** Holds the named lock for the page's life. */
  private lock(name: string, waitMs: number): Promise<boolean> {
    const locks = this.locks!;
    return new Promise((resolve) => {
      const ac = waitMs > 0 ? new AbortController() : null;
      const timer = ac ? this.clock.setTimeout(() => ac.abort(), waitMs) : null;
      locks
        .request(name, ac ? { signal: ac.signal } : { ifAvailable: true }, (lock) => {
          if (timer !== null) this.clock.clearTimeout(timer);
          resolve(lock !== null);
          return lock === null ? undefined : new Promise<void>(() => {});
        })
        .catch(() => resolve(false));
    });
  }

  /** Without Web Locks: asks the other tabs whether one of them has the id. */
  private probe(id: string): Promise<boolean> {
    this.probing = { id, clash: false };
    this.broadcast!.postMessage({ t: 'client?', id });
    return new Promise((resolve) => {
      this.clock.setTimeout(() => {
        const free = !this.probing!.clash;
        if (!free) this.probing = null;
        resolve(free);
      }, PROBE_MS);
    });
  }

  private onProbe(msg: unknown): void {
    if (typeof msg !== 'object' || msg === null) return;
    const m = msg as { t?: unknown; id?: unknown };
    if (typeof m.id !== 'string') return;
    if (m.t === 'client?') {
      if (this.claimed === m.id) this.broadcast!.postMessage({ t: 'client!', id: m.id });
      // Two tabs asking for the same id at once (both duplicates): neither keeps it.
      else if (this.probing?.id === m.id) this.probing.clash = true;
    } else if (m.t === 'client!' && this.probing?.id === m.id) {
      this.probing.clash = true;
    }
  }

  seat(room: string): TabSeat | null {
    try {
      const raw = this.read(SEAT_KEY);
      if (!raw) return null;
      const s = JSON.parse(raw) as { room?: unknown; client?: unknown; role?: unknown; name?: unknown; laptop?: unknown };
      if (s.room !== roomTag(room) || typeof s.client !== 'string' || !CLIENT_RE.test(s.client) || !isRole(s.role) || typeof s.name !== 'string') return null;
      return { client: s.client, role: s.role, name: s.name.slice(0, 64), ...(isLaptop(s.laptop) ? { laptop: s.laptop } : {}) };
    } catch {
      return null;
    }
  }

  setSeat(room: string, seat: TabSeat | null): void {
    this.write(SEAT_KEY, seat ? JSON.stringify({ room: roomTag(room), client: seat.client, role: seat.role, name: seat.name, laptop: seat.laptop }) : null);
  }

  private roomLock(room: string): string {
    return `popcornsync.room.${roomTag(room)}`;
  }

  /** Requests the room's lock and holds it until released; a steal by another tab calls onTakenOver. */
  private holdLock(room: string, options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal }, onTakenOver: () => void): Promise<RoomHold | null> {
    const locks = this.locks!;
    return new Promise((resolve) => {
      let released = false;
      let release = () => {
        released = true;
      };
      locks
        .request(this.roomLock(room), options, (lock) => {
          if (lock === null) {
            resolve(null);
            return undefined;
          }
          return new Promise<void>((done) => {
            release = done;
            if (released) done();
            resolve({ release: () => release() });
          });
        })
        .then(
          () => undefined,
          (e: unknown) => {
            // Stolen while held (another tab took the room over), or the wait was cancelled.
            const name = (e as { name?: unknown } | null)?.name;
            if (!released && name === 'AbortError' && !options.signal?.aborted) onTakenOver();
            resolve(null);
          },
        );
    });
  }

  holdRoom(room: string, onTakenOver: () => void): Promise<RoomHold | null> {
    if (!this.locks) return Promise.resolve({ release() {} });
    return this.holdLock(room, { ifAvailable: true }, onTakenOver);
  }

  waitRoom(room: string, onTakenOver: () => void, onHeld: (hold: RoomHold) => void): () => void {
    if (!this.locks) {
      onHeld({ release() {} });
      return () => {};
    }
    const ac = new AbortController();
    void this.holdLock(room, { signal: ac.signal }, onTakenOver).then((hold) => {
      if (hold) onHeld(hold);
    });
    return () => ac.abort();
  }

  async takeRoom(room: string, onTakenOver: () => void): Promise<RoomHold> {
    if (!this.locks) return { release() {} };
    return (await this.holdLock(room, { steal: true }, onTakenOver)) ?? { release() {} };
  }
}

let defaultTabs: Tabs | null | undefined;

/** The browser's tabs (null outside a browser page, as in tests). */
export function browserTabs(): Tabs | null {
  if (defaultTabs !== undefined) return defaultTabs;
  defaultTabs = null;
  if (typeof document === 'undefined' || typeof window === 'undefined') return null;
  let storage: StorageLike | null = null;
  try {
    storage = window.sessionStorage;
  } catch {
    storage = null;
  }
  const locks = (navigator as Navigator & { locks?: LockManagerLike }).locks ?? null;
  const broadcast = !locks && typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel('popcornsync.tabs') : null;
  defaultTabs = new BrowserTabs({ storage, locks, broadcast });
  return defaultTabs;
}
