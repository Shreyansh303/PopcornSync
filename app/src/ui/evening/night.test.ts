// The end of the movie, a full disk and failing players, with two whole movie nights on a fake clock.
import { describe, expect, it } from 'vitest';
import type { ChatSession } from '../../chat/session.ts';
import { Emitter } from '../../net/channel.ts';
import { movieFile, nightWorld, playing, position, type Stand } from '../night/world.ts';
import { summaryText } from './EndScreen.tsx';

type World = ReturnType<typeof nightWorld>;
type Page = ReturnType<World['open']>;

const stand = (more: Partial<Stand> = {}): Stand => ({ live: new Set(), media: [], canPlay: true, speed: 10e6, autoplayBlocked: false, tests: 0, ...more });
const viewers = (p: Page) => [...p.stand.live].filter((id) => id.startsWith('viewer')).length;
const session = (p: Page) => p.night.parts().together!.session;

async function evening(a: Stand = stand(), b: Stand = stand()) {
  const w = nightWorld();
  const host = w.open('maker', 0, a);
  const viewer = w.open('joiner', 0, b);
  await w.watching(host, viewer);
  return { w, host, viewer };
}

/** To the last seconds, and through them. */
async function finish(w: World, host: Page, viewer: Page) {
  session(host).seek(590);
  await w.until('there', () => playing(host) && position(host) > 589, 20_000);
  await w.until('ended on both', () => host.s.stage === 'ended' && viewer.s.stage === 'ended', 30_000);
  await w.clock.run(1000);
}

/** A chat with messages the test puts in. */
function fakeChat() {
  const list: { id: string; mine: boolean; delivered: boolean }[] = [];
  const events = new Emitter<{ cleared: { byPeer: boolean }; change: void; popup: never }>();
  const chat = {
    events,
    messages: () => list,
    isMine: (m: { mine: boolean }) => m.mine,
    stats: () => ({ count: list.length }),
    linked: true,
    storageFailed: false,
    dispose: () => {},
  } as unknown as ChatSession;
  return { chat, list, events };
}

