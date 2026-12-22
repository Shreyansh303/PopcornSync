// The `subs` scenario of scripts/watch-check.mjs: subtitles while the movie plays and streams.
//
// The host adds a made-up file with one numbered cue a second, so every second of any movie has a known
// text. Each page notes what its picture shows on every frame (from the DOM, not from the app's state)
// with the wall time and its own movie position. Both pages must show each cue at the same moment, and
// within 50 ms (plus a frame) of its time in the movie: while playing, with the timing moved, after a far
// seek and after a drop of the link; at once while paused.
//
// WATCH_BREAK=late (the viewer's own copy of the timing is moved behind the app's back) or no-subs (the
// viewer turns them off) breaks it on purpose: the run must FAIL.
import {
  allowErrors, around, asserts, clock, collectNotesAndCounters, press, r1, result, setExtraSummary, setup, sleep, startPlaying, syncPanel, untilBothMoving,
} from './watch-lib.mjs';
import { absStats } from './watch-stats.mjs';

const env = process.env;
const num = (name, dflt) => (env[name] !== undefined && env[name] !== '' ? Number(env[name]) : dflt);
/** How far from its time a cue may come: 50 ms and one frame of a 60 Hz screen. */
const LATE_MS = 67;
/** How far apart the two screens may be: both may be off by that much in sync too. */
const APART_MS = 100;

const stamp = (s) => `${clock(s).padStart(8, '0')},000`;
/** One cue a second, shown for 0.8 s: "cue 12" from 12.0 to 12.8. */
const numbered = (n) => Array.from({ length: n }, (_, i) => `${i + 1}\n${stamp(i)} --> ${stamp(i).replace(/000$/, '800')}\ncue ${i}\n`).join('\n');

const LOG_SCRIPT = () => {
  const log = (window.__subsLog = []);
  let last; // what is up already when this starts is not a cue coming up
  window.__subsFrames = 0;
  const look = () => {
    window.__subsFrames++;
    const text = [...document.querySelectorAll('.subs-lines p')].map((p) => p.textContent).join('|');
    if (last !== undefined && text !== last) {
      const s = window.popcornSync.stats();
      log.push({ t: Date.now(), pos: window.popcornSync.positionAt(s.sharedNowMs), moving: s.moving, text });
    }
    last = text;
    requestAnimationFrame(look);
  };
  look();
};
const onScreen = (page) => page.evaluate(() => [...document.querySelectorAll('.subs-lines p')].map((p) => p.textContent).join('|'));
const subs = (page) => page.evaluate(() => window.popcornSubs.state());

async function until(fn, ms) {
  for (const t = Date.now(); Date.now() - t < ms; await sleep(50)) if (await fn()) return Date.now() - t;
  return null;
}

/** Plays for sec seconds and compares every cue that came up on both screens meanwhile. */
async function compare(host, viewer, label, sec, offsetMs, rows) {
  const from = Date.now();
  const frames = () => Promise.all([host, viewer].map((p) => p.evaluate(() => window.__subsFrames)));
  // The movie's own frames: a laptop that can't keep up shows here, and then the two screens drift apart.
  const movie = () => Promise.all([host, viewer].map((p) => p.evaluate(() => {
    const q = document.querySelector('video')?.getVideoPlaybackQuality();
    return [q?.droppedVideoFrames ?? 0, q?.totalVideoFrames ?? 0];
  })));
  const [before, movieBefore] = [await frames(), await movie()];
  await sleep(sec * 1000);
  const dropped = (await movie()).map(([d, n], i) => `${d - movieBefore[i][0]}/${n - movieBefore[i][1]}`);
  const fps = (await frames()).map((n, i) => Math.round((n - before[i]) / sec));
  // Without this the check would blame the app for a page that Chrome isn't drawing.
  asserts.check(`${label}: both pages are being drawn`, Math.min(...fps) >= 20, `${fps[0]} and ${fps[1]} frames a second`);
  const [h, v] = await Promise.all([host, viewer].map((p) => p.evaluate((from) => window.__subsLog.filter((e) => e.t >= from && e.moving && /^cue \d+$/.test(e.text)), from)));
  const late = (e) => (e.pos - Number(e.text.slice(4))) * 1000 - offsetMs;
  const pairs = h.flatMap((a) => v.filter((b) => b.text === a.text).slice(0, 1).map((b) => b.t - a.t));
  const row = { label, dropped, cues: pairs.length, apart: absStats(pairs), lateHost: absStats(h.map(late)), lateViewer: absStats(v.map(late)) };
  row.each = [h, v].map((side) => side.map((e) => ({ cue: Number(e.text.slice(4)), lateMs: Math.round(late(e)), afterStartMs: e.t - from })));
  rows.push(row);
  asserts.check(`${label}: the cues came up on both screens`, pairs.length >= sec - 3, `${pairs.length} in ${sec} s`);
  asserts.check(`${label}: at the same moment (p95 within ${APART_MS} ms)`, pairs.length > 0 && row.apart.p95Ms <= APART_MS, `p95 ${row.apart.p95Ms} ms`);
  for (const [who, l] of [['host', row.lateHost], ['viewer', row.lateViewer]]) asserts.check(`${label}: within ${LATE_MS} ms of their time at the ${who} (p95)`, l.samples > 0 && l.p95Ms <= LATE_MS, `p95 ${l.p95Ms} ms, max ${l.maxMs} ms`);
}

