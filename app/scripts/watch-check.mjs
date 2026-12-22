// Browser checks of watching together, in real Google Chrome, muted: a host page and a viewer page (two pages
// of one browser, one room over the real signaling relays and a local WebRTC link) on the MOVIE_PATH test
// hook (?movie=/__movie). One scenario per run, chosen by the first argument or WATCH_SCENARIO:
//
//   normal        (default, ~3 min) play together, the viewer pauses and the host resumes, the host seeks
//                 to about 1:00:00, the viewer to about 0:20:00, a short rewind. Gap numbers, seek times.
//   simultaneous  (~3 min) 10 rounds of both pages acting within 0-150 ms of each other (play/pause, seeks,
//                 and crossing pause vs seek); both must hold one shared state within 1.5 s of the second
//                 press (play/pause rounds settled too), both must end in the same state, no mismatches,
//                 and a "just after" note must show.
//   catchup       (~3 min) the host's send rate is cut so the viewer's data runs dry: both must pause with
//                 "Catching up", show "Back in N" and resume within 0.2 s of each other, then stay under
//                 50 ms apart.
//   drop          (~6 min) the link is cut for about 10 s and then about 70 s (both pages' peer connections
//                 and signaling sockets are closed by an injected script; see watch-lib.mjs): reconnecting on
//                 both, "dropped out" after 60 s with its choices, then both continue from the same spot after
//                 the countdown, with voice back by itself; a chat message written during each side's first
//                 short cut arrives exactly once; no console errors other than the deliberate socket failures.
//   voice         (~3 min) voice (fake microphones) while the movie plays in sync and streams: loss,
//                 concealment, jitter buffer, sync gap, dropped frames; mute and unmute on each side; then
//                 injected voice trouble while the host sends: the movie's ceiling must step down and recover.
//   subs          (~2 min) subtitles while the movie plays: each cue at the same moment on both, near its time;
//                 timing changes, pause, a far seek, a drop. See scripts/watch-subs.mjs.
//   movie         (the whole movie, ~2 h 40 min; WATCH_DURATION_MIN=N plays only N minutes and then jumps to
//                 the end) plays with a pause every 20 minutes and one seek, samples gap, heap, cache,
//                 dropped frames and nudges into watch-movie.csv, and checks the gap, the bounds and "Ended".
//
//   npm run build
//   npm install --no-save playwright-core@1.66.1
//   MOVIE_PATH=/path/to/movie.mkv node scripts/watch-check.mjs [scenario]
//
// Needs a movie longer than the targets (use the full file) unless the WATCH_* seconds are lowered (the Mac
// job runs a 60 s clip with WATCH_PLAY_SEC=10 WATCH_HOST_SEEK_SEC=40 WATCH_VIEWER_SEEK_SEC=20 WATCH_SPAN_SEC=40).
// Environment: see watch-lib.mjs; plus
//   normal: WATCH_PLAY_SEC (60), WATCH_HOST_SEEK_SEC (3600), WATCH_VIEWER_SEEK_SEC (1200)
//   simultaneous: WATCH_ROUNDS (10), WATCH_MERGE_MS (1500), WATCH_SPAN_SEC (600: the seeks go to 10-40% of it), WATCH_PLAY_SEC
//   catchup: WATCH_CATCHUP_SEEK_SEC (1800), WATCH_THROTTLE_BPS (100000 bytes/s), WATCH_CATCHUP_WAIT_SEC (150)
//   drop: WATCH_PLAY_SEC, WATCH_SHORT_CUT_SEC (10), WATCH_LONG_CUT_SEC (70), WATCH_SHORT_CUTS (1: how many short
//         cuts in a row), WATCH_DROP_LONG (1; 0 skips the long cut)
//   voice: WATCH_VOICE_SEC (30), WATCH_VOICE_SEEK_SEC (1800), WATCH_VOICE_SEEK2_SEC (3600),
//          WATCH_VOICE_SETTLE_MAX_SEC (20: the longest wait for voice's buffer to come down after the link), WATCH_RECOVER_MS (100000), WATCH_VIEWER_FIRST=1 (open the
//          viewer's page first), WATCH_BREAK=all|stuck|no-mic (break things on purpose: the run must FAIL)
//   drop also: WATCH_BREAK=no-voice|no-chat|chat-twice|no-cut
//   subs: WATCH_SUBS_SEC (12), WATCH_SUBS_SEEK_SEC (1800), WATCH_SUBS_CUES (10000), WATCH_BREAK=late|no-subs
//   movie: WATCH_DURATION_MIN (whole movie), WATCH_SAMPLE_SEC (5), WATCH_PAUSE_EVERY_MIN (20),
//          WATCH_HEAP_GROWTH_MB (200)
//
// Exit code 0 = PASS, 1 = FAIL, 2 = could not start. Ctrl-C or a kill closes Chrome and the server.
import fs from 'node:fs';
import path from 'node:path';
import {
  allowErrors, around, asserts, clock, collectNotesAndCounters, config, lastSeek, playStretch, press, r0, r1, readMonitor, readNetLog, result,
  runScenario, sample, setExtraSummary, setup, sleep, startPlaying, stats, syncPanel, untilBothMoving,
} from './watch-lib.mjs';
import { absStats, distinct, firstAfter, growth, spread, toCsv } from './watch-stats.mjs';
import { subsScenario } from './watch-subs.mjs';
import { checkChatAfterCut, checkVoice, voice, writeChatDuringCut } from './watch-voice.mjs';

