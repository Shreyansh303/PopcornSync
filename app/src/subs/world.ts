// For tests: subtitle sessions in whole rooms over the fake signaling hub and fake channels.
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import type { Role } from '../net/protocol.ts';
import { joinRoom, type Room } from '../net/room.ts';
import { withSubs } from './index.ts';
import { SubsSession, type SubsNote } from './session.ts';

export const srt = (...cues: [number, number, string][]) =>
  new TextEncoder().encode(cues.map(([a, b, t], i) => `${i + 1}\n${stamp(a)} --> ${stamp(b)}\n${t}\n`).join('\n'));
const stamp = (s: number) => `${String(Math.floor(s / 3600)).padStart(2, '0')}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s % 60)).padStart(2, '0')},000`;
/** A file of `n` cues, about 40 bytes each. */
export const bigSrt = (n: number, word = 'line') => srt(...Array.from({ length: n }, (_, i): [number, number, string] => [i, i + 1, `${word} ${i}`]));

export function world() {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, latencyMs: 40 });
  const now = () => 1_700_000_000_000 + clock.now();
  const side = (role: Role, session = new SubsSession({ clock, now })) => {
    const room: Room = joinRoom('movie-night', 'correct horse battery staple 42', role, {
      role, signaling: hub.factory, clock, relayUrls: ['wss://relay.example'], extensions: withSubs(new Map()), tabs: null,
      clientId: role === 'host' ? 'aaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbb',
    });
    const notes: SubsNote[] = [];
    session.events.on('note', (n) => notes.push(n));
    session.attach(room);
    return { role, room, subs: session, notes };
  };
  const leave = (s: ReturnType<typeof side>) => {
    s.subs.detach();
    void s.room.leave();
  };
  const linked = async (a: ReturnType<typeof side>, b: ReturnType<typeof side>) => {
    if (!(await clock.until(() => a.room.linked && b.room.linked, 120_000))) throw new Error('not linked');
    await clock.run(1000);
  };
  const cut = async (a: ReturnType<typeof side>, b: ReturnType<typeof side>) => {
    hub.cutAll();
    if (!(await clock.until(() => !a.room.linked && !b.room.linked, 30_000))) throw new Error('not cut');
  };
  return { clock, hub, now, side, leave, linked, cut };
}
