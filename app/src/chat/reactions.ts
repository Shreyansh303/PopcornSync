// Emoji reactions over the movie: one `react` extension message each, never kept and never sent again.
// Late is worse than lost here, so there is no acknowledgement.
import { Emitter, realClock, type Clock } from '../net/channel.ts';
import type { ExtensionValidator } from '../net/protocol.ts';
import type { RoomEvents } from '../net/room.ts';

export const REACT_TYPE = 'react' as const;
/** In the order of their keys, 1 to 6. The number goes over the wire. */
export const REACTIONS = ['😂', '😮', '😱', '😭', '❤️', '👏'] as const;
/** A held key gives this many a second. */
const EVERY_MS = 120;
/** What the other side may send in a second before the rest is left out. */
const MOST_PER_SEC = 20;

export function parseReact(m: unknown): number | null {
  const { t, e } = (m ?? {}) as { t?: unknown; e?: unknown };
  return t === REACT_TYPE && Number.isInteger(e) && (e as number) >= 0 && (e as number) < REACTIONS.length ? (e as number) : null;
}

/** Other extension maps plus the reaction, for RoomOptions.extensions. */
export const withReactions = (other: ReadonlyMap<string, ExtensionValidator>): ReadonlyMap<string, ExtensionValidator> => new Map([...other, [REACT_TYPE, (m) => parseReact(m) !== null]]);

export interface ReactRoom {
  readonly events: Emitter<RoomEvents>;
  send(msg: { t: string; [field: string]: unknown }): boolean;
}

export class Reactions {
  readonly events = new Emitter<{ react: { which: number; mine: boolean } }>();
  private readonly room: ReactRoom;
  private readonly clock: Clock;
  private sentAt = -Infinity;
  private came: number[] = [];
  private readonly off: () => void;

  constructor(room: ReactRoom, clock: Clock = realClock) {
    this.room = room;
    this.clock = clock;
    this.off = room.events.on('message', (m) => this.onMessage(m));
  }

  /** Shown here only if it went out: with nobody there it would say something that isn't so. `held`: the key is down. */
  send(which: number, held = false): void {
    const now = this.clock.now();
    if ((held && now - this.sentAt < EVERY_MS) || !this.room.send({ t: REACT_TYPE, e: which })) return;
    this.sentAt = now;
    this.events.emit('react', { which, mine: true });
  }

  dispose(): void {
    this.off();
  }

  private onMessage(m: unknown): void {
    const which = parseReact(m);
    if (which === null) return;
    const now = this.clock.now();
    this.came = this.came.filter((at) => now - at < 1000);
    if (this.came.length >= MOST_PER_SEC) return;
    this.came.push(now);
    this.events.emit('react', { which, mine: false });
  }
}
