import { describe, expect, it } from 'vitest';
import { noteText, type SyncNote } from './notes.ts';
import { createPair, rng, type Pair, type PairOptions, type Side } from './sim.ts';
import { foldActions, initialState, stateDigest, type SyncAction } from './state.ts';
import type { SyncPhase } from './session.ts';

// The host is Sam, the viewer is Alex: each side names the other.
const text = (side: Side, n: SyncNote): string => noteText(n, side.session.role === 'host' ? 'Alex' : 'Sam');
const lastText = (side: Side): string => text(side, side.notes[side.notes.length - 1]);
const phasesSince = (side: Side, g: number): SyncPhase[] => side.views.filter((v) => v.g >= g).map((v) => v.view.phase);
const sameState = (p: Pair): boolean => stateDigest(p.host.session.state) === stateDigest(p.viewer.session.state);
const lastPlay = (side: Side) => side.player.plays[side.player.plays.length - 1];
const resumeSkews: number[] = [];

/** Connected, clock ready, playing for a while from `at` seconds. */
function playing(o: PairOptions = {}, at = 0): Pair {
  const p = createPair(o);
  p.connect();
  p.run(3000);
  if (at) p.host.session.seek(at);
  p.run(3000);
  p.host.session.play();
  p.run(5000);
  expect(p.host.session.view.phase).toBe('playing');
  expect(p.viewer.session.view.phase).toBe('playing');
  return p;
}

/** Records how far apart the two starts were (true time and position), after a resume. */
function recordResume(p: Pair): { skewMs: number; posGap: number } {
  const h = lastPlay(p.host);
  const v = lastPlay(p.viewer);
  const skewMs = Math.abs(h.g - v.g);
  resumeSkews.push(skewMs);
  return { skewMs, posGap: Math.abs(h.pos - v.pos) };
}