const env = process.env;
const num = (name, dflt) => (env[name] !== undefined && env[name] !== '' ? Number(env[name]) : dflt);
const SCENARIOS = ['normal', 'simultaneous', 'catchup', 'drop', 'voice', 'subs', 'movie'];
const scenario = process.argv[2] || env.WATCH_SCENARIO || 'normal';
if (!SCENARIOS.includes(scenario)) {
  console.error(`watch-check: unknown scenario "${scenario}"; one of ${SCENARIOS.join(', ')}`);
  process.exit(2);
}
const PLAY_SEC = num('WATCH_PLAY_SEC', 60);

// ---- shared steps ---------------------------------------------------------------------------------

async function seekStep(label, who, whoName, toSec, host, viewer, afterSec = 10) {
  const panel = syncPanel(who);
  await panel.getByLabel('Go to time').fill(clock(toSec));
  await panel.getByRole('button', { name: 'Go', exact: true }).click();
  const wallMs = await untilBothMoving(host, viewer, around(toSec));
  await sleep(500);
  result.seeks[label] = { by: whoName, toSec, bothMovingWallMs: wallMs, host: await lastSeek(host), viewer: await lastSeek(viewer) };
  if (wallMs === null) result.reasons.push(`${label}: the two did not play again within 60 s`);
  else await playStretch(host, viewer, afterSec, `after ${label}`);
}

const seekTable = () => {
  if (!Object.keys(result.seeks).length) return [];
  const lines = ['| Seek | Both moving (wall) | Host ready / playing | Viewer first window / appended / ready / playing |', '| --- | --- | --- | --- |'];
  const t = (s) => (s ? `${r0(s.readyMs)} / ${r0(s.playingMs)} ms` : 'n/a');
  const tv = (s) => (s ? `${r0(s.firstWindowMs)} / ${r0(s.appendedMs)} / ${r0(s.readyMs)} / ${r0(s.playingMs)} ms` : 'n/a');
  for (const [k, s] of Object.entries(result.seeks)) lines.push(`| ${k} (${s.by}, to ${clock(s.toSec)}) | ${s.bothMovingWallMs} ms | ${t(s.host)} | ${tv(s.viewer)} |`);
  return [...lines, ''];
};

/** Both monitors' events since wall ms `since`. */
async function timelines(host, viewer, since = 0) {
  const [h, v] = await Promise.all([readMonitor(host), readMonitor(viewer)]);
  return { host: h.filter((e) => e.t >= since), viewer: v.filter((e) => e.t >= since) };
}

/** Waits (polling the monitors) until pred(events) holds for both pages; returns the wall ms waited, or null. */
async function waitBoth(host, viewer, since, pred, maxMs) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const tl = await timelines(host, viewer, since);
    if (pred(tl.host) && pred(tl.viewer)) return Date.now() - t0;
    await sleep(200);
  }
  return null;
}

const countdownTexts = (ev) => distinct(ev.filter((e) => /^Back in \d/.test(e.text)), 'text');

/** A monitor timeline as short strings, times relative to wall ms t0: "+812 seeking still clock" ("moving", "clock" when ready). */
const compact = (ev, t0, until = Infinity) =>
  ev.filter((e) => e.t <= until).map((e) => `${e.t - t0 >= 0 ? '+' : ''}${e.t - t0} ${e.phase}${e.moving ? ' moving' : ''}${e.linked ? '' : ' unlinked'}${e.clockReady === false ? ' no-clock' : ''}${e.digest ? ` [${e.digest}]` : ''}`);

/**
 * The first moment from wall ms `from` (the second press) at which the two pages held one shared state
 * (the same digest, so both actions are in it) and showed the same phase: wall ms, or null by `until`.
 * Later changes (a seek's hold released once the data is there) reach both a round trip apart and are
 * not counted.
 */
function agreedAt(hostEv, viewerEv, from, until) {
  const merged = [...hostEv.map((e) => ({ ...e, side: 'host' })), ...viewerEv.map((e) => ({ ...e, side: 'viewer' }))].sort((a, b) => a.t - b.t);
  const cur = { host: null, viewer: null };
  for (const e of merged) {
    if (e.t > until) break;
    cur[e.side] = e;
    if (e.t < from) continue;
    if (cur.host && cur.viewer && cur.host.digest && cur.host.digest === cur.viewer.digest && cur.host.phase === cur.viewer.phase) return e.t;
  }
  return null;
}

/** The seeks a page timed since wall ms `since` (the stats hook's records, with wall times). */
const seeksSince = (page, since) =>
  page.evaluate((since) => (window.popcornSync?.stats().seeks ?? []).map((x) => ({ ...x, wall: Math.round(performance.timeOrigin + x.at) })).filter((x) => x.wall >= since - 50), since);

// ---- normal ---------------------------------------------------------------------------------------