describe('the end of the movie', () => {
  it('both reach it together; the viewer’s player is gone and both say only then that it is', async () => {
    const { w, host, viewer } = await evening();
    await w.clock.run(320_000);
    await finish(w, host, viewer);
    expect([host.s.summary, viewer.s.summary]).toEqual([{ together: true, messages: null }, { together: true, messages: null }]);
    expect(viewers(viewer)).toBe(0);
    expect([viewer.s.deleted, host.s.deleted]).toEqual([true, true]);
    expect(host.night.parts().video).toBeNull();
    expect([host.s.canWatchAgain, viewer.s.canWatchAgain]).toEqual([true, false]);
    expect(summaryText(host.s)).toBe('You watched it together, 10 min.');
  });

  it('nothing is called deleted while the player is still closing, or when something is left', async () => {
    const { w, host, viewer } = await evening(stand(), stand({ closeMs: 8000 }));
    session(host).seek(595);
    await w.until('ended', () => host.s.stage === 'ended' && viewer.s.stage === 'ended', 30_000);
    await w.clock.run(3000);
    expect([viewer.s.deleted, host.s.deleted]).toEqual([false, false]);
    await w.clock.run(8000);
    expect([viewer.s.deleted, host.s.deleted]).toEqual([true, true]);

    const left = await evening(stand(), stand({ clean: false }));
    await finish(left.w, left.host, left.viewer);
    expect([left.viewer.s.deleted, left.host.s.deleted]).toEqual([false, false]);
  });

  it('“together” is not said of an evening skipped to its end', async () => {
    const { w, host, viewer } = await evening();
    await finish(w, host, viewer);
    expect(viewer.s.summary).toEqual({ together: false, messages: null });
    expect(summaryText(viewer.s)).toBe('The movie has ended. It runs 10 min.');
  });

  it('counts the messages since Start, and says nothing of them once the history was deleted', async () => {
    const chat = fakeChat();
    chat.list.push({ id: 'old', mine: false, delivered: true });
    const w = nightWorld();
    const host = w.open('maker', 0, stand({ chat: chat.chat }));
    const viewer = w.open('joiner');
    await w.watching(host, viewer);
    chat.list.push({ id: 'theirs', mine: false, delivered: true }, { id: 'mine', mine: true, delivered: true }, { id: 'unsent', mine: true, delivered: false });
    await w.clock.run(320_000);
    await finish(w, host, viewer);
    expect(viewer.s.summary).toEqual({ together: true, messages: 2 });
    expect(summaryText(viewer.s)).toBe('You watched it together, 10 min, and sent each other 2 messages.');

    host.night.watchAgain();
    await w.until('again', () => playing(host) && playing(viewer), 30_000);
    chat.events.emit('cleared', { byPeer: true });
    await finish(w, host, viewer);
    expect(viewer.s.summary!.messages).toBeNull();
  });

  it('“Watch again” starts both from the beginning, and the next end is as good as the first', async () => {
    const { w, host, viewer } = await evening();
    await finish(w, host, viewer);
    host.night.watchAgain();
    host.night.watchAgain(); // twice
    await w.until('playing again', () => playing(host) && playing(viewer), 30_000);
    expect(position(host)).toBeLessThan(10);
    expect(position(viewer)).toBeLessThan(10);
    expect([host.s.deleted, viewer.s.deleted, host.s.summary]).toEqual([false, false, null]);
    await finish(w, host, viewer);
    expect([viewer.s.deleted, host.s.deleted]).toEqual([true, true]);
  });

  it('“Pick another movie” goes to the lobby on both, and the next movie plays', async () => {
    const { w, host, viewer } = await evening();
    await finish(w, host, viewer);
    host.night.leaveEnd();
    await w.until('lobby', () => host.s.stage === 'lobby' && viewer.s.stage === 'lobby');
    expect(viewer.s.ready.you).toBe(false);
    await host.night.open(movieFile('Next.One.mkv', 2000));
    await w.until('next', () => viewer.s.movie?.title === 'Next One' && viewer.s.canPlay.you === true);
    viewer.night.setReady(true);
    await w.until('ready', () => host.s.start.allowed);
    host.night.start();
    await w.until('playing', () => playing(host) && playing(viewer), 30_000);
    expect(position(viewer)).toBeLessThan(10);
  });

  it.each([0, 5, 60])('both pressing at once (%i ms apart) lands both in the same place', async (apart) => {
    for (const viewerFirst of [false, true]) {
      const { w, host, viewer } = await evening();
      await finish(w, host, viewer);
      const press = [() => host.night.watchAgain(), () => viewer.night.leaveEnd()];
      if (viewerFirst) press.reverse();
      press[0]!();
      await w.clock.run(apart);
      press[1]!();
      await w.clock.run(8000);
      expect(host.s.stage).toBe(viewer.s.stage);
      if (host.s.stage === 'watching') await w.until('both playing', () => playing(host) && playing(viewer), 20_000);
      else expect([host.s.stage, host.night.parts().video, viewer.night.parts().video]).toEqual(['lobby', null, null]);
    }
  });

  it('a late press from the end screen never takes back what was chosen since', async () => {
    const { w, host, viewer } = await evening();
    await finish(w, host, viewer);
    host.night.leaveEnd();
    await w.until('lobby', () => viewer.s.stage === 'lobby');
    await host.night.open(movieFile('Next.mkv', 2000));
    await w.until('next', () => viewer.s.movie?.title === 'Next');
    viewer.night.leaveEnd();
    await w.clock.run(1000);
    expect([host.s.movie?.title, viewer.s.movie?.title]).toEqual(['Next', 'Next']);
  });

  it('a viewer who reloads on the end screen is back on it, and it is checked again', async () => {
    const { w, host, viewer } = await evening();
    await w.clock.run(320_000);
    await finish(w, host, viewer);
    viewer.close();
    await w.clock.run(2000);
    const again = w.open('joiner');
    await w.until('end again', () => again.s.stage === 'ended' && again.s.deleted && host.s.deleted, 60_000);
    expect(again.s.summary).toEqual({ together: true, messages: null });
    expect(again.stand.live.size).toBe(0);
    expect(host.s.stage).toBe('ended');
  });

  it('a host who reloads on the end screen keeps both there; the next movie still works', async () => {
    const { w, host, viewer } = await evening();
    await finish(w, host, viewer);
    host.close();
    await w.clock.run(2000);
    const again = w.open('maker');
    await w.until('end again', () => again.s.synced && again.s.stage === 'ended' && again.s.deleted, 60_000);
    await w.clock.run(5000);
    expect([again.s.stage, viewer.s.stage, again.s.needFile, again.s.canWatchAgain]).toEqual(['ended', 'ended', null, false]);
    again.night.leaveEnd();
    await w.until('lobby', () => viewer.s.stage === 'lobby' && again.s.stage === 'lobby' && again.s.movie === null);
  });
});

