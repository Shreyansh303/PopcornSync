// The shared state over the room: each side sends all four registers on every (re)connect and on
// every change, and keeps the newer of each. A change counts max(previous + 1, now in ms), so it beats
// everything seen before whatever the two laptops' clocks say; of changes made apart, the higher one
// wins on both sides. Nothing is stored.
import { every, randomId, realClock, type Clock, type Emitter } from '../../net/channel.ts';
import type { RoomEvents } from '../../net/room.ts';
import { newer, NIGHT_TYPE, parseNightWire, REGISTERS, type NightState, type Stamp } from './messages.ts';

export interface NightRoom {
  readonly events: Emitter<RoomEvents>;
  readonly linked: boolean;
  send(msg: { t: string; [field: string]: unknown }): boolean;
}

const RETRY_MS = 2000;

export class NightShare {
  state: NightState = { show: null, stage: null, maker: null, joiner: null };
  /** This page, as an author. A register with another author was written by the other side or before a reload. */
  readonly self = randomId(8);
  /** The other side's state has arrived on this link. */
  synced = false;
  rejected = 0;
  private owed = false;
  /** Nothing has arrived since this page opened. */
  private first = true;
  private readonly room: NightRoom;
  private readonly now: () => number;
  private readonly changed: () => void;
  private readonly onFirst: (theirs: NightState) => void;
  private readonly offs: (() => void)[];

  constructor(room: NightRoom, changed: () => void, opts: { clock?: Clock; now?: () => number; onFirst?: (theirs: NightState) => void } = {}) {
    this.room = room;
    this.changed = changed;
    this.onFirst = opts.onFirst ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.offs = [
      room.events.on('message', (m) => this.onMessage(m)),
      room.events.on('peer-connected', () => this.onLink()),
      room.events.on('link-restored', () => this.onLink()),
      room.events.on('link-lost', () => this.onLink()),
      room.events.on('peer-left', () => this.onLink()),
      every(opts.clock ?? realClock, RETRY_MS, () => this.tick()),
    ];
    this.onLink();
  }

  /** Writes a register as this page and tells the other side. */
  put<K extends keyof NightState>(field: K, value: Omit<NonNullable<NightState[K]>, keyof Stamp>): void {
    const rev = Math.max((this.state[field]?.rev ?? 0) + 1, Math.floor(this.now()));
    this.state = { ...this.state, [field]: { ...value, rev, by: this.self } };
    this.send(false);
    this.changed();
  }

  dispose(): void {
    for (const off of this.offs.splice(0)) off();
  }

  private onLink(): void {
    this.synced = false;
    this.owed = false;
    if (this.room.linked) this.send(true);
    this.changed();
  }

  private tick(): void {
    if (!this.room.linked) return;
    if (!this.synced) this.send(true);
    else if (this.owed) this.send(false);
  }

  private send(need: boolean): void {
    if (!this.room.linked) return;
    this.owed = !this.room.send({ t: NIGHT_TYPE, k: 'state', ...this.state, need });
  }

  private onMessage(raw: RoomEvents['message']): void {
    if ((raw as { t?: unknown }).t !== NIGHT_TYPE) return;
    const w = parseNightWire(raw);
    if (!w) {
      this.rejected++;
      return;
    }
    let behind = false;
    const next = { ...this.state };
    for (const field of REGISTERS) {
      if (newer(w[field], next[field])) Object.assign(next, { [field]: w[field] });
      else if (newer(next[field], w[field])) behind = true;
    }
    this.state = next;
    this.synced = true;
    if (w.need || behind) this.send(false);
    if (this.first) {
      this.first = false;
      this.onFirst(w);
    }
    this.changed();
  }
}