async function normal() {
  const HOST_SEEK_SEC = num('WATCH_HOST_SEEK_SEC', 3600);
  const VIEWER_SEEK_SEC = num('WATCH_VIEWER_SEEK_SEC', 1200);
  const { host, viewer } = await setup();
  const t0 = Date.now();
  await startPlaying(host, viewer);
  await playStretch(host, viewer, PLAY_SEC, 'play together');
  result.steps.play = { wallSec: r1((Date.now() - t0) / 1000) };

  // the viewer pauses, then the host resumes
  await press(viewer, 'Pause');
  await sleep(3000);
  const paused = await sample(host, viewer);
  result.steps.pause = { hostPhase: paused.host.phase, viewerPhase: paused.viewer.phase, positionsApartMs: r1(Math.abs(paused.gapMs)), anyMoving: paused.host.moving || paused.viewer.moving };
  asserts.check('after the viewer paused, neither page was still playing', !(paused.host.moving || paused.viewer.moving));
  const resumeAt = paused.host.pos;
  await press(host, 'Play');
  const resumeMs = await untilBothMoving(host, viewer, around(resumeAt));
  result.steps.resume = { bothMovingWallMs: resumeMs };
  asserts.check('after the host pressed Play, the two resumed', resumeMs !== null);
  await playStretch(host, viewer, 5, 'after resume');

  await seekStep('host seek', host, 'host', HOST_SEEK_SEC, host, viewer);
  await seekStep('viewer seek', viewer, 'viewer', VIEWER_SEEK_SEC, host, viewer);

  // a short rewind (-10 s on the viewer)
  const before = await sample(host, viewer);
  await press(viewer, '−10 s');
  const rwMs = await untilBothMoving(host, viewer, around(before.host.pos - 10, 5));
  await sleep(300);
  const after = await sample(host, viewer);
  result.seeks['short rewind'] = { by: 'viewer', toSec: after.host.pos, fromSec: r1(before.host.pos), bothMovingWallMs: rwMs, host: await lastSeek(host), viewer: await lastSeek(viewer) };
  await playStretch(host, viewer, 5, 'after rewind');
  await collectNotesAndCounters(host, viewer);
  // voice (fake microphones) was on beside all of the above
  result.steps.voice = await checkVoice(host, viewer, 'at the end');

  const g = result.gap['play together'];
  asserts.check('gap while playing together under 200 ms', g.maxMs === null || g.maxMs <= 200, `max ${g.maxMs} ms`);
  for (const [label, s] of Object.entries(result.seeks)) asserts.check(`${label} resumed`, s.bothMovingWallMs !== null);
  setExtraSummary(() => [
    ...seekTable(),
    `Start: both moving ${result.steps.start?.bothMovingWallMs} ms after Play. Pause: ${JSON.stringify(result.steps.pause)}. Resume: ${result.steps.resume?.bothMovingWallMs} ms.`,
  ]);
}

// ---- simultaneous ---------------------------------------------------------------------------------

/** Clicks the named sync-panel button in `page` when Date.now() reaches atWall; returns the wall time of the click. */
const clickAt = (page, label, atWall) =>
  page.evaluate(
    async ({ label, atWall }) => {
      const btn = [...document.querySelectorAll('section.stream-dev .sync-panel button')].find((b) => b.textContent.trim() === label);
      if (!btn) return { err: `no button ${label}` };
      while (Date.now() < atWall - 15) await new Promise((r) => setTimeout(r, 2));
      while (Date.now() < atWall) {
        // spin the last few ms
      }
      const t = Date.now();
      btn.click();
      return { t };
    },
    { label, atWall },
  );

