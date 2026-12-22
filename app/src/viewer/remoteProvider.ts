// The viewer's WindowProvider: windows from the host over the room.
//
// - header(): asks for HEADER_INDEX, checks the envelope and its stream id (once; tried again after a failure).
// - get(index, { urgent, signal }) / fetch(): one request per window however many ask (de-duplicated);
//   an urgent ask moves a waiting window up (a request already sent is cancelled and sent again urgent,
//   unless the window is coming in already).
//   When every asker has aborted, the request is cancelled.
// - At most `maxOutstanding` requests are on the link at once (the net layer allows 64); the rest wait
//   here, urgent first, then in order.
// - A link that drops fails its requests with 'link-lost' (and drops partial windows); they wait here
//   and are sent again once the link is back. So is a request the host has not answered in
//   `requestTimeoutMs` (a host with no movie open, a lost answer). A slow line is no reason: a window that
//   is coming in, or waits behind others that are, is left alone, or a slow line would never finish one.
// - The host's answers that are errors reject with RemoteError (its code: 'bad-index', 'unreadable',
//   'production-failed', 'closed', ...). A window of another stream rejects with StreamChangedError.
import { type Clock, realClock } from '../net/channel.ts';
import type { Room } from '../net/room.ts';
import type { SinkWindow } from '../media/mseSink.ts';
import { type GetOptions, type StreamInfo, type WindowProvider, abortError } from '../stream/provider.ts';
import { HEADER_INDEX, StreamMismatchError, decodeHeaderEnvelope, decodeWireWindow } from '../stream/wire.ts';

export type ViewerRoom = Pick<Room, 'events' | 'request' | 'cancel' | 'linked'> & Partial<Pick<Room, 'progressOf'>>;

/** The host answered the request with an error. */
export class RemoteError extends Error {
  override name = 'RemoteError';
  readonly code: string;
  readonly index: number;
  constructor(index: number, code: string, message?: string) {
    super(message ?? `The host could not send window ${index}: ${code}.`);
    this.code = code;
    this.index = index;
  }
}

/** The host now streams another movie or another opening of the file: fetch the header again and start over. */
export class StreamChangedError extends Error {
  override name = 'StreamChangedError';
}

export interface Fetched {
  /** The wire window as received (what the cache stores). */
  bytes: Uint8Array<ArrayBuffer>;
  window: SinkWindow;
  /** From the request to the last byte, as the net layer measured it (the last attempt). */
  ms: number;
}

export interface RemoteProviderOptions {
  /** Requests on the link at once (default 32; the net layer's limit is 64). */
  maxOutstanding?: number;
  /** A request with no answer for this long is sent again (default 30 s). */
  requestTimeoutMs?: number;
  /** Corrupt deliveries (hash or length mismatch, ...) are retried this many times (default 3). */
  maxRetries?: number;
  clock?: Clock;
}

export interface RemoteStats {
  requested: number;
  received: number;
  bytesReceived: number;
  /** Requests sent again (link lost, timeout, urgent upgrade, a failed delivery). */
  resent: number;
  cancelled: number;
  errors: number;
  /** On the link now / waiting here to be sent. */
  inFlight: number;
  queued: number;
  lastError: string | null;
}

/** Something of the movie came in this recently: the link is delivering. */
const ARRIVING_MS = 5000;
/** A request of which nothing has come waits behind others for at most this many timeouts. */
const MAX_WAITS = 6;

interface Waiter {
  resolve: (f: Fetched) => void;
  reject: (e: unknown) => void;
  cleanup: () => void;
}

interface Entry {
  index: number;
  urgent: boolean;
  waiters: Set<Waiter>;
  /** Request id on the link, or null while waiting here. */
  id: number | null;
  timer: unknown;
  retries: number;
  /** For the header: resolved separately. */
  seq: number;
}

export class RemoteProvider implements WindowProvider {
  private readonly room: ViewerRoom;
  private readonly clock: Clock;
  private readonly maxOutstanding: number;
  private readonly timeoutMs: number;
  private readonly maxRetries: number;
  private readonly entries = new Map<number, Entry>();
  private readonly byId = new Map<number, Entry>();
  private readonly offs: (() => void)[];
  private info: Promise<StreamInfo> | null = null;
  private streamId: string | null = null;
  private closed = false;
  private seq = 0;
  private n = { requested: 0, received: 0, bytesReceived: 0, resent: 0, cancelled: 0, errors: 0 };
  private lastError: string | null = null;

