import { afterEach, describe, expect, it } from 'vitest';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { FakeBrowser, type FakeTab } from '../net/fakeTabs.ts';
import { generateKey } from './key.ts';
import { RoomSession, type SessionState } from './session.ts';

const sessions: RoomSession[] = [];
afterEach(async () => {
  await Promise.all(sessions.splice(0).map((s) => s.leave()));
});

function setup() {
  const hub = new FakeSignalingHub();
  const open = (tab: FakeTab = new FakeBrowser().openTab()) => {
    const s = new RoomSession({ signaling: hub.factory, relayUrls: ['wss://relay.example'], tabs: tab.tabs });
    sessions.push(s);
    return s;
  };
  return { hub, open };
}

async function until(session: RoomSession, ok: (s: SessionState) => boolean): Promise<SessionState> {
  const end = Date.now() + 8000;
  while (!ok(session.getState())) {
    if (Date.now() > end) throw new Error(`state stayed ${JSON.stringify({ ...session.getState(), key: '' })}`);
    await new Promise((r) => setTimeout(r, 10));
  }
  return session.getState();
}

describe('room session', () => {
  it('joins the maker as host and the other as viewer, once, and they learn each other’s names', async () => {
    const { hub, open } = setup();
    const key = generateKey();
    const [a, b] = [open(), open()];
    let changes = 0;
    a.subscribe(() => changes++);
    a.enter({ key, role: 'maker', name: 'Ann' });
    a.enter({ key, role: 'maker', name: 'Ann' }); // StrictMode runs effects twice
    b.enter({ key, role: 'joiner', name: 'Bo' });
    expect(await until(a, (s) => s.present)).toMatchObject({ phase: 'connected', peerName: 'Bo', key });
    expect(await until(b, (s) => s.present)).toMatchObject({ phase: 'connected', peerName: 'Ann' });
    expect(a.current()).toMatchObject({ role: 'host' });
    expect(b.current()).toMatchObject({ role: 'viewer', roomName: a.current()!.roomName });
    expect(hub.configs).toHaveLength(2);
    expect(hub.configs[0].roomName).not.toContain(key);
    expect(hub.memberCount).toBe(2);
    expect(changes).toBeGreaterThan(0);
  });

  it('keeps the other’s name after they leave, and starts counting the time alone', async () => {
    const { open } = setup();
    const key = generateKey();
    const [a, b] = [open(), open()];
    a.enter({ key, role: 'maker', name: 'Ann' });
    b.enter({ key, role: 'joiner', name: 'Bo' });
    const together = await until(a, (s) => s.present);
    await new Promise((r) => setTimeout(r, 30));
    await b.leave();
    const after = await until(a, (s) => !s.present);
    expect(after.peerName).toBe('Bo');
    expect(after.aloneSince).toBeGreaterThan(together.aloneSince);
    expect(b.getState().phase).toBe('idle');
  });

  it('renames by joining again', async () => {
    const { open } = setup();
    const key = generateKey();
    const [a, b] = [open(), open()];
    a.enter({ key, role: 'maker', name: 'Ann' });
    b.enter({ key, role: 'joiner', name: 'Bo' });
    await until(a, (s) => s.present);
    b.rename('  Bobby ');
    expect(await until(a, (s) => s.present && s.peerName === 'Bobby')).toBeTruthy();
  });

  it('leaves the old room when it enters another', async () => {
    const { open } = setup();
    const key = generateKey();
    const [a, b] = [open(), open()];
    a.enter({ key, role: 'maker', name: 'Ann' });
    b.enter({ key, role: 'joiner', name: 'Bo' });
    await until(b, (s) => s.present);
    const next = generateKey();
    a.enter({ key: next, role: 'maker', name: 'Ann' });
    expect(await until(b, (s) => !s.present)).toMatchObject({ phase: 'waiting' });
    expect(await until(a, (s) => s.key === next)).toMatchObject({ present: false, peerName: '' });
  });

  it('gives the room to the tab that asks for it, and back', async () => {
    const { open } = setup();
    const browser = new FakeBrowser();
    const key = generateKey();
    const [first, second] = [open(browser.openTab()), open(browser.openTab())];
    first.enter({ key, role: 'maker', name: 'Ann' });
    await until(first, (s) => s.phase === 'waiting');
    second.enter({ key, role: 'maker', name: 'Ann' });
    await until(second, (s) => s.phase === 'elsewhere');
    second.useThisTab();
    second.useThisTab(); // a double click
    await until(second, (s) => s.phase === 'waiting');
    await until(first, (s) => s.phase === 'taken-over');
    first.useThisTab();
    await until(first, (s) => s.phase === 'waiting');
    await until(second, (s) => s.phase === 'taken-over');
  });

  it('asks again for the next room, even when the one taken back was free', async () => {
    const { open } = setup();
    const browser = new FakeBrowser();
    const [key, next] = [generateKey(), generateKey()];
    const [first, second, third] = [open(browser.openTab()), open(browser.openTab()), open(browser.openTab())];
    first.enter({ key, role: 'maker', name: 'Ann' });
    await until(first, (s) => s.phase === 'waiting');
    second.enter({ key, role: 'maker', name: 'Ann' });
    await until(second, (s) => s.phase === 'elsewhere');
    second.useThisTab();
    await until(first, (s) => s.phase === 'taken-over');
    await second.leave();
    first.useThisTab();
    await until(first, (s) => s.phase === 'waiting');
    third.enter({ key: next, role: 'maker', name: 'Ann' });
    await until(third, (s) => s.phase === 'waiting');
    first.enter({ key: next, role: 'maker', name: 'Ann' });
    await until(first, (s) => s.key === next && s.phase === 'elsewhere');
    await new Promise((r) => setTimeout(r, 50));
    expect(first.getState().phase).toBe('elsewhere');
    expect(third.getState().phase).toBe('waiting');
  });
});