async function simultaneous() {
  const ROUNDS = num('WATCH_ROUNDS', 10);
  const MERGE_MS = num('WATCH_MERGE_MS', 1500);
  const SPAN = num('WATCH_SPAN_SEC', 600);
  const { host, viewer } = await setup();
  await startPlaying(host, viewer);
  await playStretch(host, viewer, Math.min(PLAY_SEC, 20), 'play together');
  const rounds = [];
  const rnd = (a, b) => a + Math.random() * (b - a);

  for (let i = 0; i < ROUNDS; i++) {
    const kind = ['toggle', 'toggle', 'seek', 'cross', 'cross-seek'][i % 5];
    const cur = await sample(host, viewer);
    const toggle = cur.host.moving || cur.viewer.moving ? 'Pause' : 'Play';
    const skewMs = Math.round(rnd(0, 150));
    const hostFirst = Math.random() < 0.5;
    let hostLabel = toggle;
    let viewerLabel = toggle;
    if (kind === 'seek' || kind === 'cross-seek') {
      const a = Math.round(SPAN * rnd(0.1, 0.4));
      const b = a + Math.round(rnd(5, 15));
      await syncPanel(viewer).getByLabel('Go to time').fill(clock(b));
      viewerLabel = 'Go';
      if (kind === 'seek') {
        await syncPanel(host).getByLabel('Go to time').fill(clock(a));
        hostLabel = 'Go';
      }
    } else if (kind === 'cross') {
      viewerLabel = '−10 s';
    }
    const base = Date.now() + 400;
    const [rh, rv] = await Promise.all([
      clickAt(host, hostLabel, base + (hostFirst ? 0 : skewMs)),
      clickAt(viewer, viewerLabel, base + (hostFirst ? skewMs : 0)),
    ]);
    const actualSkew = rh.t && rv.t ? Math.abs(rh.t - rv.t) : null;

    // settle: one shared state (the same digest: both presses are in it), the same phase, both moving or
    // both still, and close together. Looked at from the second press on, every 100 ms.
    const first = Math.min(rh.t ?? base, rv.t ?? base);
    const last = Math.max(rh.t ?? base, rv.t ?? base);
    const digests = () => Promise.all([host, viewer].map((p) => p.evaluate(() => window.popcornSync.state().digest)));
    let agreed = null;
    while (Date.now() - last < 30_000) {
      const s = await sample(host, viewer);
      const [dh, dv] = await digests();
      const stable = (p) => p === 'playing' || p === 'paused' || p === 'ended';
      if (dh === dv && stable(s.host.phase) && s.host.phase === s.viewer.phase && s.host.moving === s.viewer.moving && Math.abs(s.gapMs) < (s.both ? 300 : 150)) {
        agreed = s;
        break;
      }
      await sleep(100);
    }
    const settledAt = Date.now();
    const row = { round: i + 1, kind, hostLabel, viewerLabel, skewMs: actualSkew, settledMs: agreed ? settledAt - last : null, phase: agreed?.host.phase ?? null, gapMs: agreed ? r1(agreed.gapMs) : null };
    // What each page went through from the first click to the agreement (for slow rounds).
    const tl = await timelines(host, viewer, 0);
    // One shared state on both (the merge), from the second click: the design's 1.5 s.
    // The pages log their states every 20 ms, so a merge quicker than that is only in what was just seen above
    // (the same digest on both, read after both presses).
    const one = agreedAt(tl.host, tl.viewer, last, settledAt) ?? (agreed ? settledAt : null);
    row.oneStateMs = one === null ? null : one - last;
    row.first = hostFirst ? 'host' : 'viewer';
    row.timeline = { host: compact(tl.host.filter((e) => e.t >= first - 50), first, settledAt), viewer: compact(tl.viewer.filter((e) => e.t >= first - 50), first, settledAt) };
    row.seeks = { host: await seeksSince(host, first), viewer: await seeksSince(viewer, first) };
    rounds.push(row);
    asserts.check(`round ${i + 1} (${kind}, ${hostLabel} / ${viewerLabel}, ${actualSkew} ms apart): both ended in the same state`, agreed !== null, agreed ? `${row.phase}, gap ${row.gapMs} ms` : 'no agreement within 30 s');
    asserts.check(`round ${i + 1}: one shared state on both within ${MERGE_MS} ms of the second press`, row.oneStateMs !== null && row.oneStateMs <= MERGE_MS, `${row.oneStateMs} ms`);
    // Play and pause need no new data: settled within the same 1.5 s. A seek also waits for its data.
    if (kind === 'toggle') asserts.check(`round ${i + 1}: play/pause settled within ${MERGE_MS} ms`, row.settledMs !== null && row.settledMs <= MERGE_MS, `${row.settledMs} ms`);
    if (rh.err || rv.err) asserts.check(`round ${i + 1}: buttons found`, false, rh.err ?? rv.err);
    await sleep(500);
  }
  result.steps.rounds = rounds;

  await collectNotesAndCounters(host, viewer);
  for (const label of ['host', 'viewer']) asserts.check(`${label}: no mismatches`, result.counters[label].mismatches === 0, `${result.counters[label].mismatches}`);
  const justAfter = [...result.shownNotes.host, ...result.shownNotes.viewer].filter((t) => /just after/.test(t));
  result.steps.justAfterNotes = justAfter;
  asserts.check('a "just after" note showed', justAfter.length >= 1, `${justAfter.length} shown`);
  const skews = rounds.map((r) => r.skewMs).filter((x) => x !== null);
  asserts.check('the actions really were within 150 ms (+20)', skews.length === rounds.length && skews.every((s) => s <= 170), `max ${Math.max(0, ...skews)} ms`);
  setExtraSummary(() => [
    '| Round | Kind | Host / viewer pressed | Apart | One state after | Settled after | State | Gap |',
    '| --- | --- | --- | --- | --- | --- | --- | --- |',
    ...rounds.map((r) => `| ${r.round} | ${r.kind} | ${r.hostLabel} / ${r.viewerLabel} | ${r.skewMs} ms | ${r.oneStateMs} ms | ${r.settledMs} ms | ${r.phase} | ${r.gapMs} ms |`),
    '',
    '"One state": both pages hold the same shared state and show the same phase (the merge). "Settled": that, and both playing or both paused, together (a seek also waits for its data). Both from the second press.',
    '',
    `"Just after" notes: ${justAfter.length}`,
  ]);
}

// ---- catchup --------------------------------------------------------------------------------------

async function catchup() {
  const SEEK = num('WATCH_CATCHUP_SEEK_SEC', 1800);
  const THROTTLE = num('WATCH_THROTTLE_BPS', 100_000);
  const WAIT = num('WATCH_CATCHUP_WAIT_SEC', 150) * 1000;
  const { host, viewer } = await setup();
  await startPlaying(host, viewer);
  await playStretch(host, viewer, Math.min(PLAY_SEC, 10), 'play together');
  // a far seek lands on data the viewer does not have; cut the host's rate as soon as both play there
  await seekStep('viewer seek', viewer, 'viewer', SEEK, host, viewer, 1);
  await host.evaluate((bps) => window.popcornStreamer.room.setMaxRate(bps), THROTTLE);
  const throttledAt = Date.now();
  result.steps.throttle = { bytesPerSec: THROTTLE };

  const isCatching = (ev) => ev.some((e) => e.phase === 'catching-up' && /Catching up/.test(e.text));
  const dryMs = await waitBoth(host, viewer, throttledAt, isCatching, WAIT);
  result.steps.dry = { catchingUpAfterMs: dryMs };
  asserts.check('both paused with "Catching up"', dryMs !== null, dryMs === null ? `not within ${WAIT / 1000} s` : `after ${dryMs} ms`);
  const during = await sample(host, viewer);
  asserts.check('while catching up neither page moved', dryMs === null || !(during.host.moving || during.viewer.moving));
  await sleep(3000);

  await host.evaluate(() => window.popcornStreamer.room.setMaxRate(15_000_000));
  const releasedAt = Date.now();
  const resumeMs = await waitBoth(host, viewer, releasedAt, (ev) => ev.some((e) => e.moving), 150_000);
  asserts.check('both resumed after the data came back', resumeMs !== null);
  await sleep(1500);
  const tl = await timelines(host, viewer, releasedAt);
  const cd = { host: countdownTexts(tl.host), viewer: countdownTexts(tl.viewer) };
  result.steps.countdown = cd;
  asserts.check('both showed the "Back in" countdown', cd.host.length > 0 && cd.viewer.length > 0, `host ${JSON.stringify(cd.host)}, viewer ${JSON.stringify(cd.viewer)}`);
  const resumes = ['host', 'viewer'].map((k) => firstAfter(tl[k], releasedAt, (e) => e.moving));
  const resumeSpread = spread(resumes);
  result.steps.resume = { hostAt: resumes[0], viewerAt: resumes[1], spreadMs: resumeSpread };
  asserts.check('both resumed within 0.2 s of each other', resumeSpread !== null && resumeSpread <= 200, `${resumeSpread} ms`);

  const g = await playStretch(host, viewer, 12, 'after catching up', 3);
  asserts.check('the gap afterwards is under 50 ms (p95)', g.p95Ms !== null && g.p95Ms < 50, `p95 ${g.p95Ms} ms, max ${g.maxMs} ms`);
  await collectNotesAndCounters(host, viewer);
  setExtraSummary(() => [
    ...seekTable(),
    `Throttle ${THROTTLE} bytes/s from the host. Both "Catching up" after ${dryMs} ms. Countdown texts: host ${JSON.stringify(cd.host)}, viewer ${JSON.stringify(cd.viewer)}.`,
    `Resume: ${resumeMs} ms after the release; the two started ${resumeSpread} ms apart.`,
  ]);
}

