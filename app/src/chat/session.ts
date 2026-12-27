// Chat in a room: messages both ways with acknowledgements, resent after a reconnect, kept on both
// laptops and matched up after a split. See app/README.md, "Chat".
import { emojify } from './emoji.ts';
import { Emitter, every, randomId, realClock, type Clock } from '../net/channel.ts';
import type { RoomEvents } from '../net/room.ts';
import {
  CHAT_TYPE,
  cleanText,
  compareMessages,
  isDeleted,
  MAX_AUTHORS,
  MAX_MOVIE_CHARS,
  MAX_RANGES,
  PAGE_CHARS,
  PAGE_MESSAGES,
  parseChatMessage,
  parseChatWire,
  parseCleared,
  type ChatMessage,
  type ChatWire,
  type Cleared,
  type Have,
} from './messages.ts';
import { sealOf } from './seal.ts';
import { MemoryChatStore, type ChatStore, type StoredMessage } from './store.ts';
import { TypingSender } from './typing.ts';

/** How often to ask for the other side's sync until it comes. */
const SYNC_RETRY_MS = 2000;
/** A page not acknowledged for this long on a live link is sent again. */
const ACK_TIMEOUT_MS = 10_000;
/** A new message goes out once it is stored, or after this long if storage hangs. */
const STORE_WAIT_MS = 1000;
/**
 * What the other side says of this side's own numbers counts up to here, and their times up to a day ahead.
 * Beyond that every later message of this side would be past the protocol's limits, and refused for good.
 */
const MAX_CLAIM = 1e9;
const DAY_MS = 86_400_000;
/**
 * What the other side may send: a whole history at once, then a little every second. A message of the
 * protocol costs MSG_COST and one more for each chat message in it, a sync SYNC_COST. What is over is
 * dropped without an acknowledgement, so an honest other side sends it again.
 */
const BUDGET = 15_000;
const BUDGET_PER_SEC = 50;
const MSG_COST = 5;
const SYNC_COST = 50;
/** The newest this many of this side's messages are kept, and of the other side's; older ones go KEEP_SLACK at a time. */
export const KEEP = 10_000;
export const KEEP_SLACK = 500;
/** Most messages held until the history has loaded; a sync is sent again until it is answered. */
const MAX_EARLY = 50;
/** "is typing" goes by itself if the other side says nothing more. */
export const TYPING_EXPIRE_MS = 4000;

export interface ChatRoom {
  readonly events: Emitter<RoomEvents>;
  readonly linked: boolean;
  send(msg: { t: string; [field: string]: unknown }): boolean;
}

export interface ChatSessionOptions {
  room: ChatRoom;
  /** May reject (no IndexedDB): chat then works in memory. Pending while another tab has the history open. */
  store: ChatStore | Promise<ChatStore>;
  clock?: Clock;
  /** Wall time, ms since 1970. */
  now?: () => number;
  /** The movie position in seconds, or null outside the movie. */
  position?: () => number | null;
  /** Tonight's movie title, or null while none is chosen. */
  movie?: () => string | null;
}

export interface ChatStats {
  /** Written here since this page loaded. */
  sent: number;
  /** Of this side's messages, acknowledged. */
  acked: number;
  /** Transmissions of a message already transmitted before. */
  resent: number;
  duplicates: number;
  /** Malformed entries ignored. */
  rejected: number;
  pending: number;
  count: number;
}

export interface ChatEvents {
  change: void;
  /** A message to pop up: written here, or newly arrived from the other side. */
  popup: StoredMessage;
  /** History was deleted; byPeer: the other side did it. */
  cleared: { byPeer: boolean };
}

