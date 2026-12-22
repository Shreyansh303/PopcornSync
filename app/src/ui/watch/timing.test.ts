import { describe, expect, it } from 'vitest';
import { POPUP_FADE_MS, popupMs, PopupLane, type Popup } from '../../chat/popups.ts';
import { MERGE_MS, NoteBoard } from '../../subs/notes.ts';
import { SyncSession } from '../../sync/session.ts';
import { FakeClock } from '../../net/fakeClock.ts';
import { AutoHide, countdown, DETAIL_MS, Grace, HIDE_MS, NOTE_FADE_MS, NOTE_MS, NoteSlot, TROUBLE_GRACE_MS, type ShownNote } from './timing.ts';

describe('the controls hide', () => {
  const make = () => {
    const clock = new FakeClock();
    const seen: boolean[] = [];
    const hide = new AutoHide(clock, (v) => seen.push(v));
    return { clock, hide, seen };
  };

  it('3 s after the last move or key', async () => {
    const { clock, hide, seen } = make();
    await clock.advance(HIDE_MS - 1);
    hide.activity();
    await clock.advance(HIDE_MS - 1);
    expect(hide.visible).toBe(true);
    await clock.advance(1);
    expect(seen).toEqual([false]);
    hide.activity();
    expect(seen).toEqual([false, true]);
  });

  it('not while anything holds them, and 3 s after the last hold goes', async () => {
    const { clock, hide } = make();
    hide.hold('paused', true);
    hide.hold('pointer', true);
    await clock.advance(60_000);
    expect(hide.visible).toBe(true);
    hide.hold('paused', false);
    await clock.advance(60_000);
    expect(hide.visible).toBe(true);
    hide.hold('pointer', false);
    await clock.advance(HIDE_MS - 1);
    expect(hide.visible).toBe(true);
    await clock.advance(1);
    expect(hide.visible).toBe(false);
  });

  it('a hold brings them back', async () => {
    const { clock, hide } = make();
    await clock.advance(HIDE_MS);
    hide.hold('paused', true);
    expect(hide.visible).toBe(true);
  });
});

describe('notes', () => {
  const note = (key: string, what = key) => ({ key, who: null, what });

  it('stay 2.5 s, fade 400 ms, and a new one or an update starts again', async () => {
    const clock = new FakeClock();
    let shown: ShownNote | null = null;
    const slot = new NoteSlot(clock, (n) => (shown = n));
    const now = () => shown as ShownNote | null;
    slot.show(note('sync1', 'paused'));
    await clock.advance(NOTE_MS - 1);
    slot.show(note('sync1', 'paused, just after you pressed play'));
    await clock.advance(NOTE_MS - 1);
    expect(now()).toMatchObject({ what: 'paused, just after you pressed play', fading: false });
    await clock.advance(1);
    expect(now()!.fading).toBe(true);
    await clock.advance(NOTE_FADE_MS);
    expect(now()).toBeNull();
  });

  it('subtitle steps merge within 1.5 s and go when they add up to nothing', async () => {
    const clock = new FakeClock();
    let shown: ShownNote | null = null;
    const slot = new NoteSlot(clock, (n) => (shown = n));
    const now = () => shown as ShownNote | null;
    const board = new NoteBoard(clock, () => 'Alex', (n) => (n ? slot.show(note(`subs${n.id}`, n.text)) : slot.drop('subs')));
    board.add({ who: 'peer', kind: 'timing', ms: 100 });
    await clock.advance(MERGE_MS);
    board.add({ who: 'peer', kind: 'timing', ms: 100 });
    expect(now()!.what).toBe('Alex moved subtitles 0.2 s later');
    await clock.advance(100);
    board.add({ who: 'peer', kind: 'timing', ms: -200 });
    expect(now()).toBeNull();
    // At its time it fades; the board's own end does not cut the fade short.
    board.add({ who: 'you', kind: 'reset' });
    await clock.advance(NOTE_MS);
    expect(now()!.fading).toBe(true);
    board.dispose();
  });

  it('jumps by one person within 1.5 s merge into one note; another within 1 s is "just after"', async () => {
    const clock = new FakeClock();
    const session = new SyncSession({
      role: 'host', clock, send: () => true,
      player: { position: () => 100, waiting: false, play() {}, pause() {}, seek() {}, setRate() {}, onWaitingChange: () => () => {}, duration: () => 600 },
    });
    const notes: string[] = [];
    session.events.on('note', (n) => notes.push(n.type === 'action' ? `${n.id} ${n.merged}` : n.type));
    session.seek(90);
    await clock.advance(1400);
    session.seek(80);
    await clock.advance(1600);
    session.seek(70);
    expect(notes).toEqual(['1 false', '1 true', '2 false']);
    session.dispose();
  });
});

describe('cards', () => {
  it('nothing for trouble as short as a reload', () => {
    const g = new Grace();
    expect(g.update(true, 1000)).toBe(false);
    expect(g.update(true, 1000 + TROUBLE_GRACE_MS - 1)).toBe(false);
    expect(g.update(true, 1000 + TROUBLE_GRACE_MS)).toBe(true);
    expect(g.update(false, 20_000)).toBe(false);
    // A break starts the wait again.
    expect(g.update(true, 20_001)).toBe(false);
  });

  it('counts down 2, 1 and never 0', () => {
    expect([2000, 1001, 1000, 1, 0, -50].map((left) => countdown(left, 0))).toEqual([2, 2, 1, 1, 1, 1]);
  });

  it('catching up: a card only after 0.8 s, its reason after 10 s', async () => {
    const clock = new FakeClock();
    let waiting = false;
    let changed = (_: boolean) => {};
    const session = new SyncSession({
      role: 'host', clock, send: () => true,
      player: { position: () => 100, get waiting() { return waiting; }, play() {}, pause() {}, seek() {}, setRate() {}, onWaitingChange: (fn) => ((changed = fn), () => {}), duration: () => 600 },
    });
    session.play();
    await clock.advance(2000);
    waiting = true;
    changed(true);
    await clock.advance(700);
    expect(session.view.phase).toBe('playing');
    await clock.advance(200);
    expect(session.view.phase).toBe('catching-up');
    expect(session.sharedNow() - session.view.heldSince!).toBeLessThan(DETAIL_MS);
    await clock.advance(DETAIL_MS);
    expect(session.sharedNow() - session.view.heldSince!).toBeGreaterThanOrEqual(DETAIL_MS);
    session.dispose();
  });

  it('chat pop-ups last 5 s and 60 ms a character, at most 12 s, then fade', async () => {
    const clock = new FakeClock();
    let list: Popup[] = [];
    const lane = new PopupLane(clock, (l) => (list = l));
    expect([popupMs('hi'), popupMs('x'.repeat(500))]).toEqual([5120, 12_000]);
    lane.add('a', 'hi');
    await clock.advance(5120);
    expect(list).toEqual([{ id: 'a', fading: true }]);
    await clock.advance(POPUP_FADE_MS);
    expect(list).toEqual([]);
  });
});