// ---- drop -----------------------------------------------------------------------------------------

const setCut = (pages, on) => Promise.all(pages.map((p) => p.evaluate((x) => window.__fault.setCut(x), on)));

async function drop() {
  const SHORT = num('WATCH_SHORT_CUT_SEC', 10) * 1000;
  const LONG = num('WATCH_LONG_CUT_SEC', 70) * 1000;
  const SHORT_CUTS = num('WATCH_SHORT_CUTS', 1);
  const WITH_LONG = num('WATCH_DROP_LONG', 1) !== 0;
  const { host, viewer } = await setup({ faults: true });
  await startPlaying(host, viewer);
  await playStretch(host, viewer, Math.min(PLAY_SEC, 15), 'play together');
  result.steps.voiceBefore = await checkVoice(host, viewer, 'before the cuts');
  const pages = [host, viewer];
  const socketErrors = /WebSocket|ERR_(CONNECTION|INTERNET|NAME)/i;
  const reconnecting = (ev) => ev.some((e) => e.phase === 'reconnecting');
  const dropped = (ev) => ev.some((e) => e.phase === 'dropped-out');

  /** Cuts the link and holds it for holdMs (and until `untilBoth` holds on both pages, up to 40 s longer). */
  async function cutFor(holdMs, untilBoth, during) {
    const before = await sample(host, viewer);
    const cutAt = Date.now();
    if (env.WATCH_BREAK !== 'no-cut') await setCut(pages, true);
    await during?.();
    const reached = await waitBoth(host, viewer, cutAt, untilBoth, holdMs + 40_000);
    const remaining = cutAt + holdMs - Date.now();
    if (remaining > 0) await sleep(remaining);
    return { before, cutAt, reached, tl: await timelines(host, viewer, cutAt) };
  }
  async function restore(cutAt) {
    const at = Date.now();
    await setCut(pages, false);
    allowErrors(socketErrors, cutAt - 500, at + 60_000);
    return at;
  }
  async function afterRestore(label, restoredAt, before) {
    const ms = await waitBoth(host, viewer, restoredAt, (ev) => ev.some((e) => e.moving && e.phase === 'playing'), 150_000);
    asserts.check(`${label}: both playing again after the link came back`, ms !== null, ms === null ? 'not within 150 s' : `${ms} ms`);
    await sleep(1500);
    const tl = await timelines(host, viewer, restoredAt);
    const cd = { host: countdownTexts(tl.host), viewer: countdownTexts(tl.viewer) };
    asserts.check(`${label}: both showed the countdown`, cd.host.length > 0 && cd.viewer.length > 0, `host ${JSON.stringify(cd.host)}, viewer ${JSON.stringify(cd.viewer)}`);
    const s = await sample(host, viewer);
    asserts.check(`${label}: both on the same spot (within 0.5 s)`, s.both && Math.abs(s.gapMs) < 500, `gap ${r1(s.gapMs)} ms`);
    asserts.check(`${label}: the movie did not jump back`, s.host.pos >= before.host.pos - 1 && s.viewer.pos >= before.host.pos - 1, `was ${r1(before.host.pos)} s, host ${r1(s.host.pos)} s, viewer ${r1(s.viewer.pos)} s`);
    await playStretch(host, viewer, 8, `after ${label}`, 3);
    if (env.WATCH_BREAK === 'no-voice') await host.evaluate(() => window.popcornVoice.setMuted(true));
    const voiceAfter = await checkVoice(host, viewer, `${label}, after the restore`);
    // How the way back went, relative to the restore: the sync timeline and the room's connection log.
    const keep = /^(status|relays|attempt|retrying|relay-wake|peer-arrived|peer-connected|link-lost|signaling-error|connection-state)$/;
    const net = { host: await readNetLog(host, restoredAt - 15_000), viewer: await readNetLog(viewer, restoredAt - 15_000) };
    const way = {
      host: compact(tl.host, restoredAt),
      viewer: compact(tl.viewer, restoredAt),
      hostNet: net.host.filter((e) => keep.test(e.type)).map((e) => `${e.t - restoredAt} ${e.type} ${e.data ? JSON.stringify(e.data) : ''}`.trim()),
      viewerNet: net.viewer.filter((e) => keep.test(e.type)).map((e) => `${e.t - restoredAt} ${e.type} ${e.data ? JSON.stringify(e.data) : ''}`.trim()),
      linkedAfterMs: { host: firstAfter(tl.host, restoredAt, (e) => e.linked), viewer: firstAfter(tl.viewer, restoredAt, (e) => e.linked) },
    };
    // Peer connections made and their states (the fault layer's record), from 15 s before the restore.
    for (const [k, page] of [['hostPcs', host], ['viewerPcs', viewer]]) {
      way[k] = await page.evaluate((from) => (window.__fault?.log ?? []).filter((e) => e.t >= from), restoredAt - 15_000).then((xs) => xs.map((e) => `${e.t - restoredAt} ${e.ev} #${e.id}${e.state ? ` ${e.state}` : ''}${e.cut ? ' (made during the cut)' : ''}`));
    }
    for (const k of ['host', 'viewer']) if (way.linkedAfterMs[k] !== null) way.linkedAfterMs[k] -= restoredAt;
    return { restoredMs: ms, countdown: cd, way, voiceAfter };
  }

  // 1. a short cut (WATCH_SHORT_CUTS times)
  result.steps.shortCuts = [];
  for (let n = 1; n <= SHORT_CUTS; n++) {
    const label = SHORT_CUTS > 1 ? `short cut ${n}` : 'short cut';
    if (n > 1) await sleep(3000);
    // chat: one message from each side while the first cut holds
    let chat = null;
    const a = await cutFor(SHORT, reconnecting, n === 1 ? async () => { await sleep(1500); chat = await writeChatDuringCut(host, viewer); } : undefined);
    asserts.check(`${label}: reconnecting on both`, reconnecting(a.tl.host) && reconnecting(a.tl.viewer), `noticed after ${a.reached} ms`);
    asserts.check(`${label}: not "dropped out" yet`, !dropped(a.tl.host) && !dropped(a.tl.viewer));
    const restoredA = await restore(a.cutAt);
    const after = await afterRestore(label, restoredA, a.before);
    if (chat) result.steps.chatAcrossCut = await checkChatAfterCut(chat);
    result.steps.shortCuts.push({ heldMs: restoredA - a.cutAt, ...after });
  }
  result.steps.shortCut = result.steps.shortCuts[0];

  if (!WITH_LONG) {
    await collectNotesAndCounters(host, viewer);
    setExtraSummary(() => result.steps.shortCuts.map((c, i) => `Short cut ${i + 1} held ${c.heldMs} ms; both playing again ${c.restoredMs} ms after the restore (linked again: host ${c.way.linkedAfterMs.host} ms, viewer ${c.way.linkedAfterMs.viewer} ms); countdown ${JSON.stringify(c.countdown)}.`));
    return;
  }

  // 2. a long cut: "dropped out" once the seat is given up (60 s)
  await sleep(3000);
  const b = await cutFor(LONG, dropped);
  const droppedAt = ['host', 'viewer'].map((k) => {
    const t = firstAfter(b.tl[k], b.cutAt, (e) => e.phase === 'dropped-out');
    return t === null ? null : t - b.cutAt;
  });
  asserts.check('long cut: reconnecting on both first', reconnecting(b.tl.host) && reconnecting(b.tl.viewer));
  asserts.check('long cut: "dropped out" on both, after about 60 s', droppedAt.every((x) => x !== null && x >= 50_000 && x <= 90_000), `host ${droppedAt[0]} ms, viewer ${droppedAt[1]} ms after the cut`);
  const choices = { host: b.tl.host.filter((e) => e.phase === 'dropped-out').map((e) => e.choices), viewer: b.tl.viewer.filter((e) => e.phase === 'dropped-out').map((e) => e.choices) };
  asserts.check('long cut: both offered choices', choices.host.some((c) => c) && choices.viewer.some((c) => c), JSON.stringify(choices));
  const droppedText = { host: b.tl.host.find((e) => e.phase === 'dropped-out')?.text, viewer: b.tl.viewer.find((e) => e.phase === 'dropped-out')?.text };
  asserts.check('long cut: the text says dropped out', /dropped out/.test(droppedText.host ?? '') && /dropped out/.test(droppedText.viewer ?? ''), JSON.stringify(droppedText));
  // choose to wait, as a person would, then bring the link back
  for (const page of pages) {
    const wait = syncPanel(page).getByRole('button', { name: /^Wait for/ });
    if (await wait.count()) await wait.click();
  }
  const restoredB = await restore(b.cutAt);
  result.steps.longCut = { heldMs: restoredB - b.cutAt, droppedAfterMs: droppedAt, choices, ...(await afterRestore('long cut', restoredB, b.before)) };

  // no stuck states at the end
  const fin = await Promise.all(pages.map((p) => stats(p)));
  asserts.check('no stuck state: both linked and playing', fin.every((s) => s.linked && s.moving && s.phase === 'playing'), JSON.stringify(fin.map((s) => [s.phase, s.linked])));
  await collectNotesAndCounters(host, viewer);
  setExtraSummary(() => [
    ...result.steps.shortCuts.map((c, i) => `Short cut ${i + 1} held ${c.heldMs} ms; both playing again ${c.restoredMs} ms after the restore (linked again: host ${c.way.linkedAfterMs.host} ms, viewer ${c.way.linkedAfterMs.viewer} ms); countdown ${JSON.stringify(c.countdown)}.`),
    `Long cut held ${result.steps.longCut.heldMs} ms; "dropped out" after ${JSON.stringify(droppedAt)} ms (host, viewer); choices ${JSON.stringify(choices)}; both playing again ${result.steps.longCut.restoredMs} ms after the restore (linked again: host ${result.steps.longCut.way.linkedAfterMs.host} ms, viewer ${result.steps.longCut.way.linkedAfterMs.viewer} ms); countdown ${JSON.stringify(result.steps.longCut.countdown)}.`,
  ]);
}