export class ChatSession {
  readonly events = new Emitter<ChatEvents>();
  readonly ready: Promise<void>;
  peerTyping = false;
  /** True when history could not be read or written: it lives in memory only. */
  storageFailed = false;
  private loaded = false;
  private disposed = false;
  private store: ChatStore = new MemoryChatStore();
  private writes: Promise<void> = Promise.resolve();
  private readonly byId = new Map<string, StoredMessage>();
  private sorted: StoredMessage[] | null = null;
  private self = randomId(8);
  private secret = randomId(16);
  private peer: string | null = null;
  private seq = 0;
  private lastTs = 0;
  private cleared: Cleared = { at: 0, upto: {} };
  // This link: what the other side has, the page on its way, and messages that came before loading.
  private peerHave: Have | null = null;
  private peerGot = new Set<string>();
  private inflight: { ids: string[]; at: number } | null = null;
  private early: RoomEvents['message'][] = [];
  private budget = BUDGET;
  private budgetAt = 0;
  /** A sync that could not be sent (it may carry a delete): the next tick sends it. */
  private syncOwed = false;
  /** Written here but not stored yet. Sent only once stored: a tab closed in between would otherwise use
      the same number again, and the other side would seem to have the next message already. */
  private readonly unstored = new Set<string>();
  private readonly transmitted = new Set<string>();
  private readonly counts = { sent: 0, acked: 0, resent: 0, duplicates: 0, rejected: 0 };
  private typingTimer: unknown = null;
  private readonly typing: TypingSender;
  private readonly unsubs: (() => void)[] = [];
  private readonly room: ChatRoom;
  private readonly clock: Clock;
  private readonly now: () => number;
  private readonly position: () => number | null;
  private readonly movie: () => string | null;

  constructor(opts: ChatSessionOptions) {
    this.room = opts.room;
    this.clock = opts.clock ?? realClock;
    this.now = opts.now ?? Date.now;
    this.position = opts.position ?? (() => null);
    this.movie = opts.movie ?? (() => null);
    this.typing = new TypingSender(this.clock, (on) => {
      if (this.room.linked) this.wire({ k: 'typing', on });
    });
    this.unsubs.push(
      this.room.events.on('message', (m) => this.onMessage(m)),
      this.room.events.on('peer-connected', () => this.onLink()),
      this.room.events.on('link-lost', () => this.onLink()),
      this.room.events.on('peer-left', () => this.onLink()),
      // Another tab has the room now, and needs the history.
      this.room.events.on('taken-over', () => this.dispose()),
      every(this.clock, SYNC_RETRY_MS, () => this.tick()),
    );
    this.ready = this.load(opts.store);
  }

  private async load(source: ChatStore | Promise<ChatStore>): Promise<void> {
    try {
      const store = await source;
      if (this.disposed) return store.close();
      this.store = store; // from here on dispose closes it
      const { messages, meta } = await store.load();
      if (meta) {
        this.self = meta.self;
        if (typeof meta.secret === 'string') this.secret = meta.secret;
        this.peer = meta.peer;
        this.seq = meta.seq;
        this.lastTs = meta.lastTs;
        this.cleared = parseCleared(meta.cleared) ?? this.cleared;
      }
      for (const raw of messages) {
        const m = parseChatMessage(raw);
        if (!m || isDeleted(m, this.cleared)) continue;
        this.byId.set(m.id, { ...m, delivered: raw.delivered === true, ...(typeof raw.with === 'string' ? { with: raw.with } : {}) });
        this.bump(m);
      }
    } catch {
      if (this.disposed) return;
      this.storageFailed = true;
      // What could not be read must not be written over: this page keeps to memory.
      this.store.close();
      this.store = new MemoryChatStore();
    }
    if (this.disposed) return;
    this.seq = Math.max(this.seq, this.cleared.upto[this.self] ?? 0);
    this.loaded = true;
    this.sorted = null;
    this.saveMeta();
    if (this.room.linked) this.sendSync(true);
    for (const m of this.early.splice(0)) this.onMessage(m);
    this.changed();
  }

  get linked(): boolean {
    return this.room.linked;
  }

  get selfId(): string {
    return this.self;
  }

  /**
   * All messages, oldest first: the same order on both sides. Messages carried from an earlier room are
   * left out while someone else than the person they were with is in this one.
   */
  messages(): readonly StoredMessage[] {
    this.sorted ??= [...this.byId.values()].filter((m) => !m.with || !this.peer || m.with === this.peer).sort(compareMessages);
    return this.sorted;
  }

  /** How many messages messages() leaves out. */
  hiddenCount(): number {
    return this.byId.size - this.messages().length;
  }

  message(id: string): StoredMessage | undefined {
    return this.byId.get(id);
  }

  isMine(m: ChatMessage): boolean {
    return m.from === this.self;
  }

  stats(): ChatStats {
    let pending = 0;
    for (const m of this.byId.values()) if (!m.delivered) pending++;
    return { ...this.counts, pending, count: this.byId.size };
  }

