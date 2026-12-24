// Shared harness of the watch checks (scripts/watch-check.mjs): the preview server, one Chrome (muted) with
// a host page and a viewer page in one room, the sampling of the gap between the two pages, a timeline
// monitor in each page, error collection, the report files and the cleanup (also on SIGINT/SIGTERM and on
// the overall timeout). Pure number helpers are in watch-stats.mjs (unit tested).
//
// Environment: MOVIE_PATH, E2E_URL, E2E_PORT (default 4199), E2E_OUT (default <temp>/popcornsync-watch),
// E2E_HEADLESS=1, E2E_CHANNEL (chrome), E2E_RELAYS, E2E_TIMEOUT_MS. Chrome always starts with --mute-audio and
// every video is muted as well.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { absStats, createAssertions } from './watch-stats.mjs';

export const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
export const config = {
  OUT: path.resolve(env.E2E_OUT || path.join(os.tmpdir(), 'popcornsync-watch')),
  PORT: Number(env.E2E_PORT || 4199),
  HEADLESS: env.E2E_HEADLESS === '1',
  CHANNEL: env.E2E_CHANNEL || 'chrome',
  TIMEOUT_MS: Number(env.E2E_TIMEOUT_MS || 600_000),
};
config.BASE_URL = env.E2E_URL || `http://localhost:${config.PORT}/`;