describe('a full disk on the viewer’s laptop', () => {
  const short = { need: 225e6, free: 14e6 };
  const full = async () => {
    const disk = { short, retries: 0 } as NonNullable<Stand['disk']>;
    const t = await evening(stand(), stand({ disk }));
    await t.w.clock.run(3000);
    disk.fill!();
    await t.w.until('both held', () => !playing(t.host) && !playing(t.viewer) && t.host.s.theirFull, 10_000);
    return { ...t, disk };
  };

  it('pauses both, tells both, and does not try again by itself', async () => {
    const { w, host, viewer, disk } = await full();
    expect(viewer.s.full).toEqual(short);
    const at = position(host);
    session(host).play(); // and the host's Space does not get past it
    session(host).togglePlay();
    session(host).togglePlay();
    await w.clock.run(120_000);
    expect([playing(host), playing(viewer), disk.retries]).toEqual([false, false, 0]);
    expect(Math.abs(position(host) - at)).toBeLessThan(2);
  });

  it('“Try again” with no room keeps the numbers; with room, both go on', async () => {
    const { w, host, viewer, disk } = await full();
    disk.short = { need: 225e6, free: 90e6 };
    viewer.night.retryStorage();
    viewer.night.retryStorage(); // a second press while looking does nothing
    await w.clock.run(3000);
    expect([disk.retries, viewer.s.full, viewer.s.retrying, playing(host)]).toEqual([1, { need: 225e6, free: 90e6 }, false, false]);
    disk.short = null;
    viewer.night.retryStorage();
    await w.until('both go on', () => playing(host) && playing(viewer), 20_000);
    expect([viewer.s.full, host.s.theirFull]).toEqual([null, false]);
  });

  it('is over for the host when the viewer reloads or goes back to the lobby', async () => {
    const one = await full();
    one.viewer.night.backToLobby();
    await one.w.until('cleared', () => one.host.s.stage === 'lobby' && !one.host.s.theirFull);

    const two = await full();
    two.viewer.close();
    await two.w.clock.run(2000);
    const again = two.w.open('joiner');
    await two.w.until('back and going', () => !two.host.s.theirFull && playing(two.host) && playing(again), 60_000);
  });
});

describe('a player that keeps failing', () => {
  it('the viewer’s gives the page up after five tries, not before', async () => {
    const w = nightWorld();
    const host = w.open('maker');
    const viewer = w.open('joiner', 0, stand({ noViewer: true }));
    await w.ready(host, viewer);
    viewer.night.start();
    await w.until('five', () => (viewer.stand.failed?.length ?? 0) >= 5, 60_000);
    expect(viewer.stand.failed!.slice(0, 5)).toEqual([false, false, false, false, true]);
  });

  it('the host’s, after three files in a row', async () => {
    const { w, host } = await evening();
    for (let i = 0; i < 3; i++) {
      host.stand.fail!();
      await w.clock.run(500);
      if (i < 2) await host.night.open(movieFile());
      await w.clock.run(500);
    }
    expect(host.stand.failed).toEqual([false, false, true]);
  });
});
