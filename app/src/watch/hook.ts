// window.popcornSync: the sync stats hook for checks from a script (and T13's long runs).
//
//   popcornSync.stats()          WatchStats: this side's position at shared time `sharedNowMs`, the
//                                expected position, phase, clock offset and error bound, counts of rate
//                                nudges, hard seeks and resyncs, the measured gap to the other side, the
//                                timed seeks.
//   popcornSync.positionAt(ms)   This player's position (movie seconds) at shared time ms. Read the host
//                                page's sharedNowMs, then ask both pages for positionAt(that): the
//                                difference is the gap between the two pages at one shared instant.
//   popcornSync.notes()          The notes shown so far: { atMs (shared), id, text }.
//   popcornSync.view()           The sync view (phase, choices, ...).
//   popcornSync.state()          The shared playback state and its digest ("ep|ver|hash": the same on both
//                                pages once they agree).
//   popcornSync.netLog()         The room's connection log (attempts, retries, relay wakes, links), when
//                                the page passed its room; [] otherwise.
import type { LogEntry } from '../net/log.ts';
import { noteText } from '../sync/notes.ts';
import type { SyncView } from '../sync/session.ts';
import { stateDigest, type PlaybackState } from '../sync/state.ts';
import type { WatchStats, WatchTogether } from './together.ts';

export interface ShownNote {
  atMs: number;
  id: number;
  text: string;
}

export interface SyncHook {
  stats(): WatchStats;
  positionAt(sharedMs: number): number;
  notes(): ShownNote[];
  view(): SyncView;
  state(): PlaybackState & { digest: string };
  netLog(): LogEntry[];
}

declare global {
  interface Window {
    popcornSync?: SyncHook;
  }
}

const MAX_NOTES = 200;

/** Installs window.popcornSync for this page's session; returns the uninstall. peerName() is used in the note texts. */
export function installSyncHook(together: WatchTogether, peerName: () => string, room?: { log: { entries(): readonly LogEntry[] } }): () => void {
  const notes: ShownNote[] = [];
  const off = together.session.events.on('note', (n) => {
    const text = noteText(n, peerName());
    const i = notes.findIndex((x) => x.id === n.id);
    const shown = { atMs: together.session.sharedNow(), id: n.id, text };
    if (i >= 0) notes[i] = shown;
    else notes.push(shown);
    if (notes.length > MAX_NOTES) notes.shift();
  });
  const hook: SyncHook = {
    stats: () => together.stats(),
    positionAt: (ms) => together.positionAt(ms),
    notes: () => notes.map((n) => ({ ...n })),
    view: () => together.session.view,
    state: () => {
      const st = together.session.state;
      return { ...st, hold: st.hold ? { ...st.hold } : null, digest: `${st.ep}|${st.ver}|${stateDigest(st)}` };
    },
    netLog: () => (room ? room.log.entries().map((e) => ({ ...e })) : []),
  };
  if (typeof window !== 'undefined') window.popcornSync = hook;
  return () => {
    off();
    if (typeof window !== 'undefined' && window.popcornSync === hook) delete window.popcornSync;
  };
}
