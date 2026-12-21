// Short browser check of watching together, in real Google Chrome, muted: a host page and a viewer page
// (two pages of one browser, one room over the real signaling relays and a local WebRTC link) on the
// MOVIE_PATH test hook (?movie=/__movie). Steps, in order:
//   1. both join; the host plays the test movie; the viewer starts watching; the host presses Play;
//   2. they play together for about a minute (WATCH_PLAY_SEC, default 60);
//   3. the viewer pauses, then the host resumes;
//   4. the host seeks to about 1:00:00 (WATCH_HOST_SEEK_SEC, default 3600);
//   5. the viewer seeks to about 0:20:00 (WATCH_VIEWER_SEEK_SEC, default 1200);
//   6. a short rewind (the viewer's −10 s).
// Reported: the gap between the two pages (typical and max, measured at one shared instant through
// window.popcornSync), seek-to-playing times on both sides (with the viewer's first-window and append
// times), the notes each page showed, the sync counters and any console or page errors. Everything is
// closed afterwards (browser, preview server).
//
//   npm run build
//   npm install --no-save playwright-core@1.66.1
//   MOVIE_PATH=/path/to/movie.mkv node scripts/watch-check.mjs
//
// Needs a movie longer than the host's seek target (use the full file). Environment, as in e2e.mjs:
// MOVIE_PATH, E2E_URL, E2E_PORT (default 4199), E2E_OUT (default <temp>/popcornsync-watch),
// E2E_HEADLESS=1, E2E_CHANNEL (chrome), E2E_RELAYS; plus WATCH_PLAY_SEC, WATCH_HOST_SEEK_SEC,
// WATCH_VIEWER_SEEK_SEC. Chrome always starts with --mute-audio and both videos are muted as well.
//
// Exit code 0 = PASS, 1 = FAIL, 2 = could not start.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const OUT = path.resolve(env.E2E_OUT || path.join(os.tmpdir(), 'popcornsync-watch'));
const PORT = Number(env.E2E_PORT || 4199);
const BASE_URL = env.E2E_URL || `http://localhost:${PORT}/`;
const HEADLESS = env.E2E_HEADLESS === '1';
const CHANNEL = env.E2E_CHANNEL || 'chrome';
const PLAY_SEC = Number(env.WATCH_PLAY_SEC || 60);
const HOST_SEEK_SEC = Number(env.WATCH_HOST_SEEK_SEC || 3600);
const VIEWER_SEEK_SEC = Number(env.WATCH_VIEWER_SEEK_SEC || 1200);
const AFTER_SEEK_PLAY_SEC = 10;
const TIMEOUT_MS = Number(env.E2E_TIMEOUT_MS || 600_000);

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r0 = (n) => (typeof n === 'number' ? Math.round(n) : n);
const r1 = (n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n);
const clock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s) % 60).padStart(2, '0')}`;
const die = (msg) => {
  console.error(`watch-check: ${msg}`);
  process.exit(2);
};

let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch {
  die('playwright-core is not installed. Run: npm install --no-save playwright-core@1.66.1');
}
if (!env.E2E_URL) {
  if (!env.MOVIE_PATH || !fs.existsSync(env.MOVIE_PATH)) die('set MOVIE_PATH to an existing MKV (HEVC + E-AC-3 or AC-3).');
  if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) die('no build found; run npm run build first.');
}
fs.mkdirSync(OUT, { recursive: true });

let server = null;
let browser = null;
const result = { verdict: 'FAIL', reasons: [], notes: [], steps: {}, gap: {}, seeks: {}, shownNotes: {}, counters: {}, consoleErrors: [] };

async function cleanup() {
  if (browser) {
    const b = browser;
    browser = null;
    await Promise.race([b.close().catch(() => undefined), sleep(10_000)]);
  }
  if (server) {
    server.kill();
    server = null;
  }
}

// Ctrl-C or a kill: close Chrome and stop the preview server before leaving.
for (const sig of ['SIGINT', 'SIGTERM']) {
  process.on(sig, async () => {
    console.error(`watch-check: ${sig}, cleaning up`);
    await cleanup();
    process.exit(130);
  });
}

const watchdog = setTimeout(async () => {
  result.reasons.push(`the whole run timed out after ${TIMEOUT_MS / 1000} s`);
  finish();
  await cleanup();
  process.exit(1);
}, TIMEOUT_MS);

async function startServer() {
  if (await fetch(BASE_URL).then(() => true, () => false)) throw new Error(`${BASE_URL} is already in use; stop that server or pick another E2E_PORT`);
  const log = fs.createWriteStream(path.join(OUT, 'preview.log'));
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  server = spawn(process.execPath, [vite, 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock'], { cwd: root, env: { ...env }, stdio: ['ignore', 'pipe', 'pipe'] });
  server.stdout.pipe(log);
  server.stderr.pipe(log);
  let exited = null;
  server.on('exit', (code) => (exited = code));
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`vite preview exited with code ${exited}`);
    try {
      const res = await fetch(new URL('__movie', BASE_URL), { headers: { Range: 'bytes=0-3' } });
      if (res.status === 206) return;
    } catch {
      // not up yet
    }
    await sleep(300);
  }
  throw new Error('vite preview did not come up within 30 s');
}

function watchPage(page, label) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const at = m.location()?.url ? ` (${new URL(m.location().url).pathname})` : '';
    if (at === ' (/favicon.ico)') return;
    result.consoleErrors.push(`${label} console: ${m.text()}${at}`);
  });
  page.on('pageerror', (e) => result.consoleErrors.push(`${label} pageerror: ${e.message}`));
}

async function joinRoomPanel(page, room, pass, name, role) {
  const panel = page.locator('section.stream-dev');
  await panel.getByLabel('Room').fill(room);
  await panel.getByLabel('Passphrase').fill(pass);
  await panel.getByLabel('Name').fill(name);
  await panel.getByLabel('Role').selectOption(role);
  await panel.getByRole('button', { name: 'Join', exact: true }).click();
}

const muteAll = (page) => page.evaluate(() => document.querySelectorAll('video').forEach((v) => (v.muted = true)));
const syncPanel = (page) => page.locator('section.stream-dev .sync-panel');
const press = (page, name) => syncPanel(page).getByRole('button', { name, exact: true }).click();
const stats = (page) => page.evaluate(() => window.popcornSync?.stats() ?? null);

/** Both pages' positions at one shared instant (the host's clock). */
async function sample(host, viewer) {
  const h = await host.evaluate(() => {
    const s = window.popcornSync.stats();
    return { t: s.sharedNowMs, pos: window.popcornSync.positionAt(s.sharedNowMs), moving: s.moving, phase: s.phase };
  });
  const v = await viewer.evaluate((t) => {
    const s = window.popcornSync.stats();
    return { pos: window.popcornSync.positionAt(t), moving: s.moving, phase: s.phase, err: s.errorBoundMs };
  }, h.t);
  return { host: h, viewer: v, gapMs: (v.pos - h.pos) * 1000, both: h.moving && v.moving };
}

/** Samples every second for sec seconds; returns the gap numbers while both were moving. */
async function playStretch(host, viewer, sec, label) {
  const gaps = [];
  for (let i = 0; i < sec; i++) {
    await sleep(1000);
    const s = await sample(host, viewer);
    if (s.both) gaps.push(s.gapMs);
  }
  const abs = gaps.map(Math.abs).sort((a, b) => a - b);
  const g = { samples: abs.length, p50Ms: abs.length ? r1(abs[Math.floor(abs.length / 2)]) : null, p95Ms: abs.length ? r1(abs[Math.min(abs.length - 1, Math.floor(abs.length * 0.95))]) : null, maxMs: abs.length ? r1(abs[abs.length - 1]) : null };
  result.gap[label] = g;
  return g;
}

/** Waits until both pages move with positions for which near(pos) holds; returns the wall ms, or null. */
async function untilBothMoving(host, viewer, near, maxMs = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const s = await sample(host, viewer);
    if (s.both && near(s.host.pos) && near(s.viewer.pos)) return Date.now() - t0;
    await sleep(100);
  }
  return null;
}
const around = (sec, slack = 20) => (pos) => pos >= sec - 1 && pos <= sec + slack;

const lastSeek = async (page) => {
  const s = await stats(page);
  return s?.seeks?.length ? s.seeks[s.seeks.length - 1] : null;
};

async function seekStep(label, who, other, whoName, toSec, host, viewer) {
  const panel = syncPanel(who);
  await panel.getByLabel('Go to time').fill(clock(toSec));
  const t0 = Date.now();
  await panel.getByRole('button', { name: 'Go', exact: true }).click();
  const wallMs = await untilBothMoving(host, viewer, around(toSec));
  await sleep(500);
  result.seeks[label] = { by: whoName, toSec, bothMovingWallMs: wallMs, host: await lastSeek(host), viewer: await lastSeek(viewer) };
  if (wallMs === null) result.reasons.push(`${label}: the two did not play again within 60 s`);
  else await playStretch(host, viewer, AFTER_SEEK_PLAY_SEC, `after ${label}`);
  return t0;
}

async function run() {
  if (!env.E2E_URL) await startServer();
  browser = await chromium.launch({
    channel: CHANNEL,
    headless: HEADLESS,
    // --mute-audio is in Playwright's default arguments (kept: no ignoreDefaultArgs here).
    // The host page sits behind the viewer's: without these, Chrome runs its timers about once a second
    // (hidden or occluded), and the host is the time base.
    args: [
      '--mute-audio',
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
    ],
  });
  result.environment = { chrome: browser.version(), os: `${os.platform()} ${os.release()}` };
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const relays = env.E2E_RELAYS ? `&relays=${encodeURIComponent(env.E2E_RELAYS)}` : '';
  const room = `watch-${crypto.randomBytes(6).toString('hex')}`;
  const pass = crypto.randomBytes(12).toString('hex');

  // 1. host: join, play the test movie (sync attaches: the host's player waits for Play)
  const host = await context.newPage();
  watchPage(host, 'host');
  await host.goto(new URL(`?movie=/__movie&tabs=0${relays}`, BASE_URL).href);
  await joinRoomPanel(host, room, pass, 'Host', 'host');
  await host.getByRole('button', { name: /Play test movie/ }).click();
  for (const t = Date.now(); ; ) {
    const alert = host.locator('.error[role="alert"]');
    if (await alert.count()) {
      const tryAnyway = host.getByRole('button', { name: 'Try anyway' });
      if (await tryAnyway.count()) {
        result.notes.push('The host page refused HDR10; clicked "Try anyway".');
        await tryAnyway.click();
        await sleep(500);
        continue;
      }
      throw new Error(`the host page stopped with: ${(await alert.first().innerText()).replace(/\s+/g, ' ').trim()}`);
    }
    if (await host.evaluate(() => Boolean(window.popcornSync && window.popcornStreamer))) break;
    if (Date.now() - t > 150_000) throw new Error('the host page did not start within 150 s');
    await sleep(500);
  }
  await muteAll(host);

  // viewer: join, start watching (joins at the host's state)
  const viewer = await context.newPage();
  watchPage(viewer, 'viewer');
  await viewer.goto(new URL(`?movie=/__movie&tabs=0&hdr=ignore${relays}`, BASE_URL).href);
  await joinRoomPanel(viewer, room, pass, 'Viewer', 'viewer');
  await viewer.locator('section.stream-dev').getByText(/Status: connected/).waitFor({ timeout: 90_000 });
  await viewer.getByRole('button', { name: 'Start watching' }).click();
  for (const t = Date.now(); ; ) {
    const s = await stats(viewer);
    if (s?.linked && s.clockReady && s.phase === 'paused') break;
    if (Date.now() - t > 120_000) throw new Error(`the viewer did not join the host's state within 120 s (${JSON.stringify(s?.phase)})`);
    await sleep(300);
  }
  await muteAll(viewer);

  // 2. the host presses Play; both play for about a minute
  const t0 = Date.now();
  await press(host, 'Play');
  const startMs = await untilBothMoving(host, viewer, () => true);
  result.steps.start = { bothMovingWallMs: startMs };
  if (startMs === null) throw new Error('the two did not start playing within 60 s');
  await playStretch(host, viewer, PLAY_SEC, 'play together');
  result.steps.play = { wallSec: r1((Date.now() - t0) / 1000) };

  // 3. the viewer pauses, then the host resumes
  await press(viewer, 'Pause');
  await sleep(3000);
  const paused = await sample(host, viewer);
  result.steps.pause = { hostPhase: paused.host.phase, viewerPhase: paused.viewer.phase, positionsApartMs: r1(Math.abs(paused.gapMs)), anyMoving: paused.host.moving || paused.viewer.moving };
  if (paused.host.moving || paused.viewer.moving) result.reasons.push('after the viewer paused, a page was still playing');
  const resumeAt = paused.host.pos;
  await press(host, 'Play');
  const resumeMs = await untilBothMoving(host, viewer, around(resumeAt));
  result.steps.resume = { bothMovingWallMs: resumeMs };
  if (resumeMs === null) result.reasons.push('after the host pressed Play, the two did not resume');
  await playStretch(host, viewer, 5, 'after resume');

  // 4. the host seeks to about 1:00:00; 5. the viewer seeks to about 0:20:00
  await seekStep('host seek', host, viewer, 'host', HOST_SEEK_SEC, host, viewer);
  await seekStep('viewer seek', viewer, host, 'viewer', VIEWER_SEEK_SEC, host, viewer);

  // 6. a short rewind (−10 s on the viewer)
  const before = await sample(host, viewer);
  await press(viewer, '−10 s');
  const rwMs = await untilBothMoving(host, viewer, around(before.host.pos - 10, 5));
  await sleep(300);
  const after = await sample(host, viewer);
  result.seeks['short rewind'] = { by: 'viewer', fromSec: r1(before.host.pos), toSec: r1(after.host.pos), bothMovingWallMs: rwMs, host: await lastSeek(host), viewer: await lastSeek(viewer) };
  await playStretch(host, viewer, 5, 'after rewind');

  for (const [label, page] of [['host', host], ['viewer', viewer]]) {
    result.shownNotes[label] = await page.evaluate(() => window.popcornSync.notes().map((n) => n.text));
    const s = await stats(page);
    result.counters[label] = { rateNudges: s.rateNudges, hardSeeks: s.hardSeeks, driftSeeks: s.driftSeeks, resyncs: s.resyncs, mismatches: s.mismatches, clockErrorBoundMs: r1(s.errorBoundMs), offsetMs: r1(s.offsetMs), ownGap: s.gap };
  }
  const viewerReport = await viewer.evaluate(() => window.popcornViewer?.stats());
  result.viewerWaits = viewerReport?.waits ?? [];
}