export const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
export const r0 = (n) => (typeof n === 'number' ? Math.round(n) : n);
export const r1 = (n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n);
export const clock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s) % 60).padStart(2, '0')}`;
export const die = (msg) => {
  console.error(`watch-check: ${msg}`);
  process.exit(2);
};

export const result = { scenario: 'normal', verdict: 'FAIL', reasons: [], notes: [], steps: {}, gap: {}, seeks: {}, shownNotes: {}, counters: {}, consoleErrors: [], assertions: [] };
export const asserts = createAssertions();
result.assertions = asserts.items;

let server = null;
let browser = null;
let context = null;
let errorWindows = [];
const rawErrors = [];
/** A page in a window of its own, half beside the first one. */
async function newWindow(first) {
  const own = await context.newCDPSession(first);
  const { targetInfo } = await own.send('Target.getTargetInfo');
  const all = await browser.newBrowserCDPSession();
  const opened = context.waitForEvent('page');
  await all.send('Target.createTarget', { url: 'about:blank', newWindow: true, browserContextId: targetInfo.browserContextId });
  return opened;
}

export const getBrowserParts = () => ({ browser, context });

/** Console errors matching `re` raised between now and `ms` from now (plus graceThreshold) are expected (a deliberate link cut). */
export function allowErrors(re, fromWall, toWall) {
  errorWindows.push({ re, fromWall, toWall });
}

export async function cleanup() {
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

let watchdog = null;
/** Registers SIGINT/SIGTERM cleanup and the overall timeout (which reports what it has and leaves with 1). */
export function guard() {
  for (const sig of ['SIGINT', 'SIGTERM']) {
    process.on(sig, async () => {
      console.error(`watch-check: ${sig}, cleaning up`);
      await cleanup();
      process.exit(130);
    });
  }
  watchdog = setTimeout(async () => {
    result.reasons.push(`the whole run timed out after ${config.TIMEOUT_MS / 1000} s`);
    finish();
    await cleanup();
    process.exit(1);
  }, config.TIMEOUT_MS);
}

async function startServer() {
  const { BASE_URL, PORT, OUT } = config;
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
    // One of the public relays is down: not the app's doing. With all of them down the two would not meet.
    if (/^WebSocket connection to 'wss:/.test(m.text())) return;
    rawErrors.push({ wall: Date.now(), text: `${label} console: ${m.text()}${at}` });
  });
  page.on('pageerror', (e) => rawErrors.push({ wall: Date.now(), text: `${label} pageerror: ${e.message}` }));
}

async function joinRoomPanel(page, room, pass, name, role) {
  const panel = page.locator('section.stream-dev');
  await panel.getByLabel('Room').fill(room);
  await panel.getByLabel('Passphrase').fill(pass);
  await panel.getByLabel('Name').fill(name);
  await panel.getByLabel('Role').selectOption(role);
  await panel.getByRole('button', { name: 'Join', exact: true }).click();
}

/**
 * The fake microphone's signal, a WAV file written at run time: speech-like (harmonics with vibrato in
 * syllable bursts, 1.3 s talking and 0.7 s pause). Every check uses it: no real microphone is opened.
 */
export function writeFakeVoice(file) {
  const rate = 48000;
  const n = rate * 20;
  const buf = Buffer.alloc(44 + n * 2);
  buf.write('RIFF', 0);
  buf.writeUInt32LE(36 + n * 2, 4);
  buf.write('WAVEfmt ', 8);
  buf.writeUInt32LE(16, 16);
  buf.writeUInt16LE(1, 20); // PCM
  buf.writeUInt16LE(1, 22); // mono
  buf.writeUInt32LE(rate, 24);
  buf.writeUInt32LE(rate * 2, 28);
  buf.writeUInt16LE(2, 32);
  buf.writeUInt16LE(16, 34);
  buf.write('data', 36);
  buf.writeUInt32LE(n * 2, 40);
  for (let i = 0; i < n; i++) {
    const t = i / rate;
    if (t % 2 >= 1.3) continue;
    const f0 = 180 + 25 * Math.sin(2 * Math.PI * 5 * t) + 40 * Math.sin(2 * Math.PI * 0.3 * t);
    let x = 0;
    for (let h = 1; h <= 6; h++) x += Math.sin(2 * Math.PI * f0 * h * t + h) / h;
    buf.writeInt16LE(Math.round(x * 0.2 * (0.55 + 0.45 * Math.sin(2 * Math.PI * 4 * t)) * 32767), 44 + i * 2);
  }
  fs.writeFileSync(file, buf);
  return file;
}

export const muteAll = (page) => page.evaluate(() => document.querySelectorAll('video').forEach((v) => (v.muted = true)));
export const syncPanel = (page) => page.locator('section.stream-dev .sync-panel');
export const press = (page, name) => syncPanel(page).getByRole('button', { name, exact: true }).click();
export const stats = (page) => page.evaluate(() => window.popcornSync?.stats() ?? null);

// A fault layer for the "link drop" scenario, injected into both pages before the app starts. It is part
// of the check, not of the app: it records every RTCPeerConnection and WebSocket the page makes, and
// window.__fault.cut(true) closes them all and turns every new WebSocket into one to a dead local address
// (so signaling cannot bring the link back), until window.__fault.cut(false).
const FAULT_SCRIPT = () => {
  const pcs = new Set();
  const sockets = new Set();
  const fault = (window.__fault = { cut: false, cuts: 0, cutAt: null, restoredAt: null, log: [] });
  const note = (ev, data) => {
    fault.log.push({ t: Date.now(), ev, ...data });
    if (fault.log.length > 2000) fault.log.shift();
  };
  let pcSeq = 0;
  const RPC = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends RPC {
    constructor(...a) {
      super(...a);
      pcs.add(this);
      const id = ++pcSeq;
      note('pc-new', { id, cut: fault.cut });
      this.addEventListener('connectionstatechange', () => note('pc-state', { id, state: this.connectionState }));
      if (fault.cut) queueMicrotask(() => this.close());
    }
  };
  const WS = window.WebSocket;
  window.WebSocket = class extends WS {
    constructor(url, protocols) {
      super(fault.cut ? 'wss://127.0.0.1:9/' : url, protocols); // wss: the site's own rules allow no ws:
      sockets.add(this);
    }
  };
  fault.setCut = (on) => {
    fault.cut = on;
    if (on) {
      fault.cuts++;
      fault.cutAt = Date.now();
      for (const pc of pcs) pc.close();
      for (const s of sockets) s.close();
    } else fault.restoredAt = Date.now();
    return fault.cuts;
  };
};

/** The timeline monitor: records each change of phase, moving flag and the panel's state text with Date.now(). */
const MONITOR_SCRIPT = () => {
  if (window.__mon) return;
  const m = (window.__mon = { events: [], last: '' });
  setInterval(() => {
    const s = window.popcornSync?.stats();
    if (!s) return;
    const text = document.querySelector('.sync-panel .sync-state strong')?.textContent ?? '';
    const choices = window.popcornSync.view().choices.join('+');
    const digest = window.popcornSync.state?.().digest ?? '';
    const key = `${s.phase}|${s.moving}|${text}|${choices}|${s.linked}|${s.clockReady}|${digest}`;
    if (key === m.last) return;
    m.last = key;
    m.events.push({ t: Date.now(), phase: s.phase, moving: s.moving, text, choices, linked: s.linked, clockReady: s.clockReady, digest });
    if (m.events.length > 4000) m.events.shift();
  }, 20);
};
export const installMonitor = (page) => page.evaluate(MONITOR_SCRIPT);
export const readMonitor = (page) => page.evaluate(() => window.__mon?.events ?? []);
/** The room's connection log entries (see popcornSync.netLog) from wall ms `since`, as { t, type, data }. */
export const readNetLog = (page, since = 0) =>
  page.evaluate((since) => (window.popcornSync?.netLog?.() ?? []).map((e) => ({ t: Date.parse(e.time), type: e.type, data: e.data })).filter((e) => e.t >= since), since);

/** Both pages' positions at one shared instant (the host's clock). */
export async function sample(host, viewer) {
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

/** Samples every second for sec seconds (skipping the first skipSec); returns the gap numbers while both were moving. */
export async function playStretch(host, viewer, sec, label, skipSec = 0) {
  const gaps = [];
  for (let i = 0; i < sec; i++) {
    await sleep(1000);
    const s = await sample(host, viewer);
    if (s.both && i >= skipSec) gaps.push(s.gapMs);
  }
  const g = absStats(gaps);
  result.gap[label] = g;
  return g;
}

/** Waits until both pages move with positions for which near(pos) holds; returns the wall ms, or null. */
export async function untilBothMoving(host, viewer, near, maxMs = 60_000) {
  const t0 = Date.now();
  while (Date.now() - t0 < maxMs) {
    const s = await sample(host, viewer);
    if (s.both && near(s.host.pos) && near(s.viewer.pos)) return Date.now() - t0;
    await sleep(100);
  }
  return null;
}
export const around = (sec, slack = 20) => (pos) => pos >= sec - 1 && pos <= sec + slack;

export const lastSeek = async (page) => {
  const s = await stats(page);
  return s?.seeks?.length ? s.seeks[s.seeks.length - 1] : null;
};

/**
 * Opens the app: preview server, Chrome (muted), host page playing the test movie, viewer page watching.
 * opts.faults: inject the link-cut layer into both pages. opts.initScripts: more scripts for both pages.
 * opts.windows: a window each. Otherwise the pages are tabs of one window, and Chrome draws the hidden
 * one (the host's) about once a second: fine for the movie's position, not for what is on the screen.
 * opts.viewerFirst: open the viewer's page before the host's. Both pages get a fake microphone. Returns { host, viewer, context }.
 */
export async function setup(opts = {}) {
  const { chromium } = await import('playwright-core').catch(() => die('playwright-core is not installed. Run: npm install --no-save playwright-core@1.66.1'));
  if (!env.E2E_URL) {
    if (!env.MOVIE_PATH || !fs.existsSync(env.MOVIE_PATH)) die('set MOVIE_PATH to an existing MKV (HEVC + E-AC-3 or AC-3).');
    if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) die('no build found; run npm run build first.');
  }
  fs.mkdirSync(config.OUT, { recursive: true });
  if (!env.E2E_URL) await startServer();
  browser = await chromium.launch({
    channel: config.CHANNEL,
    headless: config.HEADLESS,
    // --mute-audio is in Playwright's default arguments (kept: no ignoreDefaultArgs here).
    // The host page sits behind the viewer's: without these, Chrome runs its timers about once a second
    // (hidden or occluded), and the host is the time base.
    args: [
      '--mute-audio',
      // Voice starts at Join: a fake microphone, granted without a prompt.
      '--use-fake-ui-for-media-stream',
      '--use-fake-device-for-media-stream',
      `--use-file-for-fake-audio-capture=${writeFakeVoice(path.join(config.OUT, 'fake-voice.wav'))}`,
      '--autoplay-policy=no-user-gesture-required',
      '--disable-features=WebRtcHideLocalIpsWithMdns',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--disable-backgrounding-occluded-windows',
    ],
  });
  result.environment = { chrome: browser.version(), os: `${os.platform()} ${os.release()}` };
  context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  if (opts.faults) await context.addInitScript(FAULT_SCRIPT);
  for (const script of opts.initScripts ?? []) await context.addInitScript(script);
  const relays = env.E2E_RELAYS ? `&relays=${encodeURIComponent(env.E2E_RELAYS)}` : '';
  const room = `watch-${crypto.randomBytes(6).toString('hex')}`;
  const pass = crypto.randomBytes(12).toString('hex');
  const { BASE_URL } = config;

  const early = opts.viewerFirst ? await context.newPage() : null;

  // host: join, play the test movie (sync attaches: the host's player waits for Play)
  const host = await context.newPage();
  watchPage(host, 'host');
  await host.goto(new URL(`?dev=1&movie=/__movie&tabs=0${relays}`, BASE_URL).href);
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
  const viewer = early ?? (opts.windows ? await newWindow(host) : await context.newPage());
  if (opts.windows) await sideBySide(host, viewer);
  watchPage(viewer, 'viewer');
  await viewer.goto(new URL(`?dev=1&movie=/__movie&tabs=0&hdr=ignore${relays}`, BASE_URL).href);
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
  for (const page of [host, viewer]) await page.evaluate(() => window.popcornVoice?.setOutputMuted(true));
  await installMonitor(host);
  await installMonitor(viewer);
  return { host, viewer, context };
}

/** Neither window over the other, so that both are drawn alike. */
async function sideBySide(host, viewer) {
  const { width, height } = await host.evaluate(() => ({ width: screen.availWidth, height: screen.availHeight }));
  for (const [page, left] of [[host, 0], [viewer, Math.floor(width / 2)]]) {
    const cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left, top: 0, width: Math.floor(width / 2), height } });
    const { bounds } = await cdp.send('Browser.getWindowForTarget');
    (result.windows ??= []).push(bounds);
    await cdp.detach();
  }
}

/** The host presses Play; waits until both move. Returns the wall ms. */
export async function startPlaying(host, viewer) {
  await press(host, 'Play');
  const ms = await untilBothMoving(host, viewer, () => true);
  result.steps.start = { bothMovingWallMs: ms };
  if (ms === null) throw new Error('the two did not start playing within 60 s');
  return ms;
}

export async function collectNotesAndCounters(host, viewer) {
  for (const [label, page] of [['host', host], ['viewer', viewer]]) {
    result.shownNotes[label] = await page.evaluate(() => window.popcornSync.notes().map((n) => n.text));
    const s = await stats(page);
    result.counters[label] = { rateNudges: s.rateNudges, hardSeeks: s.hardSeeks, driftSeeks: s.driftSeeks, resyncs: s.resyncs, mismatches: s.mismatches, clockErrorBoundMs: r1(s.errorBoundMs), offsetMs: r1(s.offsetMs), ownGap: s.gap };
  }
}

export function judge() {
  result.consoleErrors = rawErrors
    .filter((e) => !errorWindows.some((w) => e.wall >= w.fromWall && e.wall <= w.toWall && w.re.test(e.text)))
    .map((e) => e.text);
  for (const a of asserts.failed()) result.reasons.push(`${a.name}${a.detail ? ` (${a.detail})` : ''}`);
  if (result.consoleErrors.length) result.reasons.push(`console errors: ${result.consoleErrors.slice(0, 5).join(' | ').slice(0, 600)}`);
  result.reasons = [...new Set(result.reasons)];
  result.verdict = result.reasons.length ? 'FAIL' : 'PASS';
}

let finished = false;
let extraSummary = () => [];
/** A scenario's own report lines (array of markdown lines), added to the summary. */
export const setExtraSummary = (fn) => {
  extraSummary = fn;
};

export function summary() {
  const lines = [`## Watching together in Chrome, scenario "${result.scenario}": ${result.verdict}`, ''];
  if (result.reasons.length) lines.push(...result.reasons.map((x) => `- ${x}`), '');
  lines.push(`Chrome ${result.environment?.chrome ?? '?'} on ${result.environment?.os ?? '?'}`, '');
  if (Object.keys(result.gap).length) {
    lines.push('| Stretch | Gap p50 | p95 | max | samples |', '| --- | --- | --- | --- | --- |');
    for (const [k, g] of Object.entries(result.gap)) lines.push(`| ${k} | ${g.p50Ms} ms | ${g.p95Ms} ms | ${g.maxMs} ms | ${g.samples} |`);
    lines.push('');
  }
  lines.push(...extraSummary());
  if (result.assertions.length) lines.push('', 'Assertions:', ...result.assertions.map((a) => `- ${a.ok ? 'ok' : 'FAILED'}: ${a.name}${a.detail ? ` (${a.detail})` : ''}`));
  lines.push('', `Notes shown: host ${JSON.stringify(result.shownNotes.host ?? [])}; viewer ${JSON.stringify(result.shownNotes.viewer ?? [])}`);
  lines.push('', `Counters: ${JSON.stringify(result.counters)}`);
  lines.push('', `Console errors: ${result.consoleErrors.length ? result.consoleErrors.join(' | ') : 'none'}`);
  return lines.join('\n');
}

