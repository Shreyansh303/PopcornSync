import { describe, expect, it } from 'vitest';
import type { SyncNote } from '../../sync/notes.ts';
import { aheadText, connectionState, linesInBar, mbps, mergeRanges, PEER_FRESH_MS, pictureIn, split, syncNote, troubleOf, type Seats } from './model.ts';

const seats: Seats = { me: 'a', them: 'b', name: 'Alex', you: 'You' };
const action = (more: Partial<Extract<SyncNote, { type: 'action' }>>): SyncNote =>
  ({ type: 'action', id: 3, kind: 'pause', who: 'them', at: 4323, merged: false, justAfter: null, ...more });

describe('trouble', () => {
  const at = { linked: true, phase: 'playing' as const, solo: false, peerAgeMs: 500 };
  it('names what is wrong', () => {
    expect(troubleOf(at)).toBeNull();
    expect(troubleOf({ ...at, linked: false, phase: 'reconnecting' })).toBe('reconnecting');
    expect(troubleOf({ ...at, linked: false, phase: 'dropped-out' })).toBe('lost');
    // Linked, and their player is not there: loading, failed or stopped.
    expect(troubleOf({ ...at, peerAgeMs: null, phase: 'paused' })).toBe('friend');
    expect(troubleOf({ ...at, peerAgeMs: PEER_FRESH_MS + 1 })).toBe('friend');
    expect(troubleOf({ ...at, phase: 'dropped-out' })).toBe('friend');
    expect(troubleOf({ ...at, linked: false, solo: true, peerAgeMs: null })).toBeNull();
  });
});

describe('notes in words', () => {
  it('puts the name on its ticket', () => {
    expect(syncNote(action({}), seats)).toMatchObject({ key: 'sync3', who: { seat: 'b', name: 'Alex' }, what: 'paused at 1:12:03', icon: 'pause' });
    expect(syncNote(action({ kind: 'seek', who: 'you', at: 3760, from: 4323 }), seats)).toMatchObject({ who: { seat: 'a', name: 'You' }, what: 'jumped back to 1:02:40', aside: 'from 1:12:03', icon: 'back' });
    expect(syncNote(action({ kind: 'seek', merged: true, at: 70, from: 100 }), seats)).toMatchObject({ what: 'jumped back 30 s' });
    expect(syncNote(action({ justAfter: { kind: 'play', who: 'you' } }), seats)!.what).toBe('paused, just after you pressed play');
  });

  it('says nothing for the movie starting, but does for play later', () => {
    expect(syncNote(action({ kind: 'play', at: 0 }), seats)).toBeNull();
    expect(syncNote(action({ kind: 'play', at: 12 }), seats)!.what).toBe('pressed play');
  });

  it('leaves a sentence with no name whole', () => {
    expect(split('x', 'Alexandra is here', seats)).toEqual({ key: 'x', who: null, what: 'Alexandra is here' });
  });
});

describe('the picture', () => {
  it('is letterboxed to its own shape', () => {
    expect(pictureIn(1440, 900, 2.4)).toEqual({ left: 0, top: 150, width: 1440, height: 600 });
    expect(pictureIn(1000, 500, 4 / 3)).toMatchObject({ top: 0, height: 500, width: 500 * (4 / 3) });
    expect(pictureIn(1600, 900, 0).height).toBe(900);
  });

  it('merges what is held into stretches', () => {
    expect(mergeRanges([[8, 12], [0, 4], [4, 8], [20, 24]])).toEqual([[0, 12], [20, 24]]);
  });
});

describe('the chat in the bar under the picture', () => {
  it('has room for a few lines under a wide movie, fewer in a smaller window', () => {
    expect(linesInBar(149)).toEqual({ lines: 5, writing: 3 });
    expect(linesInBar(110)).toEqual({ lines: 3, writing: 2 });
    expect(linesInBar(92)).toEqual({ lines: 2, writing: 1 });
  });
  it('still takes one line in a thin bar, or the box alone', () => {
    expect(linesInBar(45)).toEqual({ lines: 1, writing: 0 });
  });
  it('is not used when the movie fills the screen', () => {
    expect(linesInBar(0)).toBeNull();
    expect(linesInBar(39)).toBeNull();
  });
});

describe('the globe in the controls', () => {
  const now = { theirs: false, aheadSec: 200, toEnd: false, bps: 5e6, needBps: 2.4e6 };
  it('says whether the connection is enough', () => {
    expect(connectionState(now)).toBe('plenty');
    expect(connectionState({ ...now, bps: 0 })).toBe('plenty'); // nothing to fetch: what fits is loaded
    expect(connectionState({ ...now, aheadSec: 12 })).toBe('fine');
    expect(connectionState({ ...now, aheadSec: 12, bps: 2e6 })).toBe('short');
    expect(connectionState({ ...now, aheadSec: 45, bps: 2e6 })).toBe('fine');
    expect(connectionState({ ...now, aheadSec: 12, bps: 0, toEnd: true })).toBe('plenty');
    expect(connectionState({ ...now, aheadSec: null, bps: 0 })).toBe('fine'); // an older page does not say
  });
  it('writes the numbers as people read them', () => {
    expect([0, 1.1e6, 2.375e6, 6.4e6].map(mbps)).toEqual(['0', '8.8', '19', '51']);
    expect(aheadText({ ...now, aheadSec: 42.9 })).toBe('42 s');
    expect(aheadText(now)).toBe('3 min 20 s');
    expect(aheadText({ ...now, toEnd: true })).toBe('Up to the end');
    expect(aheadText({ ...now, aheadSec: null })).toBe('–');
  });
});
