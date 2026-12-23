// The shared state over the room: each side sends all four registers on every (re)connect and on
// every change, and keeps the newer of each. A change counts max(previous + 1, now in ms), so it beats
// everything seen before whatever the two laptops' clocks say; of changes made apart, the higher one
// wins on both sides. While a movie is on, the tab keeps a copy (`kept`): when both pages reload at once
// there is no other side to have it from. It counts from the first message of the other side on, like
// anything they would have sent, so whatever they did meanwhile, being newer, wins.
import { every, randomId, realClock, type Clock, type Emitter } from '../../net/channel.ts';
import type { RoomEvents } from '../../net/room.ts';
import { newer, NIGHT_TYPE, parseNightWire, REGISTERS, type NightState, type Stamp } from './messages.ts';

export interface NightRoom {
  readonly events: Emitter<RoomEvents>;
  readonly linked: boolean;
  send(msg: { t: string; [field: string]: unknown }): boolean;
}

const RETRY_MS = 2000;

/** The copy in this tab; load() gives null when there is none, or none worth going on with. */
export interface Kept {
  load(): NightState | null;
  save(state: NightState | null): void;
}

/** a's and b's registers, the newer of each. */
function merged(a: NightState, b: NightState): NightState {
  const out = { ...a };
  for (const field of REGISTERS) if (newer(b[field], out[field])) Object.assign(out, { [field]: b[field] });
  return out;
}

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
  /** The evening as this page found it: from before a reload, if there was one. */
  private readonly onFirst: (found: NightState) => void;
  private readonly kept: Kept | null;
  private readonly offs: (() => void)[];

  constructor(room: NightRoom, changed: () => void, opts: { clock?: Clock; now?: () => number; onFirst?: (found: NightState) => void; kept?: Kept | null } = {}) {
    this.room = room;
    this.changed = changed;
    this.onFirst = opts.onFirst ?? (() => {});
    this.now = opts.now ?? Date.now;
    this.kept = opts.kept ?? null;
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

  /** The room is left (not a reload, which comes without this). */
  dispose(): void {
    if (!this.first) this.kept?.save(null);
    for (const off of this.offs.splice(0)) off();
  }

  private onLink(): void {
    this.synced = false;
    this.owed = false;
    if (this.room.linked) this.send(true);
    this.changed();
  }

  private tick(): void {
    this.keep();
    if (!this.room.linked) return;
    if (!this.synced) this.send(true);
    else if (this.owed) this.send(false);
  }

  /** Not before the other side was heard: until then the copy is what this page may have to go on with. */
  private keep(): void {
    if (this.first) return;
    const { show, stage } = this.state;
    const on = show?.movie && stage?.of === show.id && (stage.stage === 'starting' || stage.stage === 'watching');
    this.kept?.save(on ? this.state : null);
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
    const { k: _k, need: _need, ...theirs } = w;
    const found = this.first ? merged(theirs, this.kept?.load() ?? theirs) : theirs;
    const next = merged(this.state, found);
    for (const field of REGISTERS) if (newer(next[field], w[field])) behind = true;
    this.state = next;
    this.synced = true;
    if (w.need || behind) this.send(false);
    if (this.first) {
      this.first = false;
      this.onFirst(found);
    }
    this.keep();
    this.changed();
  }
}
