// The host's side of streaming: answers the viewer's requests on the room with the header envelope
// (reserved index HEADER_INDEX) or a wire window, from the LocalProvider the host's own player uses,
// so both share its production queue and cache. See app/README.md, "Streaming".
import type { Room } from '../net/room.ts';
import type { ProviderStats } from './localProvider.ts';
import { type WindowProvider, StreamError, isAbort } from './provider.ts';
import { HEADER_INDEX, encodeHeaderEnvelope, encodeWireWindow } from './wire.ts';

/** The slice of Room the streamer needs. */
export type HostRoom = Pick<Room, 'events' | 'supply' | 'failRequest'>;

export interface StreamerStats {
  windowsServed: number;
  headersServed: number;
  bytesServed: number;
  /** Requests answered with an error (bad index, unreadable file, production failure, ...). */
  requestErrors: number;
  /** Requests the viewer cancelled (or that a link-lost voided) while they were being answered. */
  cancelled: number;
  /** Requests being answered now. */
  answering: number;
  lastError: string | null;
  /** The provider's numbers (cache hits, production rate, queue length), when it has any. */
  provider: ProviderStats | null;
}

export class HostStreamer {
  private readonly room: HostRoom;
  private readonly provider: WindowProvider & { stats?: () => ProviderStats };
  private readonly active = new Map<string, { req: { id: number; index: number; urgent: boolean; link: number }; ac: AbortController }>();
  private readonly offs: (() => void)[] = [];
  private stopped = false;
  private n = { windowsServed: 0, headersServed: 0, bytesServed: 0, requestErrors: 0, cancelled: 0 };
  private lastError: string | null = null;

  constructor(room: HostRoom, provider: WindowProvider & { stats?: () => ProviderStats }) {
    this.room = room;
    this.provider = provider;
    this.offs.push(
      room.events.on('request', (r) => void this.answer(r)),
      room.events.on('cancelled', (c) => {
        for (const a of this.active.values()) {
          if (a.req.link === c.link && (c.all || c.ids.includes(a.req.id))) a.ac.abort();
        }
      }),
    );
    // Nothing to do on 'link-restored': the cache and everything produced are kept, and the new link's
    // requests are answered like any other. The old link's requests were voided by its 'cancelled'.
  }

  private async answer(r: { id: number; index: number; urgent: boolean; link: number }): Promise<void> {
    if (this.stopped) {
      this.room.failRequest(r, 'closed', 'The host stopped streaming.');
      return;
    }
    const key = `${r.link}:${r.id}`;
    const ac = new AbortController();
    this.active.set(key, { req: r, ac });
    try {
      const info = await this.provider.header();
      let bytes: Uint8Array<ArrayBuffer>;
      if (r.index === HEADER_INDEX) {
        bytes = encodeHeaderEnvelope(info.streamId, info.encoded);
      } else {
        const w = await this.provider.get(r.index, { urgent: r.urgent, signal: ac.signal });
        bytes = encodeWireWindow(r.index, info.streamId, w);
      }
      if (ac.signal.aborted) {
        if (!this.stopped) this.n.cancelled++; // stop() already answered it
        return;
      }
      if (this.room.supply(r, bytes)) {
        if (r.index === HEADER_INDEX) this.n.headersServed++;
        else this.n.windowsServed++;
        this.n.bytesServed += bytes.length;
      } else {
        this.n.cancelled++;
      }
    } catch (e) {
      if (isAbort(e)) {
        if (!this.stopped) this.n.cancelled++; // stop() already answered it
        return;
      }
      const se = e instanceof StreamError ? e : new StreamError('production-failed', (e as Error)?.message ?? String(e));
      this.n.requestErrors++;
      this.lastError = `${se.code}: ${se.message}`;
      this.room.failRequest(r, se.code, se.message);
    } finally {
      this.active.delete(key);
    }
  }

  stats(): StreamerStats {
    return { ...this.n, answering: this.active.size, lastError: this.lastError, provider: this.provider.stats?.() ?? null };
  }

  /**
   * Stops answering. Every request being answered gets the error 'closed' at once (the viewer is never
   * left waiting) and its production is dropped if it has not started. Requests arriving later go
   * unanswered until another streamer serves the room. The provider stays open (the host's player uses it).
   */
  stop(): void {
    if (this.stopped) return;
    this.stopped = true;
    for (const off of this.offs) off();
    for (const a of this.active.values()) {
      this.room.failRequest(a.req, 'closed', 'The host stopped streaming this movie.');
      a.ac.abort();
    }
  }
}