  constructor(room: ViewerRoom, opts: RemoteProviderOptions = {}) {
    this.room = room;
    this.clock = opts.clock ?? realClock;
    this.maxOutstanding = opts.maxOutstanding ?? 32;
    this.timeoutMs = opts.requestTimeoutMs ?? 30_000;
    this.maxRetries = opts.maxRetries ?? 3;
    this.offs = [
      room.events.on('window', (w) => this.onWindow(w.id, w.bytes, w.ms)),
      room.events.on('window-failed', (f) => this.onFailed(f.id, f.reason)),
      room.events.on('link-restored', () => this.send()),
      room.events.on('peer-connected', () => this.send()),
      room.events.on('status', (s) => {
        if (s === 'connected') this.send();
      }),
    ];
  }

  /** The stream header and id from the host (asked once; asked again after a failure). */
  header(): Promise<StreamInfo> {
    if (this.closed) return Promise.reject(new RemoteError(HEADER_INDEX, 'closed', 'The viewer stopped.'));
    this.info ??= this.ask(HEADER_INDEX, { urgent: true })
      .then(async (f) => {
        const h = await decodeHeaderEnvelope(f.bytes);
        this.streamId = h.streamId;
        return { header: h.header, encoded: h.encoded, streamId: h.streamId };
      })
      .catch((e: unknown) => {
        this.info = null;
        throw e;
      });
    return this.info;
  }

  async get(index: number, opts: GetOptions = {}): Promise<SinkWindow> {
    return (await this.fetch(index, opts)).window;
  }

  /** Window `index` with its wire bytes. Waits for the header first. */
  async fetch(index: number, opts: GetOptions = {}): Promise<Fetched> {
    if (opts.signal?.aborted) throw abortError();
    const info = await this.header();
    if (!Number.isInteger(index) || index < 0 || index >= info.header.windows.length) throw new RemoteError(index, 'bad-index', `Window ${index} is out of range.`);
    return this.ask(index, opts);
  }

  /** Whether window `index` is asked for (on the link or waiting here). */
  pending(index: number): 'on the link' | 'waiting for the link' | null {
    const e = this.entries.get(index);
    return e ? (e.id !== null ? 'on the link' : 'waiting for the link') : null;
  }

  stats(): RemoteStats {
    let inFlight = 0;
    for (const e of this.entries.values()) if (e.id !== null) inFlight++;
    return { ...this.n, inFlight, queued: this.entries.size - inFlight, lastError: this.lastError };
  }

  /** Cancels everything and stops listening. */
  close(): void {
    if (this.closed) return;
    this.closed = true;
    for (const off of this.offs) off();
    const ids: number[] = [];
    for (const e of this.entries.values()) {
      if (e.id !== null) ids.push(e.id);
      this.clearTimer(e);
      for (const w of e.waiters) {
        w.cleanup();
        w.reject(new RemoteError(e.index, 'closed', 'The viewer stopped.'));
      }
    }
    this.entries.clear();
    this.byId.clear();
    if (ids.length) this.room.cancel(ids);
  }

  // ------------------------------------------------------------------------------------------

  private ask(index: number, { urgent = false, signal }: GetOptions): Promise<Fetched> {
    if (this.closed) return Promise.reject(new RemoteError(index, 'closed', 'The viewer stopped.'));
    if (signal?.aborted) return Promise.reject(abortError());
    return new Promise<Fetched>((resolve, reject) => {
      let e = this.entries.get(index);
      if (!e) {
        e = { index, urgent, waiters: new Set(), id: null, timer: null, retries: 0, seq: ++this.seq };
        this.entries.set(index, e);
      } else if (urgent && !e.urgent) {
        e.urgent = true;
        // Asked for as not urgent: ask again, urgent. Unless it is coming in already: that would start it over.
        if (e.id !== null && (this.room.progressOf?.(e.id)?.own ?? null) === null) {
          this.detach(e);
          this.n.resent++;
        }
      }
      const entry = e;
      const onAbort = () => {
        if (!entry.waiters.delete(waiter)) return;
        reject(abortError());
        if (entry.waiters.size === 0) this.drop(entry);
      };
      const waiter: Waiter = { resolve, reject, cleanup: () => signal?.removeEventListener('abort', onAbort) };
      signal?.addEventListener('abort', onAbort, { once: true });
      entry.waiters.add(waiter);
      this.send();
    });
  }

  /** Nobody wants it any more: cancel it. */
  private drop(e: Entry): void {
    this.detach(e);
    this.entries.delete(e.index);
    this.n.cancelled++;
    this.send();
  }

  /** Takes the entry off the link (cancelling its request); it stays here. */
  private detach(e: Entry): void {
    this.clearTimer(e);
    if (e.id === null) return;
    const id = e.id;
    this.byId.delete(id);
    e.id = null;
    this.room.cancel([id]); // its 'window-failed' (cancelled) finds no entry and is ignored
  }

