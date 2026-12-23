import { beforeEach, describe, expect, it } from 'vitest';
import { FakeClock } from '../net/fakeClock.ts';
import { Emitter } from '../net/channel.ts';
import type { RoomEvents } from '../net/room.ts';
import { MAX_SDP, parseScreen, type ScreenMsg } from './messages.ts';
import { DEFAULT_QUALITY, type Quality } from './quality.ts';
import { QUALITY_KEY, ScreenSession, type Capture, type ScreenConn } from './session.ts';

const ID = '0123456789abcdef';

describe('messages', () => {
  it('takes good ones, without what does not belong', () => {
    const share = { id: ID, sound: true, surface: 'monitor', size: 1080, fps: 60 };
    expect(parseScreen({ t: 'screen', k: 'state', need: true, share: { ...share, title: 'Bank' } })).toEqual({ k: 'state', need: true, share });
    expect(parseScreen({ t: 'screen', k: 'state', need: false, share: { ...share, surface: 'fridge' } })).toEqual({ k: 'state', need: false, share: { ...share, surface: null } });
    expect(parseScreen({ t: 'screen', k: 'state', need: true, share: null })).toEqual({ k: 'state', need: true, share: null });
    expect(parseScreen({ t: 'screen', k: 'stop', id: ID })).toEqual({ k: 'stop', id: ID });
  });
  it('refuses the rest', () => {
    for (const bad of [
      null, 'x', { t: 'night' }, { t: 'screen' }, { t: 'screen', k: 'state', share: null }, { t: 'screen', k: 'state', need: true }, { t: 'screen', k: 'stop', id: 'x' }, { t: 'screen', k: 'offer', id: ID, n: 1 },
      { t: 'screen', k: 'offer', id: ID, n: 0, sdp: 'v=0' }, { t: 'screen', k: 'offer', id: ID, n: 1, sdp: 'x'.repeat(MAX_SDP + 1) },
      { t: 'screen', k: 'state', need: true, share: { id: ID, sound: true, surface: null, size: 4320, fps: 60 } },
    ]) expect(parseScreen(bad)).toBeNull();
  });
});

/** Two sessions with a line between them. */
class Side {
  readonly events = new Emitter<RoomEvents>();
  linked = true;
  /** The next messages of this side that never arrive. */
  loses = 0;
  other!: Side;
  sent: ScreenMsg[] = [];
  conns: FakeConn[] = [];
  captures: FakeCapture[] = [];
  /** What Chrome's window ends with. */
  pick: () => Promise<Capture> = async () => this.capture();
  store = new Map<string, string | null>();
  private readonly queue: (() => void)[];
  session: ScreenSession;
  constructor(clock: FakeClock, wins: boolean, queue: (() => void)[]) {
    this.queue = queue;
    this.session = new ScreenSession(this, wins, {
      clock,
      store: { get: (k) => this.store.get(k) ?? null, set: (k, v) => void this.store.set(k, v) },
      capture: () => this.pick(),
      connect: () => {
        const c = new FakeConn();
        this.conns.push(c);
        return c;
      },
    }, () => {});
  }
  capture(): FakeCapture {
    const c = new FakeCapture();
    this.captures.push(c);
    return c;
  }
  send(m: { t: string; [k: string]: unknown }): boolean {
    if (!this.linked) return false;
    const msg = parseScreen(m);
    if (!msg) throw new Error(`bad message ${JSON.stringify(m)}`);
    this.sent.push(msg);
    if (this.loses > 0) return this.loses--, true;
    this.queue.push(() => this.other.events.emit('message', JSON.parse(JSON.stringify(m)) as never));
    return true;
  }
  get conn(): FakeConn | undefined {
    return this.conns.at(-1);
  }
  get v() {
    return this.session.view();
  }
}
class FakeCapture implements Capture {
  stream = { made: true };
  sound = true;
  surface = 'monitor' as const;
  stopped = false;
  applied: Quality[] = [];
  ended: (() => void)[] = [];
  apply = async (q: Quality) => void this.applied.push(q);
  onEnded = (fn: () => void) => void this.ended.push(fn);
  stop = () => void (this.stopped = true);
}
class FakeConn implements ScreenConn {
  now = 'new';
  closed = false;
  qualities: Quality[] = [];
  private onS: ((s: unknown) => void) | null = null;
  offer = async () => 'offer';
  answer = async () => {
    this.onS?.({ theirs: true });
    this.now = 'connected';
    return 'answer';
  };
  accept = async () => void (this.now = 'connected');
  setQuality = async (q: Quality) => void this.qualities.push(q);
  onStream = (fn: (s: unknown) => void) => void (this.onS = fn);
  onCandidate = () => {};
  addCandidate = () => {};
  state = () => this.now;
  read = async () => null;
  close = () => {
    this.closed = true;
    this.now = 'closed';
  };
}