export async function subsScenario({ setCut }) {
  const SEC = num('WATCH_SUBS_SEC', 12);
  const SEEK = num('WATCH_SUBS_SEEK_SEC', 1800);
  const { host, viewer } = await setup({ faults: true, windows: true });
  const pages = [host, viewer];
  const rows = [];
  await startPlaying(host, viewer);

  // The movie's own .srt, if the server has one, is on both without anyone doing anything.
  const own = await host.evaluate(async () => (await fetch('/__subs')).status === 200);
  if (own) {
    const same = await until(async () => {
      const [a, b] = await Promise.all(pages.map(subs));
      return a.file?.ready && b.file?.ready && a.file.id === b.file.id;
    }, 30_000);
    const seen = await subs(viewer);
    asserts.check('the .srt beside the movie is on both by itself', same !== null, `${seen.file?.cues ?? 0} cues`);
  }

  const added = Date.now();
  await host.evaluate((text) => window.popcornSubs.add('numbered.en.srt', text), numbered(num('WATCH_SUBS_CUES', 10_000)));
  const id = (await subs(host)).file.id;
  const arrived = await until(async () => {
    const s = await subs(viewer);
    return s.file?.id === id && s.file.ready;
  }, 60_000);
  result.steps.transfer = { bytes: (await subs(host)).file.size, ms: arrived === null ? null : Date.now() - added };
  asserts.check('the file reached the viewer while the movie streams', arrived !== null, `${result.steps.transfer.bytes} bytes in ${result.steps.transfer.ms} ms`);
  if (env.WATCH_BREAK === 'no-subs') await viewer.keyboard.press('c');
  if (env.WATCH_BREAK === 'late') await viewer.evaluate(() => { const real = window.HTMLMediaElement.prototype; const d = Object.getOwnPropertyDescriptor(real, 'currentTime'); const q = document.querySelector('video'); Object.defineProperty(q, 'currentTime', { get: () => d.get.call(q) - 0.3, set: (x) => d.set.call(q, x), configurable: true }); });
  for (const p of pages) await p.evaluate(LOG_SCRIPT);
  await compare(host, viewer, 'playing', SEC, 0, rows);

  // The viewer moves the timing: for both.
  await viewer.evaluate(() => window.popcornSubs.retime(300));
  asserts.check('the viewer’s timing reaches the host', (await until(async () => (await subs(host)).offsetMs === 300, 5000)) !== null);
  await sleep(1000);
  await compare(host, viewer, 'timing 0.3 s later', 8, 300, rows);

  // Paused: the same picture, the same text, and the timing applies at once.
  await press(host, 'Pause');
  await sleep(1500);
  const texts = await Promise.all(pages.map(onScreen));
  asserts.check('paused: the same text on both', texts[0] === texts[1], JSON.stringify(texts));
  await host.evaluate(() => window.popcornSubs.retime(1000));
  const moved = await until(async () => {
    const [a, b] = await Promise.all(pages.map(onScreen));
    return a === b && a !== texts[0];
  }, 3000);
  asserts.check('paused: moving the timing changes both', moved !== null || texts[0] === '', JSON.stringify(await Promise.all(pages.map(onScreen))));
  await host.evaluate(() => window.popcornSubs.reset());
  await press(host, 'Play');
  await untilBothMoving(host, viewer, () => true);

  // A far seek.
  await syncPanel(viewer).getByLabel('Go to time').fill(clock(SEEK));
  await syncPanel(viewer).getByRole('button', { name: 'Go', exact: true }).click();
  asserts.check('both play after the seek', (await untilBothMoving(host, viewer, around(SEEK))) !== null);
  await sleep(1000);
  await compare(host, viewer, 'after a seek', 8, 0, rows);

  // The link drops; the timing is changed meanwhile.
  const cutAt = Date.now();
  await setCut(pages, true);
  await sleep(2000);
  await viewer.evaluate(() => window.popcornSubs.retime(200));
  await sleep(4000);
  await setCut(pages, false);
  const back = await until(async () => (await subs(host)).offsetMs === 200 && (await host.evaluate(() => window.popcornSync.stats().moving)) && (await viewer.evaluate(() => window.popcornSync.stats().moving)), 60_000);
  allowErrors(/WebSocket|ERR_(CONNECTION|INTERNET|NAME)/i, cutAt - 500, Date.now() + 1000);
  asserts.check('after a drop: playing again, with the timing changed meanwhile', back !== null, `${back} ms after the restore`);
  await sleep(2000);
  await compare(host, viewer, 'after a drop', 8, 200, rows);

  await viewer.evaluate(() => window.popcornSubs.remove());
  asserts.check('removed for both', (await until(async () => !(await onScreen(host)) && !(await onScreen(viewer)) && !(await subs(host)).file, 5000)) !== null);

  await collectNotesAndCounters(host, viewer);
  result.steps.subs = rows;
  setExtraSummary(() => [
    `Transfer beside the movie: ${result.steps.transfer.bytes} bytes in ${r1(result.steps.transfer.ms / 1000)} s.`,
    '',
    '| Subtitles | Cues on both | Apart p50 / p95 / max | From their time, host p95 / max | viewer p95 / max | Movie frames dropped, host, viewer |',
    '| --- | --- | --- | --- | --- | --- |',
    ...rows.map((r) => `| ${r.label} | ${r.cues} | ${r.apart.p50Ms} / ${r.apart.p95Ms} / ${r.apart.maxMs} ms | ${r.lateHost.p95Ms} / ${r.lateHost.maxMs} ms | ${r.lateViewer.p95Ms} / ${r.lateViewer.maxMs} ms | ${r.dropped.join(', ')} |`),
  ]);
}