  private clearTimer(e: Entry): void {
    if (e.timer !== null) this.clock.clearTimeout(e.timer);
    e.timer = null;
  }

  /** Sends what waits here, urgent first, while the link takes more. */
  private send(): void {
    if (this.closed || !this.room.linked) return;
    let onLink = 0;
    for (const e of this.entries.values()) if (e.id !== null) onLink++;
    const waiting = [...this.entries.values()].filter((e) => e.id === null).sort((a, b) => Number(b.urgent) - Number(a.urgent) || a.seq - b.seq);
    for (const e of waiting) {
      if (onLink >= this.maxOutstanding) return;
      const ids = this.room.request([e.index], { urgent: e.urgent });
      if (!ids) return; // not linked after all, or the link's own limit
      e.id = ids[0];
      this.byId.set(e.id, e);
      this.n.requested++;
      onLink++;
      this.watch(e, this.clock.now());
    }
  }

  /** Asks again for a request with no answer in `timeoutMs`, unless it is only slow. */
  private watch(e: Entry, askedAt: number): void {
    e.timer = this.clock.setTimeout(() => {
      e.timer = null;
      if (this.entries.get(e.index) !== e || e.id === null) return;
      const p = this.room.progressOf?.(e.id) ?? null;
      const coming = p !== null && p.own !== null && p.own < this.timeoutMs;
      const behindOthers = p !== null && p.own === null && p.any !== null && p.any < ARRIVING_MS && this.clock.now() - askedAt < MAX_WAITS * this.timeoutMs;
      if (coming || behindOthers) {
        this.watch(e, askedAt);
        return;
      }
      this.detach(e);
      this.n.resent++;
      this.lastError = `window ${e.index}: no answer in ${this.timeoutMs} ms, asked again`;
      this.send();
    }, this.timeoutMs);
  }

  private settle(e: Entry, result: { ok: true; f: Fetched } | { ok: false; error: unknown }): void {
    this.clearTimer(e);
    this.entries.delete(e.index);
    const waiters = [...e.waiters];
    e.waiters.clear();
    for (const w of waiters) {
      w.cleanup();
      if (result.ok) w.resolve(result.f);
      else w.reject(result.error);
    }
    this.send();
  }

  private onWindow(id: number, bytes: Uint8Array<ArrayBuffer>, ms: number): void {
    const e = this.byId.get(id);
    if (!e) return;
    this.byId.delete(id);
    e.id = null;
    this.n.received++;
    this.n.bytesReceived += bytes.length;
    if (e.index === HEADER_INDEX) {
      // Decoded (and checked) by header(); the window shape is not used for it.
      this.settle(e, { ok: true, f: { bytes, window: { start: 0, end: 0, videoSegment: bytes, audioChunks: [] }, ms } });
      return;
    }
    try {
      const w = decodeWireWindow(bytes, { streamId: this.streamId ?? '', index: e.index });
      this.settle(e, { ok: true, f: { bytes, window: w.window, ms } });
    } catch (err) {
      this.n.errors++;
      this.lastError = `window ${e.index}: ${(err as Error).message}`;
      this.settle(e, { ok: false, error: err instanceof StreamMismatchError ? new StreamChangedError('The host is streaming another movie (or opened the file again).') : err });
    }
  }

  private onFailed(id: number, reason: string): void {
    const e = this.byId.get(id);
    if (!e) return;
    this.byId.delete(id);
    e.id = null;
    this.clearTimer(e);
    if (reason === 'link-lost') {
      // The partial window was dropped by the net layer; ask again on the next link.
      this.n.resent++;
      this.send();
      return;
    }
    if (reason.startsWith('peer-error: ')) {
      const code = reason.slice('peer-error: '.length);
      this.n.errors++;
      this.lastError = `window ${e.index}: host error ${code}`;
      this.settle(e, { ok: false, error: new RemoteError(e.index, code) });
      return;
    }
    if (reason === 'cancelled') {
      // Cancelled by the room (a link ended) rather than by us: ask again.
      this.n.resent++;
      this.send();
      return;
    }
    // A delivery that failed its checks (hash, length, order, limit): try again a few times.
    if (++e.retries <= this.maxRetries) {
      this.n.resent++;
      this.lastError = `window ${e.index}: ${reason}, asked again`;
      this.send();
      return;
    }
    this.n.errors++;
    this.lastError = `window ${e.index}: ${reason}`;
    this.settle(e, { ok: false, error: new RemoteError(e.index, reason) });
  }
}
