// End-to-end check of the app in real Google Chrome: a host page and a viewer page (two pages of one
// browser, joined to one room over the real signaling relays and a local WebRTC link) play a clip served
// through the MOVIE_PATH test hook at /__movie. The viewer plays from the start, seeks once and
// resumes; after "Stop watching" nothing may be left in the origin's storage. Any error fails the run.
//
// Written for the macOS job in .github/workflows/mac-app-test.yml, and runs on any OS with Google Chrome:
//
//   npm ci && npm run build
//   npm install --no-save playwright-core@1.66.1
//   MOVIE_PATH=/path/to/clip.mkv node scripts/e2e.mjs
//
// Environment:
//   MOVIE_PATH       file served at /__movie (required unless E2E_URL is set); HEVC video, E-AC-3 or AC-3 audio
//   E2E_URL          use an already running preview/dev server (started with MOVIE_PATH) instead of starting one
//   E2E_PORT         port of the preview server this script starts (default 4199; must be free)
//   E2E_OUT          output folder for report.json, summary.md, screenshot.png (default: <temp dir>/popcornsync-e2e)
//   E2E_TIMEOUT_MS   hard limit for the whole run (default 480000)
//   E2E_HEADLESS=1   run Chrome headless (default headed; use it for a run in the background on a machine in use)
//   E2E_LONG=1      also run the long suite (about 10 minutes): more seeks (E2E_SEEKS, default 3600,9000,600), a short
//                   rewind, a pause of E2E_PAUSE_SEC (60) and a stretch of E2E_HIDDEN_SEC (60) with the host muted and
//                   in the background, then three more cleanup cases: the movie playing out to its end, a viewer
//                   tab closed mid-play and reopened, and a second tab loading the app while one plays. Needs a
//                   movie longer than the largest seek (use the full file; the clip is only 60 s).
//   E2E_AUDIO=1     let the pages play sound (default: Chrome starts muted, so a local run is silent)
//   E2E_CHANNEL      Playwright browser channel (default chrome)
//   E2E_SEEK_SEC     movie second to seek to (default 40; must be inside the movie)
//   E2E_PLAY_SEC     wall seconds of untouched playback before the seek (default 20)
//   E2E_RELAYS       comma-separated wss:// relays for signaling (default: the app's own list)
//   E2E_HDR          "ignore" (default) plays even if the browser says it cannot show HDR (this run tests the
//                    stream and storage, not the display); "check" keeps the app's support check
//
// Exit code 0 = PASS, 1 = FAIL, 2 = could not start (missing build, movie or playwright-core).
import { execFileSync, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const OUT = path.resolve(env.E2E_OUT || path.join(os.tmpdir(), 'popcornsync-e2e'));
const PORT = Number(env.E2E_PORT || 4199); // not 4173, so a developer's own `npm run preview` can keep running
const BASE_URL = env.E2E_URL || `http://localhost:${PORT}/`;
const TIMEOUT_MS = Number(env.E2E_TIMEOUT_MS || 480_000);
const HEADLESS = env.E2E_HEADLESS === '1';
const CHANNEL = env.E2E_CHANNEL || 'chrome';
const IN_ACTIONS = env.GITHUB_ACTIONS === 'true';
const SEEK_TO_SEC = Number(env.E2E_SEEK_SEC || 40);
const PLAY_SEC = Number(env.E2E_PLAY_SEC || 20);
const MIN_ADVANCE_SEC = Math.round(PLAY_SEC * 0.7);
const PLAY_MAX_SEC = PLAY_SEC * 2; // keep going this long if stalls kept the advance under MIN_ADVANCE_SEC
const AFTER_SEEK_SEC = 3; // movie seconds that must play after landing on the seek target
const START_TIMEOUT_MS = 150_000;
const LONG = env.E2E_LONG === '1';
const SEEKS = (env.E2E_SEEKS || '3600,9000,600').split(',').map(Number);
const PAUSE_SEC = Number(env.E2E_PAUSE_SEC || 60);
const HIDDEN_SEC = Number(env.E2E_HIDDEN_SEC || 60);
const HDR_IGNORE = env.E2E_HDR !== 'check';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n);
const clock = (s) => `${Math.floor(s / 3600)}:${String(Math.floor(s / 60) % 60).padStart(2, '0')}:${String(Math.floor(s) % 60).padStart(2, '0')}`;

function die(msg) {
  console.error(`e2e: ${msg}`);
  process.exit(2);
}

