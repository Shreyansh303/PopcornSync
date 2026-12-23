// Two people who each wait in another room: each made one and then opened the other's link, or each opened
// another door. Whoever waits alone also joins, for the rooms this laptop used last, the meeting point of
// that room and this one. Its name and passphrase come from both keys, so whoever turns up there knows both
// rooms and waits in the other one. Then both go by the same rule, without a word: the room whose key sorts
// first is the one, so one of the two moves and the other stays.
//
// One tab of a browser per meeting point (a Web Lock): two tabs of the same person never meet.
import { APP_ID } from '../net/room.ts';
import { chooseRelays } from '../net/relays.ts';
import { realClock, type Clock } from '../net/channel.ts';
import type { Signaling, SignalingFactory } from '../net/signaling.ts';
import type { LockManagerLike } from '../net/tabs.ts';
import { createTrysteroSignaling } from '../net/trysteroSignaling.ts';
import { deriveCrossing } from './key.ts';

/** Alone this long before looking elsewhere: a room both are in links sooner. */
const AFTER_MS = 6000;
/** Rooms looked at, the last used first. */
export const LOOK_AT = 2;
/** The one who stays looks again if the other did not come after all. */
const AGAIN_MS = 25_000;

export interface CrossingOptions {
  /** The key of the room this page waits in. */
  here: string;
  /** Keys of this laptop's other rooms, the last used first. */
  others: readonly string[];
  /** The other person waits in this room, and this side is the one to move. */
  onMove(key: string): void;
  signaling?: SignalingFactory;
  relayUrls?: string[];
  locks?: LockManagerLike | null;
  clock?: Clock;
}

/** Looks until stopped. The stop resolves when the meeting points are left. */
export function watchCrossing(o: CrossingOptions): () => Promise<void> {
  const clock = o.clock ?? realClock;
  const make = o.signaling ?? createTrysteroSignaling;
  const locks = o.locks !== undefined ? o.locks : ((globalThis as { navigator?: { locks?: LockManagerLike } }).navigator?.locks ?? null);
  const relayUrls = o.relayUrls ?? chooseRelays(typeof location === 'undefined' ? '' : location.search).urls;
  const timers = new Set<unknown>();
  const open = new Set<() => Promise<void>>();
  let stopped = false;

  const later = (ms: number, fn: () => void) => {
    const timer = clock.setTimeout(() => {
      timers.delete(timer);
      fn();
    }, ms);
    timers.add(timer);
  };

  const meet = async (other: string): Promise<void> => {
    const names = await deriveCrossing(o.here, other);
    if (stopped) return;
    await locked(locks, `popcornsync.crossing.${names.roomName}`, () => {
      if (stopped) return Promise.resolve();
      return new Promise<void>((done) => {
        const point: Signaling = make({ appId: APP_ID, ...names, relayUrls, controlPriority: false });
        let left: Promise<void> | null = null;
        const leave = () => {
          open.delete(leave);
          left ??= point.leave().catch(() => undefined).then(done);
          return left;
        };
        open.add(leave);
        point.onError(() => undefined); // it tries again by itself
        point.onPeerJoin(() => {
          if (stopped || left) return;
          void leave().then(() => {
            if (stopped) return;
            if (other < o.here) o.onMove(other);
            else later(AGAIN_MS, () => void meet(other));
          });
        });
      });
    });
  };

  later(AFTER_MS, () => {
    for (const other of o.others.filter((k) => k !== o.here).slice(0, LOOK_AT)) void meet(other).catch(() => undefined);
  });

  return async () => {
    stopped = true;
    for (const t of timers) clock.clearTimeout(t);
    timers.clear();
    await Promise.all([...open].map((leave) => leave()));
  };
}

/** Runs fn holding the lock; not at all when another tab has it. */
async function locked(locks: LockManagerLike | null, name: string, fn: () => Promise<void>): Promise<void> {
  if (!locks) return fn();
  await locks.request(name, { ifAvailable: true }, (lock) => (lock === null ? undefined : fn()));
}