describe('sharing a screen', () => {
  let clock: FakeClock;
  let ann: Side;
  let bo: Side;
  let queue: (() => void)[];
  /** Everything on its way arrives, and time passes. */
  const settle = async (ms = 1000) => {
    for (let at = 0; at <= ms; at += 100) {
      for (let i = 0; i < 6; i++) {
        await Promise.resolve();
        for (const go of queue.splice(0)) go();
      }
      await clock.run(100);
    }
  };
  const link = () => [ann, bo].forEach((s) => s.events.emit('peer-connected', {} as never));

  beforeEach(() => {
    clock = new FakeClock();
    queue = [];
    ann = new Side(clock, true, queue);
    bo = new Side(clock, false, queue);
    ann.other = bo;
    bo.other = ann;
    link();
    for (const go of queue.splice(0)) go();
    ann.sent.length = 0;
  });

  it('shows one side’s screen on the other, and ends for both from either', async () => {
    for (const ender of ['ann', 'bo']) {
      expect(await ann.session.start({ size: 1440, fps: 30 })).toBe(true);
      await settle();
      expect(ann.v).toMatchObject({ role: 'sharing', live: true, sound: true, surface: 'monitor' });
      expect(bo.v).toMatchObject({ role: 'watching', live: true, sound: true, quality: { size: 1440, fps: 30 } });
      expect(bo.session.picture()).toEqual({ theirs: true });
      (ender === 'ann' ? ann : bo).session.end();
      await settle();
      expect([ann.v.role, bo.v.role]).toEqual([null, null]);
      expect([ann.v.endedByThem, bo.v.endedByThem]).toEqual([ender === 'bo', ender === 'ann']);
      expect(ann.captures.at(-1)!.stopped && ann.conn!.closed && bo.conn!.closed).toBe(true);
    }
  });

  it('ends when Chrome’s own bar ends it', async () => {
    await ann.session.start();
    await settle();
    ann.captures[0]!.ended.forEach((fn) => fn());
    await settle();
    expect([ann.v.role, bo.v.role]).toEqual([null, null]);
  });

  it('remembers the quality, and changes it while it is on', async () => {
    expect(ann.v.quality).toEqual(DEFAULT_QUALITY);
    await ann.session.start();
    await settle();
    ann.session.setQuality({ size: 720, fps: 30 });
    await settle();
    expect(ann.captures[0]!.applied.at(-1)).toEqual({ size: 720, fps: 30 });
    expect(ann.conn!.qualities.at(-1)).toEqual({ size: 720, fps: 30 });
    expect(ann.conns).toHaveLength(1);
    expect(bo.v.quality).toEqual({ size: 720, fps: 30 });
    expect(JSON.parse(ann.store.get(QUALITY_KEY)!)).toEqual({ size: 720, fps: 30 });
  });

  it('says nothing after Cancel, and what is wrong otherwise', async () => {
    const no = (name: string, message: string) => () => Promise.reject(Object.assign(new Error(message), { name }));
    ann.pick = no('NotAllowedError', 'Permission denied');
    expect(await ann.session.start()).toBe(false);
    expect(ann.v).toMatchObject({ role: null, picking: false, problem: null });
    ann.pick = no('NotAllowedError', 'Permission denied by system');
    await ann.session.start();
    expect(ann.v.problem).toBe('blocked');
    ann.pick = no('NotReadableError', 'Could not start');
    await ann.session.start();
    expect(ann.v.problem).toBe('failed');
    expect(ann.sent).toEqual([]);
  });

  it('shows something else in place of the first, and keeps the first after Cancel', async () => {
    await ann.session.start();
    await settle();
    ann.pick = () => Promise.reject(Object.assign(new Error('Permission denied'), { name: 'NotAllowedError' }));
    await ann.session.start();
    expect(ann.captures[0]!.stopped).toBe(false);
    ann.pick = async () => ann.capture();
    await ann.session.start();
    await settle();
    expect(ann.captures.map((c) => c.stopped)).toEqual([true, false]);
    expect(bo.v).toMatchObject({ role: 'watching', live: true });
    ann.captures[0]!.ended.forEach((fn) => fn());
    expect(ann.v.role).toBe('sharing');
  });

  it('lets the one who made the room win when both start at once', async () => {
    await Promise.all([ann.session.start(), bo.session.start()]);
    await settle();
    expect([ann.v.role, bo.v.role]).toEqual(['sharing', 'watching']);
    expect(bo.captures[0]!.stopped).toBe(true);
    expect(bo.v.live).toBe(true);
  });

  it('drops what was picked when the other’s screen came first', async () => {
    let picked: (c: Capture) => void = () => {};
    ann.pick = () => new Promise((done) => (picked = done));
    const asked = ann.session.start();
    await bo.session.start();
    await settle();
    expect(ann.v.role).toBe('watching');
    picked(ann.capture());
    expect(await asked).toBe(false);
    expect(ann.captures[0]!.stopped).toBe(true);
    expect(ann.v).toMatchObject({ role: 'watching', picking: false });
  });

  it('makes a new connection after a new link, also for a page that was reloaded', async () => {
    await ann.session.start();
    await settle();
    bo.session.dispose();
    const back = new Side(clock, false, queue);
    back.other = ann;
    ann.other = back;
    bo = back;
    link();
    await settle();
    expect(bo.v).toMatchObject({ role: 'watching', live: true });
    expect(ann.conns).toHaveLength(2);
    expect(ann.conns[0]!.closed).toBe(true);
  });

  it('gets through when the first words on a new link are lost', async () => {
    await ann.session.start();
    await settle();
    ann.loses = bo.loses = 1;
    link();
    await settle(3000);
    expect(ann.conns).toHaveLength(2);
    expect(bo.v).toMatchObject({ role: 'watching', live: true });
    // The sharing page is back without its screen, and that word is lost.
    ann.session.dispose();
    const back = new Side(clock, true, queue);
    back.other = bo;
    bo.other = back;
    back.loses = 1;
    back.events.emit('peer-connected', {} as never);
    bo.events.emit('peer-connected', {} as never);
    await settle(3000);
    expect(bo.v).toMatchObject({ role: null, endedByThem: true });
  });

  it('ends on the watching side when the sharing page is gone', async () => {
    await ann.session.start();
    await settle();
    bo.events.emit('peer-left', { reason: 'lost' } as never);
    expect(bo.v.role).toBe('watching');
    bo.events.emit('peer-left', { reason: 'bye' } as never);
    expect(bo.v).toMatchObject({ role: null, endedByThem: true });
  });

  it('replaces a connection that broke on either side, later and later', async () => {
    await ann.session.start();
    await settle();
    bo.conn!.now = 'failed';
    await settle(2000);
    expect(ann.conns).toHaveLength(2);
    expect(bo.v.live).toBe(true);
    ann.conn!.now = 'disconnected';
    await settle(2000);
    expect(ann.conns).toHaveLength(2);
    await settle(5000);
    expect(ann.conns).toHaveLength(3);
    expect([ann.v.live, bo.v.live]).toEqual([true, true]);
  });

  it('tries again when no answer comes, but not in a hurry', async () => {
    await ann.session.start();
    ann.other = { events: new Emitter<RoomEvents>() } as Side;
    await settle(60_000);
    expect(ann.v).toMatchObject({ role: 'sharing', live: false });
    expect(ann.conns.length).toBeGreaterThan(2);
    expect(ann.conns.length).toBeLessThan(7);
  });

  it('stops asking an older page that never answers', async () => {
    ann.other = { events: new Emitter<RoomEvents>() } as Side;
    link();
    await settle(60_000);
    const asked = ann.sent.length;
    expect(asked).toBeGreaterThan(5);
    await settle(20_000);
    expect(ann.sent).toHaveLength(asked);
  });
});