  /** Null when the text is empty or too long, or history has not loaded yet. */
  send(raw: string): StoredMessage | null {
    const text = cleanText(emojify(raw));
    if (!text || !this.loaded || this.disposed) return null;
    const at = this.position();
    const movie = cleanText(this.movie()?.slice(0, MAX_MOVIE_CHARS) ?? '');
    const said: ChatMessage = {
      id: randomId(16),
      from: this.self,
      seq: ++this.seq,
      ts: Math.max(this.now(), this.lastTs + 1),
      text,
      at: at !== null && Number.isFinite(at) ? Math.min(1e6, Math.max(0, at)) : null,
      ...(movie ? { movie } : {}),
    };
    const m: StoredMessage = { ...said, seal: sealOf(this.secret, said), delivered: false };
    this.lastTs = m.ts;
    this.counts.sent++;
    this.typing.stop(false); // the message itself clears the indicator over there
    this.add(m);
    this.unstored.add(m.id);
    this.save([m]);
    this.trim(true);
    this.saveMeta();
    const stored = () => {
      this.clock.clearTimeout(timer);
      if (this.unstored.delete(m.id) && !this.disposed) this.pump();
    };
    const timer = this.clock.setTimeout(stored, STORE_WAIT_MS);
    void this.writes.then(stored);
    this.events.emit('popup', m);
    this.changed();
    return m;
  }

  /** Delete for both: here now, and on the other laptop now or when it next connects. */
  deleteAll(): void {
    if (!this.loaded || this.disposed) return;
    const upto: Record<string, number> = { [this.self]: this.seq };
    if (this.peer) upto[this.peer] = 0;
    for (const m of this.byId.values()) upto[m.from] = Math.max(upto[m.from] ?? 0, m.seq);
    this.applyCleared({ at: Math.max(this.now(), this.lastTs + 1), upto }, false);
    if (this.room.linked) this.sendSync(false);
  }

  /** The text box changed. */
  typingInput(text: string): void {
    this.typing.input(text);
  }

  /** The text box was closed. */
  typingStop(): void {
    this.typing.stop(true);
  }

  /** Waits for the history writes so far (tests). */
  flush(): Promise<void> {
    return this.writes;
  }

  dispose(): void {
    if (this.disposed) return;
    this.typing.stop(true);
    this.disposed = true;
    this.unsubs.forEach((u) => u());
    if (this.typingTimer !== null) this.clock.clearTimeout(this.typingTimer);
    void this.writes.then(() => this.store.close());
    this.events.clear();
  }

  // ---- link ------------------------------------------------------------------------------------

  /** A new link, or none: forget what belonged to the old one. */
  private onLink(): void {
    this.peerHave = null;
    this.peerGot.clear();
    this.inflight = null;
    this.early = [];
    this.syncOwed = false;
    this.setPeerTyping(false);
    if (!this.room.linked) this.typing.stop(false);
    else if (this.loaded) this.sendSync(true);
    this.changed();
  }

  private tick(): void {
    if (!this.loaded || !this.room.linked) return;
    if (!this.peerHave) return this.sendSync(true);
    if (this.syncOwed) this.sendSync(false);
    if (this.inflight && this.clock.now() - this.inflight.at >= ACK_TIMEOUT_MS) this.inflight = null;
    this.pump(); // also picks up a page the link refused
  }

  private wire(msg: Record<string, unknown>): boolean {
    return this.room.send({ t: CHAT_TYPE, ...msg });
  }

  private sendSync(need: boolean): void {
    this.syncOwed = !this.wire({ k: 'sync', self: this.self, have: this.have(), cleared: this.cleared, need });
  }

  private have(): Have {
    const seqs = new Map<string, number[]>();
    for (const m of this.byId.values()) {
      const list = seqs.get(m.from);
      if (list) list.push(m.seq);
      else seqs.set(m.from, [m.seq]);
    }
    const have: Have = {};
    let total = 0;
    for (const [author, list] of seqs) {
      const ranges: [number, number][] = [];
      for (const n of list.sort((a, b) => a - b)) {
        const last = ranges.at(-1);
        if (last && n <= last[1] + 1) last[1] = Math.max(last[1], n);
        else ranges.push([n, n]);
      }
      // Past the bound the older ranges are left out: those messages come again and are dropped by id.
      const kept = ranges.slice(Math.max(0, ranges.length - (MAX_RANGES - total)));
      total += kept.length;
      if (kept.length) have[author] = kept;
    }
    return have;
  }