// ---- preconditions -------------------------------------------------------------------------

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

// ---- state shared with cleanup -------------------------------------------------------------

let peakCacheBytes = 0; // the largest viewer cache size any sample saw
let server = null;
let browser = null;
const result = {
  verdict: 'FAIL',
  reasons: [],
  notes: [],
  environment: {},
  numbers: {},
  samples: [],
  pageErrors: [],
  viewer: null,
  storageAfterLeave: null,
  long: null,
  cleanup: null,
};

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

const watchdog = setTimeout(async () => {
  console.error(`e2e: timed out after ${TIMEOUT_MS / 1000} s`);
  result.reasons.push(`the whole run timed out after ${TIMEOUT_MS / 1000} s`);
  try {
    finish();
  } finally {
    await cleanup();
    process.exit(1);
  }
}, TIMEOUT_MS);

// ---- preview server ------------------------------------------------------------------------

async function startServer() {
  // Something already listening here would answer instead of our server (and serve its own file).
  const busy = await fetch(BASE_URL).then(() => true, () => false);
  if (busy) throw new Error(`${BASE_URL} is already in use; stop that server or pick another E2E_PORT`);
  const log = fs.createWriteStream(path.join(OUT, 'preview.log'));
  const vite = path.join(root, 'node_modules', 'vite', 'bin', 'vite.js');
  // --bypass-lock: Vite refuses a second preview of the same project even on another port.
  server = spawn(process.execPath, [vite, 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock'], {
    cwd: root,
    env: { ...env },
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  server.stdout.pipe(log);
  server.stderr.pipe(log);
  let exited = null;
  server.on('exit', (code) => (exited = code));
  const movieUrl = new URL('__movie', BASE_URL);
  const deadline = Date.now() + 30_000;
  while (Date.now() < deadline) {
    if (exited !== null) throw new Error(`vite preview exited with code ${exited} (see ${path.join(OUT, 'preview.log')})`);
    try {
      const res = await fetch(movieUrl, { headers: { Range: 'bytes=0-3' } });
      const body = new Uint8Array(await res.arrayBuffer());
      if (res.status === 206 && body[0] === 0x1a && body[1] === 0x45) return; // EBML magic
      throw new Error(`/__movie answered ${res.status}`);
    } catch (e) {
      if (/answered/.test(e.message)) throw e;
      await sleep(300);
    }
  }
  throw new Error('vite preview did not come up within 30 s');
}

// ---- helpers on the pages ------------------------------------------------------------------

/** window.popcornViewer.stats() of the viewer page (null before a session exists). */
const viewerStats = async (page) => {
  const out = await page.evaluate(() => {
    const s = window.popcornViewer?.stats();
    if (!s) return null;
    const v = document.querySelector('.viewer-dev video');
    const q = v?.getVideoPlaybackQuality?.();
    return {
      state: s.state.state,
      reason: s.state.reason ?? null,
      movieTimeSec: s.movieTimeSec,
      durationSec: s.durationSec,
      cache: { storage: s.cache.storage, bytes: s.cache.bytes, capBytes: s.cache.capBytes, windows: s.cache.windows, evictions: s.cache.evictions },
      source: s.source,
      waits: s.waits,
      paused: v ? v.paused : null,
      bufferedAheadSec: v && v.buffered.length ? v.buffered.end(v.buffered.length - 1) - v.currentTime : 0,
      totalFrames: q?.totalVideoFrames ?? null,
      droppedFrames: q?.droppedVideoFrames ?? null,
    };
  });
  if (out) peakCacheBytes = Math.max(peakCacheBytes, out.cache.bytes);
  return out;
};

/** Every entry (recursively) in this origin's OPFS, counted independently of the app's own helper. */
const opfsEntries = (page) =>
  page.evaluate(async () => {
    const out = [];
    const walk = async (dir, prefix) => {
      for await (const [name, handle] of dir.entries()) {
        out.push(prefix + name);
        if (handle.kind === 'directory') await walk(handle, `${prefix}${name}/`);
      }
    };
    // The app may be deleting entries while we list them (its load-time sweep), so a listing can hit an
    // entry that vanished mid-walk. Retry the whole walk a few times before giving up.
    for (let attempt = 0; ; attempt++) {
      out.length = 0;
      try {
        await walk(await navigator.storage.getDirectory(), '');
        for (const n of (await navigator.storageBuckets?.keys()) ?? []) await walk(await (await navigator.storageBuckets.open(n)).getDirectory(), `${n}:`);
        return out;
      } catch (e) {
        if (!(e instanceof DOMException && e.name === 'NotFoundError') || attempt >= 4) throw e;
        await new Promise((r) => setTimeout(r, 200));
      }
    }
  });

async function joinRoomPanel(page, room, pass, name, role) {
  const panel = page.locator('section.stream-dev');
  await panel.getByLabel('Room').fill(room);
  await panel.getByLabel('Passphrase').fill(pass);
  await panel.getByLabel('Name').fill(name);
  await panel.getByLabel('Role').selectOption(role);
  await panel.getByRole('button', { name: 'Join', exact: true }).click();
}

function watchPage(page, label) {
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const at = m.location()?.url ? ` (${new URL(m.location().url).pathname})` : '';
    if (at === ' (/favicon.ico)') return;
    // One of the public relays is down: not the app's doing. With all of them down the two would not meet.
    if (/^WebSocket connection to 'wss:/.test(m.text())) return;
    result.pageErrors.push(`${label} console: ${m.text()}${at}`);
  });
  page.on('pageerror', (e) => result.pageErrors.push(`${label} pageerror: ${e.message}`));
  page.on('response', (res) => {
    if (res.status() < 400) return;
    const p = new URL(res.url()).pathname;
    if (p !== '/favicon.ico') result.pageErrors.push(`${label} HTTP ${res.status()} ${p}`);
  });
}

function osDescription() {
  const d = { platform: os.platform(), arch: os.arch(), release: os.release() };
  try {
    if (d.platform === 'darwin') {
      d.macOS = execFileSync('sw_vers', ['-productVersion'], { encoding: 'utf8' }).trim();
      d.cpu = execFileSync('sysctl', ['-n', 'machdep.cpu.brand_string'], { encoding: 'utf8' }).trim();
    } else {
      d.version = os.version();
      d.cpu = os.cpus()[0]?.model;
    }
  } catch {
    // informational only
  }
  return d;
}

// ---- the run -------------------------------------------------------------------------------

async function run() {
  if (!env.E2E_URL) await startServer();

  browser = await chromium.launch({
    channel: CHANNEL,
    headless: HEADLESS,
    // Muted unless E2E_AUDIO=1 (Playwright passes --mute-audio by default); autoplay still works.
    // WebRtcHideLocalIpsWithMdns off: both pages run in this one Chrome, and on a CI runner the
    // ".local" names Chrome uses to hide host addresses may not resolve, leaving no usable candidate
    // pair. Real users keep Chrome's default.
    args: ['--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'],
    ignoreDefaultArgs: env.E2E_AUDIO === '1' ? ['--mute-audio'] : [],
  });
  result.environment.chromeVersion = browser.version();
  result.environment.os = osDescription();
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const hostPage = await context.newPage();
  watchPage(hostPage, 'host');
  const relays = env.E2E_RELAYS ? `&relays=${encodeURIComponent(env.E2E_RELAYS)}` : '';
  const room = `e2e-${crypto.randomBytes(6).toString('hex')}`;
  const pass = crypto.randomBytes(12).toString('hex');

  // 1. host: join, play the clip (the viewer is served from the same provider)
  await hostPage.goto(new URL(`?dev=1&movie=/__movie&tabs=0${relays}`, BASE_URL).href);
  await joinRoomPanel(hostPage, room, pass, 'Host', 'host');
  await hostPage.getByRole('button', { name: /Play test movie/ }).click();
  const hostT0 = Date.now();
  for (;;) {
    if (Date.now() - hostT0 > START_TIMEOUT_MS) {
      result.reasons.push('the host page did not start serving within 150 s');
      return;
    }
    const alert = hostPage.locator('.error[role="alert"]');
    if (await alert.count()) {
      const tryAnyway = hostPage.getByRole('button', { name: 'Try anyway' });
      if (await tryAnyway.count()) {
        result.notes.push(`The host page refused HDR10 (${(await alert.first().innerText()).replace(/\s+/g, ' ').trim()}); clicked "Try anyway".`);
        await tryAnyway.click();
        await sleep(500);
        continue;
      }
      result.reasons.push(`the host page stopped with: ${(await alert.first().innerText()).replace(/\s+/g, ' ').trim()}`);
      return;
    }
    if (await hostPage.evaluate(() => Boolean(window.popcornStreamer))) break;
    await sleep(500);
  }

  // 2. viewer: join, wait for the link, start watching
  const viewerPage = await context.newPage();
  watchPage(viewerPage, 'viewer');
  await viewerPage.goto(new URL(`?dev=1&tabs=0${HDR_IGNORE ? '&hdr=ignore' : ''}${relays}`, BASE_URL).href);
  await joinRoomPanel(viewerPage, room, pass, 'Viewer', 'viewer');
  const t0 = Date.now();
  try {
    await viewerPage.locator('section.stream-dev').getByText(/Status: connected/).waitFor({ timeout: 90_000 });
  } catch {
    result.reasons.push(`the viewer did not connect to the host within 90 s (${(await viewerPage.locator('section.stream-dev .controls').first().innerText()).replace(/\s+/g, ' ')})`);
    return;
  }
  result.numbers.connectWallSec = r1((Date.now() - t0) / 1000);
  const startT0 = Date.now();
  await viewerPage.getByRole('button', { name: 'Start watching' }).click();
  let s = null;
  for (;;) {
    if (Date.now() - startT0 > START_TIMEOUT_MS) {
      result.reasons.push(`playback did not start within ${START_TIMEOUT_MS / 1000} s (state: ${s?.state ?? 'no session'}${s?.reason ? `, ${s.reason}` : ''})`);
      result.viewer = s;
      return;
    }
    s = await viewerStats(viewerPage);
    const err = await viewerPage.locator('.viewer-dev .error').count();
    if (err) {
      result.reasons.push(`the viewer page stopped with: ${(await viewerPage.locator('.viewer-dev .error').first().innerText()).trim()}`);
      return;
    }
    if (s?.state === 'error') {
      result.reasons.push(`the viewer player failed: ${s.reason}`);
      result.viewer = s;
      return;
    }
    if (s && s.state === 'paused') await viewerPage.getByRole('button', { name: 'Play', exact: true }).click();
    if (s && s.state === 'playing' && s.movieTimeSec > 0.3) break;
    await sleep(400);
  }
  result.numbers.startWallSec = r1((Date.now() - startT0) / 1000);

  // 3. untouched playback from the start
  const playStart = Date.now();
  const before = s;
  for (;;) {
    await sleep(1000);
    s = await viewerStats(viewerPage);
    result.samples.push({ phase: 'play', wallSec: r1((Date.now() - playStart) / 1000), movieTimeSec: r1(s.movieTimeSec), state: s.state, cacheMiB: r1(s.cache.bytes / 1048576), dropped: s.droppedFrames });
    const wall = (Date.now() - playStart) / 1000;
    const advance = s.movieTimeSec - before.movieTimeSec;
    if (s.state === 'error') break;
    if (wall >= PLAY_SEC && (advance >= MIN_ADVANCE_SEC || wall >= PLAY_MAX_SEC)) break;
  }
  result.numbers.play = {
    wallSec: r1((Date.now() - playStart) / 1000),
    fromMovieSec: r1(before.movieTimeSec),
    toMovieSec: r1(s.movieTimeSec),
    advanceSec: r1(s.movieTimeSec - before.movieTimeSec),
    framesBefore: before.totalFrames,
    framesAfter: s.totalFrames,
  };

  // 4. one seek, through the page's own "Go to" field, then resume
  const seekStart = Date.now();
  await viewerPage.getByLabel('Go to time').fill(clock(SEEK_TO_SEC));
  await viewerPage.getByRole('button', { name: 'Go', exact: true }).click();
  let landed = false;
  let resumed = false;
  while (Date.now() - seekStart < 60_000) {
    await sleep(500);
    s = await viewerStats(viewerPage);
    result.samples.push({ phase: 'seek', wallSec: r1((Date.now() - seekStart) / 1000), movieTimeSec: r1(s.movieTimeSec), state: s.state });
    if (s.state === 'error') break;
    if (!landed && s.movieTimeSec >= SEEK_TO_SEC - 0.5) landed = true;
    if (landed && s.state === 'playing' && s.movieTimeSec >= SEEK_TO_SEC + AFTER_SEEK_SEC) {
      resumed = true;
      break;
    }
  }
  result.numbers.seek = { toSec: SEEK_TO_SEC, landed, resumed, wallSec: r1((Date.now() - seekStart) / 1000) };
  result.numbers.waits = s.waits.map((w) => `${r1(w.atMovieSec)}s ${w.ms} ms (${w.reason})`);
  result.numbers.cache = s.cache;
  result.numbers.source = s.source;
  result.numbers.frames = { total: s.totalFrames, dropped: s.droppedFrames };
  result.viewer = s;
  await viewerPage.screenshot({ path: path.join(OUT, 'screenshot.png'), fullPage: true }).catch((e) => result.notes.push(`screenshot failed: ${e.message}`));


  // 4b. long suite (E2E_LONG=1): more seeks, a rewind, a pause, a hidden and muted host
  if (LONG) {
    const seekAndWait = async (to) => {
      const t = Date.now();
      await viewerPage.getByLabel('Go to time').fill(clock(to));
      await viewerPage.getByRole('button', { name: 'Go', exact: true }).click();
      let st = null;
      while (Date.now() - t < 120_000) {
        await sleep(250);
        st = await viewerStats(viewerPage);
        if (st.state === 'error') break;
        if (st.movieTimeSec >= to - 0.5 && st.state === 'playing' && st.movieTimeSec >= to + AFTER_SEEK_SEC) return { to, resumed: true, wallSec: r1((Date.now() - t) / 1000) };
      }
      return { to, resumed: false, wallSec: r1((Date.now() - t) / 1000), state: st?.state };
    };
    result.long = { seeks: [] };
    for (const to of SEEKS) result.long.seeks.push(await seekAndWait(to));

    // short rewind: should play at once from the cache or MSE's back buffer
    s = await viewerStats(viewerPage);
    const rewindFrom = s.movieTimeSec;
    const hostBefore = s.source.fromHost;
    const rw = Date.now();
    await viewerPage.getByRole('button', { name: 'Back 5 s' }).click();
    let rwOk = false;
    while (Date.now() - rw < 15_000) {
      await sleep(100);
      s = await viewerStats(viewerPage);
      if (s.state === 'playing' && s.movieTimeSec < rewindFrom - 2) {
        rwOk = true;
        break;
      }
    }
    result.long.rewind = { ok: rwOk, wallSec: r1((Date.now() - rw) / 1000), fromHostDuring: s.source.fromHost - hostBefore };

    // pause, then resume
    await viewerPage.getByRole('button', { name: 'Pause', exact: true }).click();
    await sleep(PAUSE_SEC * 1000);
    s = await viewerStats(viewerPage);
    const pausedAt = s.movieTimeSec;
    const pausedState = s.state;
    await viewerPage.getByRole('button', { name: 'Play', exact: true }).click();
    const pr = Date.now();
    let pauseOk = false;
    while (Date.now() - pr < 15_000) {
      await sleep(250);
      s = await viewerStats(viewerPage);
      if (s.state === 'playing' && s.movieTimeSec > pausedAt + 2) {
        pauseOk = true;
        break;
      }
    }
    result.long.pause = { sec: PAUSE_SEC, stateWhilePaused: pausedState, resumed: pauseOk, resumeWallSec: r1((Date.now() - pr) / 1000) };

    // host muted and hidden: the viewer must keep its cushion
    await hostPage.evaluate(() => document.querySelectorAll('video').forEach((v) => (v.muted = true)));
    await viewerPage.bringToFront();
    const hostVisibility = await hostPage.evaluate(() => document.visibilityState);
    const waitsBefore = s.waits.length;
    let minBuf = Infinity;
    let hiddenWaiting = 0;
    const hs = Date.now();
    while (Date.now() - hs < HIDDEN_SEC * 1000) {
      await sleep(1000);
      const st = await viewerStats(viewerPage);
      if (st.state === 'waiting' || st.state === 'error') hiddenWaiting++;
      if (Date.now() - hs > 10_000) minBuf = Math.min(minBuf, st.bufferedAheadSec ?? Infinity);
      s = st;
    }
    result.long.hiddenHost = {
      sec: HIDDEN_SEC,
      hostVisibility,
      secondsWaiting: hiddenWaiting,
      minBufferedAheadSec: Number.isFinite(minBuf) ? r1(minBuf) : null,
      newWaits: s.waits.slice(waitsBefore).map((w) => `${r1(w.atMovieSec)}s ${w.ms} ms (${w.reason})`),
    };
    if (hostVisibility !== 'hidden') result.notes.push(`The host page reported visibilityState "${hostVisibility}", so the hidden-sender case was not really exercised (headless Chrome never hides a page).`);
    await hostPage.bringToFront();
    result.long.waitsAll = s.waits.map((w) => `${r1(w.atMovieSec)}s ${w.ms} ms (${w.reason})`);
    result.long.cachePeakMiB = r1(peakCacheBytes / 1048576);
    result.long.cacheCapMiB = r1(s.cache.capBytes / 1048576);
    result.long.frames = { total: s.totalFrames, dropped: s.droppedFrames };
  }

  // 5. leave: nothing may be left in this origin's storage
  await viewerPage.getByRole('button', { name: /Stop watching/ }).click();
  await viewerPage.getByRole('button', { name: 'List storage' }).click();
  const row = viewerPage.locator('table.net-stats tr', { hasText: 'movie data entries' });
  await row.waitFor({ timeout: 10_000 });
  const rowText = (await row.innerText()).replace(/\s+/g, ' ');
  const shown = /movie data entries: (\d+)/.exec(rowText);
  const entries = await opfsEntries(viewerPage);
  result.storageAfterLeave = { shownByApp: shown ? Number(shown[1]) : null, opfsEntries: entries };

  if (LONG) {
    const emptyNow = async (page, waitMs = 0) => {
      const end = Date.now() + waitMs;
      let e = await opfsEntries(page);
      while (e.length && Date.now() < end) {
        await sleep(500);
        e = await opfsEntries(page);
      }
      return e;
    };
    const watch = async (page) => {
      await page.getByRole('button', { name: 'Start watching' }).click();
      const t = Date.now();
      for (;;) {
        const st = await viewerStats(page);
        if (st?.state === 'playing' && st.movieTimeSec > 0.3) return st;
        if (st?.state === 'error' || Date.now() - t > START_TIMEOUT_MS) throw new Error(`could not start watching (${st?.state}: ${st?.reason})`);
        if (st?.state === 'paused') await page.getByRole('button', { name: 'Play', exact: true }).click();
        await sleep(400);
      }
    };
    const joinViewer = async (page) => {
      await page.goto(new URL(`?dev=1&tabs=0${HDR_IGNORE ? '&hdr=ignore' : ''}${relays}`, BASE_URL).href);
      await joinRoomPanel(page, room, pass, 'Viewer', 'viewer');
      await page.locator('section.stream-dev').getByText(/Status: connected/).waitFor({ timeout: 90_000 });
    };
    result.cleanup = {};

    // case 2: let it end (seek near the end, play out)
    await watch(viewerPage);
    const dur = (await viewerStats(viewerPage)).durationSec;
    await viewerPage.getByLabel('Go to time').fill(clock(dur - 12));
    await viewerPage.getByRole('button', { name: 'Go', exact: true }).click();
    let ended = false;
    for (const t = Date.now(); Date.now() - t < 120_000; ) {
      await sleep(500);
      if ((await viewerStats(viewerPage))?.state === 'ended') {
        ended = true;
        break;
      }
    }
    result.cleanup.afterEnd = { ended, opfs: await emptyNow(viewerPage, 5000) };
    await viewerPage.getByRole('button', { name: /Stop watching/ }).click();

    // case 3: close the viewer tab mid-play, reopen the app (the app-load sweep)
    await watch(viewerPage);
    await sleep(5000);
    const leftover = await opfsEntries(viewerPage);
    await viewerPage.close();
    const page2 = await context.newPage();
    watchPage(page2, 'viewer2');
    await page2.goto(new URL(`?dev=1&tabs=0${relays}`, BASE_URL).href);
    result.cleanup.afterClose = { leftBeforeReopen: leftover.length, opfsAfterReopen: await emptyNow(page2, 10_000) };

    // case 4: a second tab of the app opens while the first plays; the sweep must spare the live cache
    await joinViewer(page2);
    await watch(page2);
    await sleep(3000);
    const before = await opfsEntries(page2);
    const t0b = (await viewerStats(page2)).movieTimeSec;
    const page3 = await context.newPage();
    watchPage(page3, 'second tab');
    await page3.goto(new URL(`?dev=1&tabs=0${relays}`, BASE_URL).href);
    await sleep(4000); // the sweep runs on load
    const after = await opfsEntries(page2);
    const st4 = await viewerStats(page2);
    result.cleanup.secondTab = { entriesBefore: before.length, entriesAfter: after.length, advancedSec: r1(st4.movieTimeSec - t0b), state: st4.state, storage: st4.cache.storage };
    await page3.close();
    await page2.getByRole('button', { name: /Stop watching/ }).click();
    result.cleanup.afterStop = { opfs: await emptyNow(page2, 5000) };
  }
}

// ---- verdict, summary, outputs ------------------------------------------------------------

function judge() {
  const reasons = result.reasons;
  const play = result.numbers.play;
  const seek = result.numbers.seek;
  if (play) {
    if (!(play.advanceSec >= MIN_ADVANCE_SEC)) reasons.push(`playback advanced only ${play.advanceSec} s in ${play.wallSec} s (need ${MIN_ADVANCE_SEC} s)`);
    if (!(play.framesAfter > play.framesBefore)) reasons.push(`frames did not increase (${play.framesBefore} -> ${play.framesAfter})`);
  }
  if (seek && !seek.landed) reasons.push(`seek to ${clock(SEEK_TO_SEC)} did not land`);
  else if (seek && !seek.resumed) reasons.push(`playback did not resume after the seek to ${clock(SEEK_TO_SEC)}`);
  if (result.viewer?.state === 'error') reasons.push(`the viewer ended in error: ${result.viewer.reason}`);
  if (result.viewer?.cache && result.viewer.cache.storage !== 'opfs') reasons.push(`the cache used ${result.viewer.cache.storage}, not OPFS`);
  const st = result.storageAfterLeave;
  if (play && !st) reasons.push('the storage check after leaving did not run');
  if (st && (st.shownByApp !== 0 || st.opfsEntries.length)) reasons.push(`storage not empty after leaving: app says ${st.shownByApp}, OPFS has [${st.opfsEntries.join(', ')}]`);

  const lg = result.long;
  if (lg) {
    for (const k of lg.seeks) if (!k.resumed) reasons.push(`seek to ${clock(k.to)} did not resume within 120 s`);
    if (lg.rewind && (!lg.rewind.ok || lg.rewind.wallSec > 2)) reasons.push(`the short rewind took ${lg.rewind.wallSec} s (ok ${lg.rewind.ok}); expected it to be instant`);
    if (lg.pause && !lg.pause.resumed) reasons.push('playback did not resume after the pause');
    if (lg.hiddenHost && lg.hiddenHost.secondsWaiting > 0) reasons.push(`the viewer waited for ${lg.hiddenHost.secondsWaiting} s while the host was muted and hidden`);
    if (lg.hiddenHost?.minBufferedAheadSec !== null && lg.hiddenHost?.minBufferedAheadSec < 5) reasons.push(`the viewer's cushion fell to ${lg.hiddenHost.minBufferedAheadSec} s while the host was hidden`);
  }
  const cl = result.cleanup;
  if (cl) {
    if (cl.afterEnd && (!cl.afterEnd.ended || cl.afterEnd.opfs.length)) reasons.push(`after the movie ended: ended ${cl.afterEnd.ended}, OPFS [${cl.afterEnd.opfs.join(', ')}]`);
    if (cl.afterClose && cl.afterClose.opfsAfterReopen.length) reasons.push(`after closing the tab mid-play and reopening: OPFS [${cl.afterClose.opfsAfterReopen.join(', ')}]`);
    if (cl.secondTab && (cl.secondTab.entriesAfter < cl.secondTab.entriesBefore || cl.secondTab.entriesAfter === 0 || cl.secondTab.advancedSec < 2 || cl.secondTab.storage !== 'opfs')) reasons.push(`a second tab's sweep touched the live cache: ${JSON.stringify(cl.secondTab)}`);
    if (cl.afterStop && cl.afterStop.opfs.length) reasons.push(`after Stop watching in the second-tab case: OPFS [${cl.afterStop.opfs.join(', ')}]`);
  }
  if (result.pageErrors.length) reasons.push(`page errors: ${result.pageErrors.slice(0, 5).join(' | ').slice(0, 600)}`);
  result.reasons = [...new Set(reasons)];
  result.verdict = result.reasons.length ? 'FAIL' : 'PASS';
}

function summaryMarkdown() {
  const e = result.environment;
  const o = e.os ?? {};
  const osText = o.macOS ? `macOS ${o.macOS} (${o.arch}${o.cpu ? `, ${o.cpu}` : ''})` : `${o.platform} ${o.version ?? o.release} (${o.arch})`;
  const n = result.numbers;
  const lines = [`## App end to end in Chrome: ${result.verdict}`, ''];
  if (result.reasons.length) lines.push('**Why it failed**', '', ...result.reasons.map((x) => `- ${x}`), '');
  if (result.notes.length) lines.push(...result.notes.map((x) => `- Note: ${x}`), '');
  const rows = [
    ['Chrome', e.chromeVersion ?? 'n/a'],
    ['OS', osText],
    ['Connect', n.connectWallSec !== undefined ? `${n.connectWallSec} s` : 'n/a'],
    ['Start', n.startWallSec !== undefined ? `playing ${n.startWallSec} s after Start watching` : 'n/a'],
    ['Playback', n.play ? `${n.play.fromMovieSec} s -> ${n.play.toMovieSec} s (advanced ${n.play.advanceSec} s in ${n.play.wallSec} s wall); frames ${n.play.framesBefore} -> ${n.play.framesAfter}` : 'n/a'],
    ['Seek', n.seek ? `to ${clock(n.seek.toSec)}: landed ${n.seek.landed}, resumed ${n.seek.resumed}, ${n.seek.wallSec} s` : 'n/a'],
    ['Waits', n.waits?.length ? n.waits.join('; ') : 'none'],
    ['Cache', n.cache ? `${n.cache.storage}, ${r1(n.cache.bytes / 1048576)} of ${r1(n.cache.capBytes / 1048576)} MiB, ${n.cache.windows} windows, ${n.cache.evictions} evicted` : 'n/a'],
    ['Windows from', n.source ? `${n.source.fromCache} cache, ${n.source.fromHost} host` : 'n/a'],
    ['Frames', n.frames ? `${n.frames.dropped} dropped of ${n.frames.total}` : 'n/a'],
    ['Storage after leaving', result.storageAfterLeave ? `app: ${result.storageAfterLeave.shownByApp} entries; OPFS: ${result.storageAfterLeave.opfsEntries.length} entries` : 'n/a'],
    ['Page errors', result.pageErrors.length ? result.pageErrors.slice(0, 5).join(' | ').slice(0, 600) : 'none'],
  ];

  if (result.long) {
    const l = result.long;
    rows.push(
      ['Long: seeks', l.seeks.map((k) => `${clock(k.to)} ${k.resumed ? 'resumed' : 'FAILED'} in ${k.wallSec} s`).join('; ')],
      ['Long: rewind', l.rewind ? `ok ${l.rewind.ok}, ${l.rewind.wallSec} s, ${l.rewind.fromHostDuring} windows from the host meanwhile` : 'n/a'],
      ['Long: pause', l.pause ? `${l.pause.sec} s, state ${l.pause.stateWhilePaused}, resumed ${l.pause.resumed} in ${l.pause.resumeWallSec} s` : 'n/a'],
      ['Long: hidden host', l.hiddenHost ? `${l.hiddenHost.sec} s, host ${l.hiddenHost.hostVisibility}, waiting ${l.hiddenHost.secondsWaiting} s, cushion min ${l.hiddenHost.minBufferedAheadSec} s` : 'n/a'],
      ['Long: all waits', l.waitsAll?.join('; ') || 'none'],
      ['Long: cache peak / frames', `${l.cachePeakMiB} of ${l.cacheCapMiB} MiB; ${l.frames.dropped} dropped of ${l.frames.total}`],
    );
  }
  if (result.cleanup) rows.push(['Cleanup cases', JSON.stringify(result.cleanup)]);
  const cell = (x) => String(x).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  lines.push('| | |', '| --- | --- |', ...rows.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`), '');
  return lines.join('\n');
}

let finished = false;
function finish() {
  if (finished) return;
  finished = true;
  judge();
  const md = summaryMarkdown();
  fs.writeFileSync(path.join(OUT, 'report.json'), JSON.stringify(result, null, 2));
  fs.writeFileSync(path.join(OUT, 'summary.md'), md);
  if (env.GITHUB_STEP_SUMMARY) fs.appendFileSync(env.GITHUB_STEP_SUMMARY, md + '\n');
  console.log(md);
  const oneLine = result.verdict === 'PASS' ? 'host and viewer played, seek resumed, storage empty after leaving' : result.reasons.join('; ');
  if (IN_ACTIONS) {
    const esc = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    console.log(`::${result.verdict === 'PASS' ? 'notice' : 'error'} title=App end to end in Chrome::${esc(`${result.verdict}: ${oneLine}`)}`);
  }
  console.log(`${result.verdict}: ${oneLine}`);
  console.log(`Outputs in ${OUT}`);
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