// ---- movie ----------------------------------------------------------------------------------------

const CSV_COLUMNS = ['wallSec', 'hostPos', 'viewerPos', 'gapMs', 'bothMoving', 'hostPhase', 'viewerPhase', 'hostHeapMB', 'viewerHeapMB', 'hostPerfHeapMB', 'viewerPerfHeapMB', 'cacheMB', 'cacheWindows', 'cacheEvictions', 'hostDropped', 'hostFrames', 'viewerDropped', 'viewerFrames', 'hostNudges', 'viewerNudges', 'hostHardSeeks', 'viewerHardSeeks', 'workerRecycles'];

async function movie() {
  const MIN = env.WATCH_DURATION_MIN ? Number(env.WATCH_DURATION_MIN) : null;
  const SAMPLE_SEC = num('WATCH_SAMPLE_SEC', 5);
  const PAUSE_EVERY_MIN = num('WATCH_PAUSE_EVERY_MIN', MIN ? Math.min(20, Math.max(1, MIN / 3)) : 20);
  const HEAP_MB = num('WATCH_HEAP_GROWTH_MB', 200);
  const { host, viewer, context } = await setup();
  const cdp = { host: await context.newCDPSession(host), viewer: await context.newCDPSession(viewer) };
  const csvPath = path.join(config.OUT, 'watch-movie.csv');
  fs.writeFileSync(csvPath, toCsv(CSV_COLUMNS, []));

  const duration = await viewer.evaluate(() => window.popcornViewer?.stats().durationSec ?? 0);
  if (!(duration > 120)) throw new Error(`the movie's duration is unknown or too short (${duration})`);
  const playSec = MIN ? MIN * 60 : duration;
  result.steps.plan = { durationSec: r0(duration), playSec: r0(playSec), pauseEveryMin: PAUSE_EVERY_MIN, partial: Boolean(MIN) };
  await startPlaying(host, viewer);
  const wall0 = Date.now();
  const rows = [];
  const gaps = [];
  let lastDisturb = Date.now();
  let nextPause = wall0 + PAUSE_EVERY_MIN * 60_000;
  let seekDone = false;
  let ended = false;

  const heapMB = async (key) => {
    const h = await cdp[key].send('Runtime.getHeapUsage').catch(() => null);
    return h ? h.usedSize / 1048576 : null;
  };
  const perPage = (page) =>
    page.evaluate(() => {
      const q = document.querySelector('video')?.getVideoPlaybackQuality?.();
      const recycles = Number(/(\d+) planned recycles/.exec(document.body.innerText)?.[1] ?? Number.NaN);
      return { perf: performance.memory ? performance.memory.usedJSHeapSize / 1048576 : null, dropped: q?.droppedVideoFrames ?? null, frames: q?.totalVideoFrames ?? null, recycles, cache: window.popcornViewer?.stats?.().cache ?? null };
    });
  const sampleRow = async () => {
    const s = await sample(host, viewer);
    const [hp, vp, hs, vs] = await Promise.all([perPage(host), perPage(viewer), stats(host), stats(viewer)]);
    const row = {
      wallSec: r1((Date.now() - wall0) / 1000), hostPos: r1(s.host.pos), viewerPos: r1(s.viewer.pos), gapMs: s.both ? r1(s.gapMs) : null, bothMoving: s.both ? 1 : 0,
      hostPhase: s.host.phase, viewerPhase: s.viewer.phase, hostHeapMB: r1(await heapMB('host')), viewerHeapMB: r1(await heapMB('viewer')),
      hostPerfHeapMB: r1(hp.perf), viewerPerfHeapMB: r1(vp.perf), cacheMB: vp.cache ? r1(vp.cache.bytes / 1048576) : null, cacheWindows: vp.cache?.windows ?? null, cacheEvictions: vp.cache?.evictions ?? null,
      hostDropped: hp.dropped, hostFrames: hp.frames, viewerDropped: vp.dropped, viewerFrames: vp.frames, hostNudges: hs.rateNudges, viewerNudges: vs.rateNudges,
      hostHardSeeks: hs.hardSeeks, viewerHardSeeks: vs.hardSeeks, workerRecycles: Number.isFinite(hp.recycles) ? hp.recycles : null,
    };
    rows.push({ ...row, capMB: vp.cache ? vp.cache.capBytes / 1048576 : null });
    fs.appendFileSync(csvPath, toCsv(CSV_COLUMNS, [row]).split('\n').slice(1).join('\n'));
    // gap samples count only while both play steadily, 8 s after the last pause or seek
    if (s.both && Date.now() - lastDisturb > 8000) gaps.push(s.gapMs);
    return s;
  };

  while (Date.now() - wall0 < playSec * 1000 + 600_000) {
    await sleep(SAMPLE_SEC * 1000);
    const s = await sampleRow();
    if (s.host.phase === 'ended' && s.viewer.phase === 'ended') {
      ended = true;
      break;
    }
    const elapsed = (Date.now() - wall0) / 1000;
    if (MIN && elapsed >= playSec) break;
    if (Date.now() >= nextPause && s.both) {
      nextPause = Date.now() + PAUSE_EVERY_MIN * 60_000;
      lastDisturb = Date.now();
      await press(viewer, 'Pause');
      await sleep(20_000);
      const p = await sample(host, viewer);
      asserts.check(`pause at ${r0(elapsed / 60)} min: neither page moved`, !(p.host.moving || p.viewer.moving));
      await press(host, 'Play');
      const ms = await untilBothMoving(host, viewer, () => true);
      asserts.check(`resume after the pause at ${r0(elapsed / 60)} min`, ms !== null);
      lastDisturb = Date.now();
    }
    if (!seekDone && elapsed > playSec * 0.5 && s.both) {
      seekDone = true;
      lastDisturb = Date.now();
      const to = Math.max(0, Math.min(duration - 120, s.viewer.pos + 120));
      await syncPanel(viewer).getByLabel('Go to time').fill(clock(to));
      await syncPanel(viewer).getByRole('button', { name: 'Go', exact: true }).click();
      const ms = await untilBothMoving(host, viewer, around(to));
      result.seeks['one seek'] = { by: 'viewer', toSec: to, bothMovingWallMs: ms, host: await lastSeek(host), viewer: await lastSeek(viewer) };
      asserts.check('the seek resumed on both', ms !== null);
      lastDisturb = Date.now();
    }
  }

  if (!ended) {
    // a partial run: jump to 45 s before the end and let it play out
    await syncPanel(host).getByLabel('Go to time').fill(clock(Math.max(0, duration - 45)));
    await syncPanel(host).getByRole('button', { name: 'Go', exact: true }).click();
    lastDisturb = Date.now();
    const t0 = Date.now();
    while (Date.now() - t0 < 240_000) {
      await sleep(2000);
      const s = await sampleRow();
      if (s.host.phase === 'ended' && s.viewer.phase === 'ended') {
        ended = true;
        break;
      }
    }
  }
  const finalStates = await Promise.all([host, viewer].map((p) => p.evaluate(() => ({ phase: window.popcornSync.stats().phase, text: document.querySelector('.sync-panel .sync-state strong')?.textContent }))));
  asserts.check('"Ended" shows on both', finalStates.every((f) => f.phase === 'ended' && /Ended/.test(f.text ?? '')), JSON.stringify(finalStates));

  const g = absStats(gaps);
  result.gap.movie = g;
  asserts.check('gap p95 under 50 ms', g.p95Ms !== null && g.p95Ms < 50, `p95 ${g.p95Ms} ms, max ${g.maxMs} ms over ${g.samples} samples`);
  const col = (k) => rows.map((r) => r[k]).filter((x) => x !== null && x !== undefined);
  const growthLimited = rows.length >= 120; // 10 min at 5 s: shorter runs are mostly start-up filling
  const gr = { hostHeap: growth(col('hostHeapMB')), viewerHeap: growth(col('viewerHeapMB')), cache: growth(col('cacheMB')) };
  result.steps.growthMB = gr;
  if (growthLimited) {
    asserts.check(`host heap grew by under ${HEAP_MB} MB`, gr.hostHeap === null || gr.hostHeap < HEAP_MB, `${r1(gr.hostHeap)} MB`);
    asserts.check(`viewer heap grew by under ${HEAP_MB} MB`, gr.viewerHeap === null || gr.viewerHeap < HEAP_MB, `${r1(gr.viewerHeap)} MB`);
  }
  const cap = rows.find((r) => r.capMB)?.capMB ?? null;
  const cacheMax = Math.max(0, ...col('cacheMB'));
  asserts.check('the cache stayed within its cap', cap === null || cacheMax <= cap, `max ${r1(cacheMax)} MB of ${cap} MB`);
  const last = rows[rows.length - 1];
  result.steps.final = { samples: rows.length, droppedFrames: { host: last?.hostDropped ?? null, viewer: last?.viewerDropped ?? null }, maxHeapMB: { host: r1(Math.max(0, ...col('hostHeapMB'))), viewer: r1(Math.max(0, ...col('viewerHeapMB'))) }, maxCacheMB: r1(cacheMax), recycles: col('workerRecycles').at(-1) ?? null };
  await collectNotesAndCounters(host, viewer);
  setExtraSummary(() => [
    `Plan: ${JSON.stringify(result.steps.plan)}. ${rows.length} samples every ${SAMPLE_SEC} s in watch-movie.csv.`,
    `Heap growth (last third minus first third): ${JSON.stringify({ hostMB: r1(gr.hostHeap), viewerMB: r1(gr.viewerHeap), cacheMB: r1(gr.cache) })}${growthLimited ? '' : ' (run too short to assert)'}.`,
    `Final: ${JSON.stringify(result.steps.final)}.`,
    ...seekTable(),
  ]);
}

// ---- main -----------------------------------------------------------------------------------------

if (!env.E2E_TIMEOUT_MS) {
  config.TIMEOUT_MS = scenario === 'movie' ? (env.WATCH_DURATION_MIN ? Number(env.WATCH_DURATION_MIN) + 15 : 4 * 60) * 60_000 : 15 * 60_000;
}
await runScenario(scenario, { normal, simultaneous, catchup, drop, voice, subs: () => subsScenario({ setCut }), movie }[scenario]);