  private peerHas(m: StoredMessage): boolean {
    return this.peerGot.has(m.id) || Boolean(this.peerHave?.[m.from]?.some(([a, b]) => m.seq >= a && m.seq <= b));
  }

  /** Sends the next page of what the other side lacks, if none is on its way: new messages before history. */
  private pump(): void {
    if (!this.peerHave || this.inflight || !this.room.linked) return;
    const msgs: (ChatMessage & { fresh: boolean })[] = [];
    let chars = 0;
    const all = this.messages();
    const missing = all.filter((m) => !m.delivered && !this.unstored.has(m.id) && !this.peerHas(m));
    for (const m of all) {
      if (missing.length >= PAGE_MESSAGES) break;
      if (m.delivered && !this.peerHas(m)) missing.push(m);
    }
    for (const m of missing) {
      const { delivered, with: _with, ...rest } = m;
      const entry = { ...rest, fresh: !delivered };
      chars += JSON.stringify(entry).length + 1;
      if (msgs.length && chars > PAGE_CHARS) break;
      msgs.push(entry);
      if (msgs.length >= PAGE_MESSAGES) break;
    }
    if (!msgs.length || !this.wire({ k: 'msg', msgs })) return;
    for (const m of msgs) {
      if (this.transmitted.has(m.id)) this.counts.resent++;
      this.transmitted.add(m.id);
    }
    this.inflight = { ids: msgs.map((m) => m.id), at: this.clock.now() };
  }

  private onMessage(raw: RoomEvents['message']): void {
    if ((raw as { t?: unknown }).t !== CHAT_TYPE || this.disposed) return;
    if (!this.loaded) {
      this.early.push(raw);
      if (this.early.length > MAX_EARLY) this.early.shift();
      return;
    }
    const w = parseChatWire(raw);
    if (!w || !this.afford(w.k === 'sync' ? SYNC_COST : MSG_COST + (w.k === 'msg' ? w.msgs.length : 0))) {
      this.counts.rejected++;
      return;
    }
    if (w.k === 'typing') this.setPeerTyping(w.on);
    else if (w.k === 'ack') this.onAck(w.ids);
    else if (w.k === 'sync') this.onSync(w);
    else this.onPage(w);
  }

  private afford(cost: number): boolean {
    const now = this.clock.now();
    this.budget = Math.min(BUDGET, this.budget + ((now - this.budgetAt) / 1000) * BUDGET_PER_SEC);
    this.budgetAt = now;
    if (this.budget < cost) return false;
    this.budget -= cost;
    return true;
  }

  private onSync(w: ChatWire & { k: 'sync' }): void {
    if (this.peer !== w.self) this.sorted = null; // what messages() leaves out may change
    this.peer = w.self;
    this.applyCleared(w.cleared, true);
    this.peerHave = w.have;
    this.peerGot.clear();
    this.inflight = null;
    // Messages of this side's own that they hold need no sending: the acknowledgement was lost.
    const arrived = [...this.byId.values()].filter((m) => !m.delivered && this.peerHas(m));
    this.delivered(arrived);
    // After lost storage writes, never reuse a number they have seen.
    for (const [, last] of w.have[this.self] ?? []) if (last <= MAX_CLAIM) this.seq = Math.max(this.seq, last);
    this.saveMeta();
    if (w.need) this.sendSync(false);
    this.pump();
    this.changed();
  }

  private onPage(w: ChatWire & { k: 'msg' }): void {
    this.counts.rejected += w.rejected;
    const added: StoredMessage[] = [];
    const popups: StoredMessage[] = [];
    for (const { fresh, ...msg } of w.msgs) {
      if (msg.from !== this.self) this.setPeerTyping(false);
      if (isDeleted(msg, this.cleared)) continue;
      if (this.byId.has(msg.id)) {
        this.peerGot.add(msg.id);
        this.counts.duplicates++;
        continue;
      }
      // One of this side's own, lost here: only with the seal that nobody else can make.
      if (msg.from === this.self && msg.seal !== sealOf(this.secret, msg)) {
        this.counts.rejected++;
        continue;
      }
      this.peerGot.add(msg.id);
      const m: StoredMessage = { ...msg, delivered: true };
      this.add(m);
      this.bump(m);
      added.push(m);
      if (fresh && m.from !== this.self) popups.push(m);
    }
    if (w.msgs.length) this.wire({ k: 'ack', ids: w.msgs.map((m) => m.id) });
    if (!added.length) return;
    this.save(added);
    for (const mine of [true, false]) this.trim(mine);
    this.saveMeta();
    popups.forEach((m) => this.events.emit('popup', m));
    this.changed();
  }