export function finish() {
  if (finished) return;
  finished = true;
  judge();
  const md = summary();
  const prefix = result.scenario === 'normal' ? 'watch' : `watch-${result.scenario}`;
  fs.mkdirSync(config.OUT, { recursive: true });
  fs.writeFileSync(path.join(config.OUT, `${prefix}-report.json`), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(config.OUT, `${prefix}-summary.md`), md);
  console.log(md);
  console.log(`${result.verdict}. Outputs in ${config.OUT}`);
  // On GitHub the logs need a sign-in; annotations do not. The reasons come first in the summary.
  if (env.GITHUB_ACTIONS === 'true') {
    const esc = (t) => t.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A');
    const fail = result.verdict !== 'PASS';
    console.log(`::${fail ? 'error' : 'notice'} title=Watching together, ${result.scenario}::${esc(fail ? md.slice(0, 12_000) : 'PASS')}`);
  }
}

/** Runs one scenario function with the guard, reports, cleans up and exits with 0, 1 (FAIL). */
export async function runScenario(name, fn) {
  result.scenario = name;
  guard();
  try {
    await fn();
  } catch (e) {
    result.reasons.push(`run error: ${e?.message ?? e}`);
  }
  clearTimeout(watchdog);
  finish();
  await cleanup();
  process.exit(result.verdict === 'PASS' ? 0 : 1);
}
