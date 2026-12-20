// The viewer stub (dev only, no playback; T8 adds the real RemoteProvider): fetches the header
// envelope and windows by number through the room, and checks what arrived.
import { listBoxes } from '../media/mp4.ts';
import type { StreamHeader } from '../media/streamHeader.ts';
import type { Room } from '../net/room.ts';
import { HEADER_INDEX, type ReceivedHeader, type WireWindow, decodeHeaderEnvelope, decodeWireWindow } from './wire.ts';

export type ViewerRoom = Pick<Room, 'events' | 'request' | 'cancel'>;

export interface Fetched<T> {
  value: T;
  bytes: number;
  /** From the request to the last byte (the net layer's number). */
  ms: number;
}

/** A request that came back as an error (`reason`: 'peer-error: bad-index', 'link-lost', 'cancelled', ...). */
export class FetchError extends Error {
  override name = 'FetchError';
  readonly reason: string;
  constructor(reason: string) {
    super(`The request failed: ${reason}.`);
    this.reason = reason;
  }
}

export class StubFetcher {
  private readonly room: ViewerRoom;
  private readonly pending = new Map<number, { resolve: (w: { bytes: Uint8Array<ArrayBuffer>; ms: number }) => void; reject: (e: Error) => void }>();
  private readonly offs: (() => void)[];
  header: ReceivedHeader | null = null;

  constructor(room: ViewerRoom) {
    this.room = room;
    this.offs = [
      room.events.on('window', (w) => {
        const p = this.pending.get(w.id);
        this.pending.delete(w.id);
        p?.resolve(w);
      }),
      room.events.on('window-failed', (f) => {
        const p = this.pending.get(f.id);
        this.pending.delete(f.id);
        p?.reject(new FetchError(f.reason));
      }),
    ];
  }

  private fetch(index: number, urgent: boolean): Promise<{ bytes: Uint8Array<ArrayBuffer>; ms: number }> {
    const ids = this.room.request([index], { urgent });
    if (!ids) return Promise.reject(new FetchError('not linked'));
    return new Promise((resolve, reject) => this.pending.set(ids[0], { resolve, reject }));
  }

  /** Asks for the header envelope and checks its stream id. Replaces the stream this fetcher expects. */
  async fetchHeader(): Promise<Fetched<ReceivedHeader>> {
    const got = await this.fetch(HEADER_INDEX, true);
    const value = await decodeHeaderEnvelope(got.bytes);
    this.header = value;
    return { value, bytes: got.bytes.length, ms: got.ms };
  }

  /** Window `index`, decoded and checked to belong to the header's stream (StreamMismatchError otherwise). */
  async fetchWindow(index: number, urgent = false): Promise<Fetched<WireWindow>> {
    if (!this.header) throw new Error('Fetch the header first.');
    const streamId = this.header.streamId;
    const got = await this.fetch(index, urgent);
    const value = decodeWireWindow(got.bytes, { streamId, index });
    return { value, bytes: got.bytes.length, ms: got.ms };
  }

  dispose(): void {
    for (const off of this.offs) off();
    for (const p of this.pending.values()) p.reject(new FetchError('stopped'));
    this.pending.clear();
  }
}

/** Problems with a received window against the header: times off the table, segments that are not moof+mdat. Empty when fine. */
export function checkWindow(header: StreamHeader, w: WireWindow): string[] {
  const out: string[] = [];
  const row = header.windows[w.index];
  if (!row) return [`index ${w.index} is not in the header's table`];
  const start = row.startSec + header.offsetSec;
  const end = start + row.durationSec;
  if (Math.abs(w.window.start - start) > 1e-3) out.push(`start ${w.window.start} != ${start}`);
  if (Math.abs(w.window.end - end) > 1e-3) out.push(`end ${w.window.end} != ${end}`);
  const top = (b: Uint8Array) => {
    try {
      return listBoxes(b).filter((x) => x.depth === 0).map((x) => x.type).join('+');
    } catch (e) {
      return `unparseable (${(e as Error).message})`;
    }
  };
  if (top(w.window.videoSegment) !== 'moof+mdat') out.push(`video segment is ${top(w.window.videoSegment)}`);
  w.window.audioChunks.forEach((c, i) => {
    if (top(c.segment) !== 'moof+mdat') out.push(`audio chunk ${i} is ${top(c.segment)}`);
  });
  return out;
}