  private onAck(ids: string[]): void {
    for (const id of ids) this.peerGot.add(id);
    this.delivered(ids.flatMap((id) => this.byId.get(id) ?? []).filter((m) => !m.delivered));
    if (this.inflight?.ids.every((id) => this.peerGot.has(id))) this.inflight = null;
    this.pump();
    this.changed();
  }

  private delivered(list: StoredMessage[]): void {
    if (!list.length) return;
    const updated = list.map((m) => ({ ...m, delivered: true }));
    for (const m of updated) this.add(m);
    this.counts.acked += updated.filter((m) => m.from === this.self).length;
    this.save(updated);
  }

  // ---- history ---------------------------------------------------------------------------------

  private applyCleared(other: Cleared, byPeer: boolean): void {
    const at = byPeer ? Math.min(other.at, this.now() + DAY_MS) : other.at;
    const newer = at > this.cleared.at;
    const upto = { ...this.cleared.upto };
    for (const [a, n] of Object.entries(other.upto)) {
      if (byPeer && a === this.self && n > Math.max(this.seq, MAX_CLAIM)) continue;
      if (upto[a] !== undefined || Object.keys(upto).length < MAX_AUTHORS) upto[a] = Math.max(upto[a] ?? 0, n);
    }
    this.cleared = { at: Math.max(this.cleared.at, at), upto };
    this.lastTs = Math.max(this.lastTs, this.cleared.at);
    this.seq = Math.max(this.seq, upto[this.self] ?? 0);
    const gone = [...this.byId.values()].filter((m) => isDeleted(m, this.cleared)).map((m) => m.id);
    for (const id of gone) this.byId.delete(id);
    if (gone.length) this.sorted = null;
    this.saveMeta(); // the mark first: a crash before the removal still hides them
    if (gone.length) this.write((s) => s.remove(gone));
    if (newer && (!byPeer || gone.length)) { // a side with nothing to delete need not hear of it
      this.events.emit('cleared', { byPeer });
      this.changed();
    }
  }

  private trim(mine: boolean): void {
    if (this.byId.size <= KEEP + KEEP_SLACK) return;
    const held = [...this.byId.values()].filter((m) => this.isMine(m) === mine);
    if (held.length <= KEEP + KEEP_SLACK) return;
    const gone = held.sort(compareMessages).slice(0, held.length - KEEP).map((m) => m.id);
    for (const id of gone) {
      this.byId.delete(id);
      this.peerGot.delete(id);
    }
    this.sorted = null;
    this.write((s) => s.remove(gone));
  }

  private add(m: StoredMessage): void {
    this.byId.set(m.id, m);
    this.sorted = null;
  }

  private bump(m: ChatMessage): void {
    // A wildly wrong clock on the other side must not drag this side's along.
    if (m.ts <= this.now() + DAY_MS) this.lastTs = Math.max(this.lastTs, m.ts);
    if (m.from === this.self && m.seq <= MAX_CLAIM) this.seq = Math.max(this.seq, m.seq);
  }

  private save(messages: StoredMessage[]): void {
    this.write((s) => s.put(messages));
  }

  private saveMeta(): void {
    const meta = { self: this.self, secret: this.secret, seq: this.seq, lastTs: this.lastTs, cleared: this.cleared, peer: this.peer };
    this.write((s) => s.setMeta(meta));
  }

  private write(fn: (s: ChatStore) => Promise<void>): void {
    this.writes = this.writes.then(async () => {
      try {
        await fn(this.store);
      } catch {
        if (!this.storageFailed) {
          this.storageFailed = true;
          this.changed();
        }
      }
    });
  }

  // ---- typing ----------------------------------------------------------------------------------

  private setPeerTyping(on: boolean): void {
    if (this.typingTimer !== null) this.clock.clearTimeout(this.typingTimer);
    this.typingTimer = on ? this.clock.setTimeout(() => this.setPeerTyping(false), TYPING_EXPIRE_MS) : null;
    if (this.peerTyping === on) return;
    this.peerTyping = on;
    this.changed();
  }

  private changed(): void {
    this.events.emit('change', undefined);
  }
}