function judge() {
  const g = result.gap['play together'];
  if (g && g.maxMs !== null && g.maxMs > 200) result.reasons.push(`the gap reached ${g.maxMs} ms while playing together (limit 200)`);
  for (const [label, s] of Object.entries(result.seeks)) {
    if (s.bothMovingWallMs === null) result.reasons.push(`${label}: did not resume`);
  }
  if (result.consoleErrors.length) result.reasons.push(`console errors: ${result.consoleErrors.slice(0, 5).join(' | ').slice(0, 600)}`);
  result.reasons = [...new Set(result.reasons)];
  result.verdict = result.reasons.length ? 'FAIL' : 'PASS';
}

function summary() {
  const lines = [`## Watching together in Chrome: ${result.verdict}`, ''];
  if (result.reasons.length) lines.push(...result.reasons.map((x) => `- ${x}`), '');
  lines.push(`Chrome ${result.environment?.chrome ?? '?'} on ${result.environment?.os ?? '?'}`, '');
  lines.push('| Stretch | Gap p50 | p95 | max | samples |', '| --- | --- | --- | --- | --- |');
  for (const [k, g] of Object.entries(result.gap)) lines.push(`| ${k} | ${g.p50Ms} ms | ${g.p95Ms} ms | ${g.maxMs} ms | ${g.samples} |`);
  lines.push('', '| Seek | Both moving (wall) | Host ready / playing | Viewer first window / appended / ready / playing |', '| --- | --- | --- | --- |');
  const t = (s) => (s ? `${r0(s.readyMs)} / ${r0(s.playingMs)} ms` : 'n/a');
  const tv = (s) => (s ? `${r0(s.firstWindowMs)} / ${r0(s.appendedMs)} / ${r0(s.readyMs)} / ${r0(s.playingMs)} ms` : 'n/a');
  for (const [k, s] of Object.entries(result.seeks)) lines.push(`| ${k} (${s.by}, to ${clock(s.toSec)}) | ${s.bothMovingWallMs} ms | ${t(s.host)} | ${tv(s.viewer)} |`);
  lines.push('', `Start: both moving ${result.steps.start?.bothMovingWallMs} ms after Play. Pause: ${JSON.stringify(result.steps.pause)}. Resume: ${result.steps.resume?.bothMovingWallMs} ms.`);
  lines.push('', `Notes shown: host ${JSON.stringify(result.shownNotes.host ?? [])}; viewer ${JSON.stringify(result.shownNotes.viewer ?? [])}`);
  lines.push('', `Counters: ${JSON.stringify(result.counters)}`);
  lines.push('', `Console errors: ${result.consoleErrors.length ? result.consoleErrors.join(' | ') : 'none'}`);
  return lines.join('\n');
}

let finished = false;
function finish() {
  if (finished) return;
  finished = true;
  judge();
  const md = summary();
  fs.writeFileSync(path.join(OUT, 'watch-report.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(OUT, 'watch-summary.md'), md);
  console.log(md);
  console.log(`${result.verdict}. Outputs in ${OUT}`);
}

try {
  await run();
} catch (e) {
  result.reasons.push(`run error: ${e?.message ?? e}`);
}
clearTimeout(watchdog);
finish();
await cleanup();
process.exit(result.verdict === 'PASS' ? 0 : 1);
