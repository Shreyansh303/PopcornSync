// The shared playback state and the rule that both laptops use to reach the same one.
//
// The state is { playing, pos at shared time `at`, hold, cd, ver, ep } (the rate is always 1). It is the
// fold of a base snapshot and a log of actions sorted by press time (then a tie-break), so any two sides
// holding the same base and the same set of actions compute the same state, bit for bit, whatever order
// the actions arrived in and however many times. See app/README.md, "Sync".

import type { Role } from '../net/protocol.ts';

/** Why playback is held for both: data not there yet, a seek refetching, or the link is down. */
export type HoldWhy = 'buffering' | 'seek' | 'link';
export interface Hold {
  why: HoldWhy;
  /** The side that asked for the hold (for buffering: the side that is waiting). */
  who: Role;
}

export interface PlaybackState {
  /** What the people chose: playing or paused. A hold stops the movie without changing this. */
  playing: boolean;
  /** Media position in seconds at shared time `at`. */
  pos: number;
  /** Shared-clock milliseconds the position refers to; a playing state starts moving from here. */
  at: number;
  /** Both paused for a reason nobody chose (or for a seek's refetch). */
  hold: Hold | null;
  /** The current start (at `at`) is a countdown resume after a pause nobody chose. */
  cd: boolean;
  /** Base version plus the number of actions folded on top. */
  ver: number;
  /** Resync epoch, set by the host. */
  ep: number;
}

export type ActionKind = 'play' | 'pause' | 'seek' | 'hold' | 'release';

export interface SyncAction {
  /** Actor id: random per session (page), so counters never repeat after a reload. */
  by: string;
  r: Role;
  /** Per-actor counter, from 1. */
  n: number;
  kind: ActionKind;
  /** Shared-clock ms when it was pressed: the order of actions. */
  press: number;
  /** Shared-clock ms when it takes effect (press plus a lead; a countdown for some releases). */
  eff: number;
  /** Made by the sync logic itself (holds, releases), not by a person. */
  sys: boolean;
  /** seek: target, seconds. */
  to?: number;
  /** seek: where it jumped from (for notes only). */
  from?: number;
  /** hold: position to hold at, when the state was running (the holder's own player position). pause: the end of the movie. */
  pos?: number;
  /** hold: reason. */
  why?: HoldWhy;
  /** release: resume with the countdown. */
  cd?: boolean;
}

/** A base the log folds on: everything pressed at or before `since` is in it (or superseded by it). */
export interface Snapshot {
  st: PlaybackState;
  since: number;
}

export const initialState = (): PlaybackState => ({ playing: false, pos: 0, at: 0, hold: null, cd: false, ver: 0, ep: 0 });

/** True when the movie should be moving at shared time t. */
export const isRunning = (s: PlaybackState, t: number): boolean => s.playing && !s.hold && t >= s.at;

/** Where the movie should be at shared time t (seconds). */
export const expectedPosition = (s: PlaybackState, t: number): number => (isRunning(s, t) ? s.pos + (t - s.at) / 1000 : s.pos);

export const actionKey = (a: SyncAction): string => `${a.by}:${a.n}`;

/** Total order: press time, then actor id, then counter. */
export function compareActions(a: SyncAction, b: SyncAction): number {
  if (a.press !== b.press) return a.press < b.press ? -1 : 1;
  if (a.by !== b.by) return a.by < b.by ? -1 : 1;
  return a.n - b.n;
}

/** One action on top of a state. Pure; the version goes up by one whatever the action does. */
export function applyAction(s: PlaybackState, a: SyncAction): PlaybackState {
  const next: PlaybackState = { ...s, ver: s.ver + 1 };
  switch (a.kind) {
    case 'play':
      if (!s.playing) return { ...next, playing: true, at: a.eff, cd: false };
      // Already playing: only a start still to come can move earlier (Space during the countdown).
      if (!s.hold && s.at > a.eff) return { ...next, at: a.eff, cd: false };
      return next;
    case 'pause':
      if (!s.playing) return next;
      // pos: the end of the movie (the host stops both there).
      return { ...next, playing: false, pos: a.pos ?? expectedPosition(s, a.eff), at: a.eff, cd: false };
    case 'seek': {
      const to = Math.max(0, a.to ?? 0);
      // Seeking while playing holds both until both have the new spot (the refetch), then they start together.
      if (s.playing) return { ...next, pos: to, at: a.eff, hold: { why: 'seek', who: a.r }, cd: false };
      return { ...next, pos: to, at: a.eff, cd: false };
    }
    case 'hold': {
      const pos = isRunning(s, a.eff) && a.pos !== undefined ? a.pos : expectedPosition(s, a.eff);
      return { ...next, pos: s.hold ? s.pos : pos, at: a.eff, hold: { why: a.why ?? 'buffering', who: a.r }, cd: false };
    }
    case 'release':
      if (!s.hold) return next;
      return { ...next, hold: null, at: a.eff, cd: s.playing && a.cd === true };
  }
}

export interface FoldResult {
  state: PlaybackState;
  /** The state right after each action (by actionKey), for notes. */
  after: Map<string, PlaybackState>;
  /** The log in fold order. */
  sorted: SyncAction[];
}

export function foldActions(base: Snapshot, log: readonly SyncAction[]): FoldResult {
  const sorted = [...log].sort(compareActions);
  const after = new Map<string, PlaybackState>();
  let state = base.st;
  for (const a of sorted) {
    state = applyAction(state, a);
    after.set(actionKey(a), state);
  }
  return { state, after, sorted };
}

/** A 32-bit FNV-1a hash of the state, to compare the two sides cheaply. */
export function stateDigest(s: PlaybackState): number {
  const text = `${s.playing ? 1 : 0}|${s.pos}|${s.at}|${s.hold ? `${s.hold.why}/${s.hold.who}` : '-'}|${s.cd ? 1 : 0}|${s.ver}|${s.ep}`;
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

export const sameState = (a: PlaybackState, b: PlaybackState): boolean => stateDigest(a) === stateDigest(b) && a.ver === b.ver && a.ep === b.ep;