describe('sync session', () => {
  it('starts both players together from the same spot', () => {
    const p = playing();
    const r = recordResume(p);
    expect(r.skewMs).toBeLessThan(5);
    expect(r.posGap).toBeLessThan(0.001);
    expect(p.gap()).toBeLessThan(0.02);
    expect(sameState(p)).toBe(true);
    expect(lastText(p.host)).toBe('You pressed play');
    expect(lastText(p.viewer)).toBe('Sam pressed play');
    p.dispose();
  });

  it('crossing actions: last wins on both sides, and each side says "just after" from its own point of view', () => {
    const p = playing({ net: { latencyMs: 50, jitterMs: 0 } });
    p.host.session.pause();
    p.run(3000);
    p.host.session.play();
    p.run(20);
    p.viewer.session.pause(); // pressed 20 ms after the host's play, before it arrived
    p.run(3000);
    expect(sameState(p)).toBe(true);
    expect(p.host.session.state.playing).toBe(false);
    expect(p.host.player.playing || p.viewer.player.playing).toBe(false);
    expect(p.gap()).toBeLessThan(0.01);
    expect(lastText(p.host)).toBe('Alex paused, just after you pressed play');
    expect(lastText(p.viewer)).toBe('You paused, just after Sam pressed play');

    // Two jumps crossing, the other way round.
    p.viewer.session.seek(3720);
    p.run(300);
    p.host.session.seek(2890);
    p.run(4000);
    expect(sameState(p)).toBe(true);
    expect(p.host.session.state.pos).toBe(2890);
    expect(lastText(p.host)).toBe('You jumped to 0:48:10, just after Alex jumped to 1:02:00');
    expect(lastText(p.viewer)).toBe('Sam jumped to 0:48:10, just after you jumped to 1:02:00');
    p.dispose();
  });

  it('near-simultaneous presses (0-150 ms apart): one shared state on both within 1.5 s every round, and play/pause settled too (T14)', () => {
    // As the browser check's rounds: both press play/pause, both jump, or one pauses while the other
    // jumps, over a jittery link with stalls (a busy page), clocks apart and real seek times.
    for (const seed of [1, 2, 3]) {
      const p = playing({
        net: { latencyMs: 3, jitterMs: 8, spikeProb: 0.05, spikeMs: 300, seed },
        viewerPlayer: { seekMs: (f, t) => (Math.abs(t - f) < 20 ? 300 : 2500), seed: 22 },
        hostPlayer: { seekMs: () => 900, seed: 11 },
      });
      const r = rng(seed * 7);
      for (let i = 0; i < 20; i++) {
        const kind = ['toggle', 'toggle', 'seek', 'cross', 'cross-seek'][i % 5];
        const wasPlaying = p.host.session.state.playing;
        const a = Math.round(600 * (0.1 + r() * 0.3));
        const hostAct = () => (kind === 'seek' ? p.host.session.seek(a) : wasPlaying ? p.host.session.pause() : p.host.session.play());
        const viewerAct = () => {
          if (kind === 'seek' || kind === 'cross-seek') p.viewer.session.seek(a + 5 + Math.round(r() * 10));
          else if (kind === 'cross') p.viewer.session.seek(p.viewer.session.positionNow() - 10);
          else if (wasPlaying) p.viewer.session.pause();
          else p.viewer.session.play();
        };
        const hostFirst = r() < 0.5;
        (hostFirst ? hostAct : viewerAct)();
        p.run(Math.round(r() * 150));
        (hostFirst ? viewerAct : hostAct)();
        const t0 = p.fake.now();
        let merged: number | null = null;
        let settled: number | null = null;
        while (p.fake.now() - t0 < 30_000 && settled === null) {
          p.run(10);
          const same = sameState(p) && p.host.session.view.phase === p.viewer.session.view.phase;
          if (same && merged === null) merged = p.fake.now() - t0;
          const hm = p.host.player.playing && !p.host.player.waiting;
          const vm = p.viewer.player.playing && !p.viewer.player.waiting;
          const still = ['playing', 'paused'].includes(p.host.session.view.phase);
          if (same && still && hm === vm && p.gap() < (hm ? 0.3 : 0.15)) settled = p.fake.now() - t0;
        }
        expect(merged, `seed ${seed} round ${i + 1} (${kind}): merged`).not.toBeNull();
        expect(merged!, `seed ${seed} round ${i + 1} (${kind}): merged`).toBeLessThanOrEqual(1500);
        expect(settled, `seed ${seed} round ${i + 1} (${kind}): settled`).not.toBeNull();
        if (kind === 'toggle') expect(settled!, `seed ${seed} round ${i + 1}: play/pause settled`).toBeLessThanOrEqual(1500);
        p.run(500);
      }
      expect(p.host.session.counters.mismatches + p.viewer.session.counters.mismatches).toBe(0);
      p.dispose();
    }
  });

  it('late, reordered and duplicated actions end in the same state on both sides', () => {
    const p = createPair({ net: { latencyMs: 30, jitterMs: 120, ordered: false, dup: 0.3, seed: 9 } });
    p.connect();
    p.run(3000);
    const r = rng(17);
    for (let i = 0; i < 80; i++) {
      const s = r() < 0.5 ? p.host.session : p.viewer.session;
      const x = r();
      if (x < 0.35) s.play();
      else if (x < 0.7) s.pause();
      else s.seek(Math.floor(r() * 6000));
      p.run(20 + Math.floor(r() * 500));
    }
    p.run(10_000);
    expect(sameState(p)).toBe(true);
    // The state is the fold of every action either side made (nothing lost, nothing applied twice).
    const all: SyncAction[] = [...p.host.sent, ...p.viewer.sent].flatMap((m) => (m.k === 'action' ? [m.a] : []));
    const unique = [...new Map(all.map((a) => [`${a.by}:${a.n}`, a])).values()];
    const want = foldActions({ st: { ...initialState(), ep: 1 }, since: -1e15 }, unique).state;
    expect({ ...p.host.session.state, ver: 0 }).toMatchObject({ ...want, ver: 0, ep: p.host.session.state.ep });
    expect(p.host.session.counters.duplicate + p.viewer.session.counters.duplicate).toBeGreaterThan(0);
    p.dispose();
  });

  it('holding ←/→ sends one seek; quick repeats merge into one note', () => {
    const p = playing({}, 100);
    p.run(1000);
    const from = p.viewer.session.positionNow();
    const before = p.viewer.sent.filter((m) => m.k === 'action').length;
    for (let i = 0; i < 6; i++) {
      p.viewer.session.nudge(-10);
      p.run(250);
    }
    expect(p.viewer.session.pendingSeekTarget).toBeCloseTo(from - 60, 1);
    p.viewer.session.nudgeEnd(); // key-up
    p.run(1000);
    const seeks = p.viewer.sent.slice(before).filter((m) => m.k === 'action' && m.a.kind === 'seek');
    expect(seeks).toHaveLength(1);
    p.run(4000);
    expect(sameState(p)).toBe(true);
    expect(lastText(p.host)).toMatch(/^Alex jumped back to 0:00:4\d from 0:01:4\d$/);
    expect(lastText(p.viewer)).toMatch(/^You jumped back to 0:00:4\d from 0:01:4\d$/);

    // Two separate jumps by the same person within 1.5 s: one note, "jumped back 20 s".
    const n0 = p.host.notes.length;
    p.viewer.session.nudge(-10);
    p.viewer.session.nudgeEnd();
    p.run(600);
    p.viewer.session.nudge(-10);
    p.viewer.session.nudgeEnd();
    p.run(5000);
    const ids = new Set(p.host.notes.slice(n0).map((n) => n.id));
    expect(ids.size).toBe(1);
    expect(lastText(p.host)).toBe('Alex jumped back 20 s');
    p.dispose();
  });

  it('holding → with an OS key-repeat delay (500 ms, then every 33 ms) still sends one seek, even with no key-up', () => {
    const p = playing();
    const n0 = p.host.sent.filter((m) => m.k === 'action' && m.a.kind === 'seek').length;
    p.host.session.nudge(5);
    p.run(500);
    for (let i = 0; i < 30; i++) {
      p.host.session.nudge(5);
      p.run(33);
    }
    p.run(3000);
    const seeks = p.host.sent.filter((m) => m.k === 'action' && m.a.kind === 'seek').slice(n0);
    expect(seeks).toHaveLength(1);
    expect(seeks[0].k === 'action' && seeks[0].a.to).toBeCloseTo(p.host.session.state.pos, 6);
    p.dispose();
  });

  for (const who of ['viewer', 'host'] as const) {
    it(`goes on only once the ${who} has a few seconds loaded: a little after a jump, more after catching up`, () => {
      const p = playing();
      const side = who === 'viewer' ? p.viewer : p.host;
      const other = who === 'viewer' ? p.host : p.viewer;
      other.player.loaded = 30;
      side.player.loaded = 0.4;
      p.host.session.seek(600);
      p.run(3000);
      expect(side.player.waiting).toBe(false);
      for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('seeking');
      expect(side.session.view.loading).toBe('you');
      expect(other.session.view.loading).toBe('them');
      side.player.loaded = 1.2;
      p.run(1500);
      for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('playing');

      side.player.starve(1500);
      p.run(1000);
      for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('catching-up');
      side.player.loaded = 4; // enough after a jump, not here: it would stop again in seconds
      p.run(3000);
      for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('catching-up');
      side.player.loaded = 6.5;
      p.run(4000);
      for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('playing');
      p.dispose();
    });
  }

  it('does not wait for more than there is, or forever: near the end, and when nothing more comes', () => {
    const p = playing({ hostPlayer: { durationSec: 700 }, viewerPlayer: { durationSec: 700, seekMs: () => 300 } });
    p.host.player.loaded = 30;
    p.viewer.player.loaded = 0.7; // all there is, but for the last second
    p.host.session.seek(698.4);
    p.run(1000);
    expect(p.viewer.session.view.phase).toBe('playing');
    p.host.session.seek(100);
    p.viewer.player.loaded = 0.2;
    p.run(6000);
    expect(p.viewer.session.view.phase).toBe('seeking');
    p.run(5000); // cushionMaxMs
    expect(p.viewer.session.view.phase).toBe('playing');
    p.dispose();
  });

  it('paused: says who still loads the spot, and nothing holds the pause up', () => {
    const p = playing({ viewerPlayer: { seekMs: () => 5000 } });
    p.host.session.pause();
    p.run(1000);
    p.host.session.seek(1800);
    p.run(1500);
    expect(p.host.session.view.loading).toBe('them');
    expect(p.viewer.session.view.loading).toBe('you');
    p.run(5000);
    expect(p.host.session.view.loading).toBeNull();
    expect(p.viewer.session.view.loading).toBeNull();
    expect(p.host.session.state.playing).toBe(false);
    p.dispose();
  });

  for (const who of ['viewer', 'host'] as const) {
    it(`buffering on the ${who}: nothing for 0.8 s, then both pause, then "Back in 2" and both resume together`, () => {
      const p = playing();
      const waiting = who === 'viewer' ? p.viewer : p.host;
      const t0 = p.fake.now();
      waiting.player.starve(4000);
      p.run(750);
      expect(p.host.session.view.phase).toBe('playing');
      expect(p.viewer.session.view.phase).toBe('playing');
      p.run(400);
      for (const s of [p.host, p.viewer]) {
        expect(s.session.view.phase).toBe('catching-up');
        expect(s.session.view.waiting).toBe(s === waiting ? 'you' : 'them');
        expect(s.player.playing).toBe(false);
      }
      const firstCard = Math.min(...[p.host, p.viewer].map((s) => s.views.find((v) => v.g >= t0 && v.view.phase === 'catching-up')!.g)) - t0;
      expect(firstCard).toBeGreaterThanOrEqual(799.9); // 800 ms on a laptop clock 20 ppm fast
      p.run(3000); // data back at 4 s
      for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('countdown');
      p.run(2500);
      for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('playing');
      const r = recordResume(p);
      expect(r.skewMs).toBeLessThan(5);
      expect(r.posGap).toBeLessThan(0.01);
      p.run(2000);
      expect(p.gap()).toBeLessThan(0.03);
      expect(sameState(p)).toBe(true);
      p.dispose();
    });
  }

  it('a short wait (under 0.8 s) shows nothing and the players come back together', () => {
    const p = playing();
    const t0 = p.fake.now();
    p.viewer.player.starve(500);
    p.run(30_000);
    expect(phasesSince(p.host, t0)).not.toContain('catching-up');
    expect(phasesSince(p.viewer, t0)).not.toContain('catching-up');
    expect(p.gap()).toBeLessThan(0.05);
    p.dispose();
  });

  it('the refetch after a seek is "seeking", never "catching up", and needs no countdown', () => {
    const p = playing();
    for (const [actor, to] of [
      [p.host, 3000],
      [p.viewer, 5400],
    ] as const) {
      const t0 = p.fake.now();
      actor.session.seek(to);
      p.run(500);
      expect(p.host.session.view.phase).toBe('seeking');
      expect(p.viewer.session.view.phase).toBe('seeking');
      p.run(4000);
      for (const s of [p.host, p.viewer]) {
        const ph = phasesSince(s, t0);
        expect(ph).not.toContain('catching-up');
        expect(ph).not.toContain('countdown');
        expect(s.session.view.phase).toBe('playing');
      }
      const r = recordResume(p);
      expect(r.skewMs).toBeLessThan(5);
      expect(Math.abs(lastPlay(p.host).pos - to)).toBeLessThan(0.001);
      expect(p.gap()).toBeLessThan(0.03);
    }
    // Seek while paused, then play before the viewer has the new spot: still no card.
    p.host.session.pause();
    p.run(2000);
    const t1 = p.fake.now();
    p.host.session.seek(7000);
    p.run(300);
    p.host.session.play();
    p.run(5000);
    expect(phasesSince(p.viewer, t1)).not.toContain('catching-up');
    expect(phasesSince(p.host, t1)).not.toContain('catching-up');
    expect(p.viewer.session.view.phase).toBe('playing');
    expect(p.gap()).toBeLessThan(0.03);
    p.dispose();
  });

  it('link loss and restore within 60 s: both pause near the same frame, then a note, the countdown and the same spot', () => {
    const p = playing({}, 600);
    p.run(20_000);
    // The host notices at once (channel closed); the viewer only after 5 s of silence.
    p.cut(0, 5000);
    p.run(6000);
    for (const s of [p.host, p.viewer]) {
      expect(s.session.view.phase).toBe('reconnecting');
      expect(s.player.playing).toBe(false);
    }
    const paused = Math.abs(p.host.player.truePos - p.viewer.player.truePos);
    expect(paused).toBeLessThan(1.2);
    p.run(20_000);
    const t0 = p.fake.now();
    p.connect();
    p.run(1500);
    for (const s of [p.host, p.viewer]) expect(s.notes.filter((n) => n.type === 'back').length).toBe(1);
    expect(lastText(p.host)).toBe('Alex is back');
    p.run(5000);
    for (const s of [p.host, p.viewer]) {
      const ph = phasesSince(s, t0);
      expect(ph).toContain('countdown');
      expect(s.session.view.phase).toBe('playing');
    }
    const r = recordResume(p);
    console.log(`[metrics] link loss: paused ${(paused * 1000).toFixed(0)} ms apart (viewer noticed 5 s late); resumed ${r.skewMs.toFixed(2)} ms apart, positions ${(r.posGap * 1000).toFixed(2)} ms apart`);
    expect(r.skewMs).toBeLessThan(5);
    expect(r.posGap).toBeLessThan(0.001);
    expect(sameState(p)).toBe(true);
    p.dispose();
  });

  it('after 60 s it is "dropped out"; waiting, the other person comes back to the same spot', () => {
    const p = playing({}, 300);
    p.cut();
    p.run(61_000);
    expect(p.host.session.view).toMatchObject({ phase: 'dropped-out', choices: ['wait', 'alone'] });
    expect(p.viewer.session.view).toMatchObject({ phase: 'dropped-out', choices: ['wait'] });
    expect(p.host.session.chooseWait()).toBe(true);
    expect(p.host.session.view).toMatchObject({ phase: 'dropped-out', waitingForPeer: true, choices: [] });
    p.run(120_000);
    const hostAt = p.host.session.state.pos;
    p.connect();
    p.run(6000);
    for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('playing');
    const r = recordResume(p);
    expect(r.skewMs).toBeLessThan(5);
    expect(Math.abs(lastPlay(p.viewer).pos - hostAt)).toBeLessThan(0.001);
    p.dispose();
  });

  it('keep watching alone: the host plays on, and the viewer rejoins at the host position', () => {
    const p = playing({}, 300);
    p.cut();
    p.run(61_000);
    expect(p.viewer.session.chooseAlone()).toBe(false);
    expect(p.host.session.chooseAlone()).toBe(true);
    p.run(1000);
    expect(p.host.session.view.phase).toBe('playing');
    expect(p.host.player.playing).toBe(true);
    p.run(240_000);
    p.connect();
    p.run(1000);
    expect(lastText(p.host)).toMatch(/^Alex is back\. They missed 4 min, so they’ve jumped to you\.$/);
    expect(lastText(p.viewer)).toMatch(/^Sam is back\. You missed 4 min/);
    p.run(6000);
    for (const s of [p.host, p.viewer]) expect(s.session.view.phase).toBe('playing');
    const r = recordResume(p);
    expect(r.skewMs).toBeLessThan(5);
    // The host held where its (noisy) player said it was, and only re-seeks paused beyond 40 ms.
    expect(r.posGap).toBeLessThan(0.02);
    expect(p.gap()).toBeLessThan(0.03);
    expect(p.viewer.player.truePos).toBeGreaterThan(300 + 240);
    p.dispose();
  });

  it('split rule: one side changed during the split, its state wins; both changed, the host wins', () => {
    // Only the viewer acted while apart.
    let p = playing({}, 300);
    p.host.session.pause();
    p.run(2000);
    p.cut();
    p.run(2000);
    p.viewer.session.seek(1234);
    p.run(5000);
    p.connect();
    p.run(5000);
    expect(sameState(p)).toBe(true);
    expect(p.host.session.state.pos).toBe(1234);
    p.dispose();
    // Both acted: the host's state wins.
    p = playing({}, 300);
    p.host.session.pause();
    p.run(2000);
    p.cut();
    p.run(2000);
    p.viewer.session.seek(1234);
    p.host.session.seek(4321);
    p.run(5000);
    p.connect();
    p.run(5000);
    expect(sameState(p)).toBe(true);
    expect(p.viewer.session.state.pos).toBe(4321);
    p.dispose();
  });

  it('malformed, stale and duplicate messages are ignored, never thrown', () => {
    const p = playing({}, 100);
    p.run(40_000); // the first actions are folded into the base now
    const digest = stateDigest(p.viewer.session.state);
    const junk: unknown[] = [null, 7, 'x', [], { v: 1 }, { v: 1, t: 'sync' }, { v: 1, t: 'sync', k: 'action', a: { kind: 'play' } }, { v: 9, t: 'sync', k: 'ping' }];
    for (const j of junk) expect(() => p.net.inject(1, j)).not.toThrow();
    const dropped = p.viewer.session.counters.dropped;
    expect(dropped).toBeGreaterThanOrEqual(junk.length);
    // A stale action (pressed before the base) and a replayed old action change nothing.
    const old = p.host.sent.find((m) => m.k === 'action')!;
    p.net.inject(1, old);
    p.net.inject(1, { ...old, k: 'action', a: { ...(old as { a: SyncAction }).a, n: 999 } });
    expect(p.viewer.session.counters.stale + p.viewer.session.counters.duplicate).toBeGreaterThanOrEqual(2);
    // An old state (earlier epoch) and an action claiming to be from the viewer itself are ignored too.
    p.net.inject(1, { v: 1, t: 'sync', k: 'state', snap: { st: { ...initialState(), ep: 0 }, since: 0 }, cause: 'link' });
    p.net.inject(1, { v: 1, t: 'sync', k: 'action', a: { by: 'view0002', r: 'viewer', n: 1, kind: 'pause', press: p.viewer.session.sharedNow(), eff: p.viewer.session.sharedNow() + 100, sys: false } });
    p.run(1000);
    expect(stateDigest(p.viewer.session.state)).toBe(digest);
    expect(p.viewer.session.view.phase).toBe('playing');
    expect(sameState(p)).toBe(true);
    p.dispose();
  });

  it('a lost action is noticed by the state check and both converge on the host state', () => {
    const p = playing({}, 100);
    p.net.setOptions({ loss: 1 });
    p.viewer.session.pause(); // never arrives
    p.run(300);
    p.net.setOptions({ loss: 0 });
    p.run(8000);
    expect(p.viewer.session.counters.mismatches).toBe(1);
    expect(sameState(p)).toBe(true);
    p.dispose();
  });

  describe('regressions from QA round 1', () => {
    const converged = (p: Pair) => {
      expect(sameState(p)).toBe(true);
      expect(p.host.session.view.phase).toBe(p.viewer.session.view.phase);
    };
    const actionsWork = (p: Pair) => {
      p.host.session.pause();
      p.run(2000);
      converged(p);
      expect(p.viewer.player.playing).toBe(false);
      p.viewer.session.play();
      p.run(3000);
      converged(p);
      expect(p.host.player.playing && p.viewer.player.playing).toBe(true);
      expect(p.gap()).toBeLessThan(0.03);
    };

    for (const clockNow of [2000, 9e9]) {
      it(`H1: a host reload (new page clock at ${clockNow} ms) converges once and keeps working`, () => {
        const p = playing({}, 300);
        p.net.cut();
        p.reload('host', clockNow);
        p.viewer.session.peerLeft();
        p.run(3000);
        const resyncs = p.viewer.session.counters.resyncs;
        p.connect();
        p.run(5000);
        converged(p);
        // The fresh host took the viewer's state (held where it stopped), so both carry on from there.
        expect(p.host.session.view.phase).toBe('playing');
        expect(p.gap()).toBeLessThan(0.03);
        p.run(30_000);
        expect(p.viewer.session.counters.resyncs - resyncs).toBe(1);
        expect(p.viewer.session.counters.mismatches).toBe(0);
        actionsWork(p);
        p.dispose();
      });
    }

    it('H1: a viewer reload converges and keeps working', () => {
      const p = playing({}, 300);
      p.net.cut();
      p.reload('viewer', 2000);
      p.host.session.peerLeft();
      p.run(3000);
      p.connect();
      p.run(6000);
      converged(p);
      expect(p.host.session.view.phase).toBe('playing');
      expect(p.viewer.session.counters.mismatches).toBe(0);
      actionsWork(p);
      p.dispose();
    });

    for (const viewerOffset of [9_000_000, 123_456]) {
      it(`H2: a 55 s split keeps the clock offset (viewer page ${viewerOffset > 5e6 ? 'older' : 'newer'}), and presses wait for the clock`, () => {
        const p = playing({ viewerClock: { offsetMs: viewerOffset } });
        p.cut();
        p.run(45_000);
        expect(p.viewer.session.clock.ready).toBe(false);
        expect(Math.abs(p.clockError())).toBeLessThan(5); // the last estimate, not 0
        p.viewer.session.seek(5); // while "Reconnecting"
        p.run(10_000);
        p.connect();
        p.viewer.session.togglePlay(); // pressed at once: waits for the host's state and a fresh clock
        expect(p.viewer.session.state.playing).toBe(true);
        p.run(5000);
        converged(p);
        expect(p.host.session.state.playing).toBe(false); // the Space was a pause, applied after the resync
        expect(p.host.session.state.pos).toBeLessThan(20); // the viewer's seek during the split won
        const c = p.viewer.session.counters;
        expect(c.future + c.stale + c.mismatches).toBe(0);
        actionsWork(p);
        p.dispose();
      });
    }

    it('M7: the host laptop sleeps (its clock stops) while the viewer pauses: converges without a mismatch', () => {
      const p = playing();
      p.net.cut();
      p.host.session.linkDown();
      p.run(5000);
      p.viewer.session.linkDown();
      p.run(1000);
      p.viewer.session.pause();
      p.run(24_000);
      p.host.clock.jump(-28_000);
      p.connect();
      p.run(5000);
      converged(p);
      expect(p.host.session.state.playing).toBe(false);
      expect(p.viewer.session.counters.mismatches).toBe(0);
      actionsWork(p);
      p.dispose();
    });

    it('M4: both stop at the end of the movie, "ended", with no catching up or drift seeks; play starts again from 0', () => {
      const p = playing({ hostPlayer: { durationSec: 120 }, viewerPlayer: { durationSec: 120 } });
      const t0 = p.fake.now();
      p.host.session.seek(110);
      p.run(5000);
      p.run(10_000);
      for (const s of [p.host, p.viewer]) {
        expect(s.session.view.phase).toBe('ended');
        expect(phasesSince(s, t0)).not.toContain('catching-up');
        expect(s.session.stats().driftSeeks).toBe(0);
      }
      expect(p.host.session.state.pos).toBe(120);
      p.run(10_000);
      expect(p.host.session.view.phase).toBe('ended');
      p.viewer.session.togglePlay();
      p.run(4000);
      converged(p);
      expect(p.host.session.view.phase).toBe('playing');
      expect(p.host.player.truePos).toBeLessThan(5);
      p.dispose();
    });

    it('M5: when both changed during a split, the viewer is told its changes were not kept', () => {
      const p = playing({}, 300);
      p.host.session.pause();
      p.run(2000);
      p.cut();
      p.run(2000);
      p.viewer.session.seek(1234);
      p.host.session.seek(4321);
      p.run(5000);
      p.connect();
      p.run(5000);
      converged(p);
      expect(lastText(p.viewer)).toBe('You and Sam both changed something while disconnected, so Sam’s choice was kept');
      expect(p.host.notes.some((n) => n.type === 'undone')).toBe(false);
      p.dispose();
    });

    it('M6: a seek whose refetch takes 30 s turns into "catching up" after 10 s, then resumes for both', () => {
      const p = playing({ viewerPlayer: { seekMs: (from, to) => (Math.abs(to - from) < 20 ? 60 : 30_000) } });
      p.viewer.session.seek(4000);
      p.run(5000);
      expect(p.host.session.view.phase).toBe('seeking');
      p.run(6000);
      expect(p.host.session.view).toMatchObject({ phase: 'catching-up', waiting: 'them' });
      expect(p.viewer.session.view).toMatchObject({ phase: 'catching-up', waiting: 'you' });
      p.run(25_000);
      converged(p);
      expect(p.host.session.view.phase).toBe('playing');
      expect(p.gap()).toBeLessThan(0.03);
      p.dispose();
    });

    it('L4: rejoining after "keep watching alone" goes straight back to playing, no countdown', () => {
      const p = playing({}, 300);
      p.cut();
      p.run(61_000);
      p.host.session.chooseAlone();
      p.run(30_000);
      const t0 = p.fake.now();
      p.connect();
      p.run(6000);
      for (const s of [p.host, p.viewer]) {
        expect(phasesSince(s, t0)).not.toContain('countdown');
        expect(s.session.view.phase).toBe('playing');
      }
      expect(p.gap()).toBeLessThan(0.03);
      p.dispose();
    });
  });

  it('the host alone, before the other side ever watched: a jump and a loading wait both resume', () => {
    const p = createPair();
    p.run(1000);
    p.host.session.play();
    p.run(3000);
    expect(p.host.session.view.phase).toBe('playing');
    p.host.session.seek(600);
    p.run(5000);
    expect(p.host.session.view.phase).toBe('playing');
    expect(p.host.player.position()).toBeGreaterThan(600);
    p.host.player.starve(3000);
    p.run(8000);
    expect(p.host.session.view.phase).toBe('playing');
    expect(p.host.player.playing).toBe(true);
    // The other side then starts watching: together from where the host is.
    p.connect();
    p.run(8000);
    expect(p.viewer.session.view.phase).toBe('playing');
    expect(p.gap()).toBeLessThan(0.05);
    expect(sameState(p)).toBe(true);
    // From now on a lost link waits for them again.
    p.cut();
    p.run(8000);
    expect(p.host.session.view.phase).toBe('reconnecting');
    expect(p.host.player.playing).toBe(false);
    p.dispose();
  });

  it('reports resume skew', () => {
    console.log(`[metrics] resume skew between the two players over ${resumeSkews.length} resumes: max ${Math.max(...resumeSkews).toFixed(2)} ms, mean ${(resumeSkews.reduce((a, b) => a + b, 0) / resumeSkews.length).toFixed(2)} ms`);
    expect(resumeSkews.length).toBeGreaterThan(5);
  });
});
