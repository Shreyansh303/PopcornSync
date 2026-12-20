// End-to-end check of the player in real Google Chrome: start `vite preview` with the MOVIE_PATH
// test hook, open ?movie=/__movie, click Play, play ~20 s, seek to 0:40, confirm it resumes, then
// judge the run from window.popcornPlayer.report().
//
// Written for the macOS job in .github/workflows/mac-player-test.yml, but runs on any OS with
// Google Chrome installed. playwright-core is not a dependency of this spike; install it first:
//
//   npm install --no-save playwright-core@1.66.1
//   npm run build
//   MOVIE_PATH=/path/to/movie.mkv node scripts/mac-e2e.mjs
//
// Environment:
//   MOVIE_PATH      file served at /__movie (required unless E2E_URL is set)
//   E2E_URL         use an already running preview/dev server at this URL instead of starting one
//   E2E_PORT        port for the preview server this script starts (default 4199; must be free)
//   E2E_OUT         output folder for report.json, summary.md, screenshot.png, gpu.txt
//                   (default: <os temp dir>/popcornsync-mac-e2e)
//   E2E_TIMEOUT_MS  hard limit for the whole run (default 480000)
//   E2E_HEADLESS=1  run Chrome headless (default headed: headless may skip hardware decode)
//
// Exit code 0 = PASS, 1 = FAIL, 2 = could not start (missing build, movie or playwright-core).
import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const env = process.env;
const OUT = path.resolve(env.E2E_OUT || path.join(os.tmpdir(), 'popcornsync-mac-e2e'));
const PORT = Number(env.E2E_PORT || 4199); // not 4173, so a developer's own `npm run preview` can keep running
const BASE_URL = env.E2E_URL || `http://localhost:${PORT}/`;
const TIMEOUT_MS = Number(env.E2E_TIMEOUT_MS || 480_000);
const HEADLESS = env.E2E_HEADLESS === '1';
const IN_ACTIONS = env.GITHUB_ACTIONS === 'true';

const PLAY_SEC = 20; // wall seconds of untouched playback before the seek
const PLAY_MAX_SEC = 40; // keep going up to this long if stalls kept the advance under MIN_ADVANCE_SEC
const MIN_ADVANCE_SEC = 15;
const SEEK_TO_SEC = 40;
const AFTER_SEEK_SEC = 3; // movie seconds that must play after landing on the seek target
const START_TIMEOUT_MS = 120_000;

const CAVEAT =
  "GitHub's macOS runners are virtual machines without the real Apple GPU, so smoothness and dropped " +
  'frames there say little about a real M1. A PASS shows the format and code path work in Chrome on macOS / Apple Silicon.';

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const r1 = (n) => (typeof n === 'number' ? Math.round(n * 10) / 10 : n);

function die(msg) {
  console.error(`mac-e2e: ${msg}`);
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
  pageAlert: null,
  report: null,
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
  console.error(`mac-e2e: timed out after ${TIMEOUT_MS / 1000} s`);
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
  // --bypass-lock: Vite refuses a second preview of the same project even on another port; this
  // short-lived one on its own port must not depend on whether a developer's preview is running.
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
      if (res.status === 206 && body[0] === 0x1a && body[1] === 0x45 && exited === null) return; // EBML magic
      throw new Error(`/__movie answered ${res.status}`);
    } catch (e) {
      if (/answered/.test(e.message)) throw e;
      await sleep(300);
    }
  }
  throw new Error('vite preview did not come up within 30 s');
}

// ---- helpers on the page -------------------------------------------------------------------

/** window.popcornPlayer.report(), or null before a player exists. */
const getReport = (page) => page.evaluate(() => window.popcornPlayer?.report() ?? null);

async function pageAlert(page) {
  const alert = page.locator('.error[role="alert"]');
  if (!(await alert.count())) return null;
  return (await alert.first().innerText()).replace(/\s+/g, ' ').trim();
}

function sample(r, t0) {
  const p = r.playback;
  return {
    wallSec: r1((Date.now() - t0) / 1000),
    movieTimeSec: p.movieTimeSec,
    paused: p.paused,
    readyState: p.readyState,
    totalFrames: p.totalFrames,
    droppedFrames: p.droppedFrames,
    stalls: p.stalls.length,
  };
}

/** Text of chrome://gpu, which renders inside shadow roots. Best effort. */
async function gpuInfo(context) {
  const page = await context.newPage();
  try {
    await page.goto('chrome://gpu', { timeout: 10_000 });
    await sleep(1500);
    return await page.evaluate(() => {
      const out = [];
      const walk = (node) => {
        if (node.nodeType === Node.TEXT_NODE) {
          const t = node.textContent.trim();
          if (t) out.push(t);
          return;
        }
        if (node.shadowRoot) walk(node.shadowRoot);
        for (const c of node.childNodes) walk(c);
      };
      walk(document.body);
      return out.join('\n');
    });
  } finally {
    await page.close().catch(() => undefined);
  }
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
    channel: 'chrome',
    headless: HEADLESS,
    args: ['--autoplay-policy=no-user-gesture-required'],
    ignoreDefaultArgs: ['--mute-audio'],
  });
  const context = await browser.newContext({ viewport: { width: 1280, height: 900 } });
  const page = await context.newPage();
  page.on('console', (m) => {
    if (m.type() !== 'error') return;
    const at = m.location()?.url ? ` (${new URL(m.location().url).pathname})` : '';
    if (at === ' (/favicon.ico)') return; // the spike has no favicon
    result.pageErrors.push(`console: ${m.text()}${at}`);
  });
  page.on('pageerror', (e) => result.pageErrors.push(`pageerror: ${e.message}`));
  page.on('response', (res) => res.status() >= 400 && result.pageErrors.push(`HTTP ${res.status()} ${new URL(res.url()).pathname}`));

  result.environment.chromeVersion = browser.version();
  result.environment.os = osDescription();

  await page.goto(new URL('?movie=/__movie', BASE_URL).href);
  Object.assign(
    result.environment,
    await page.evaluate(async () => {
      const ua = navigator.userAgentData;
      const hi = ua ? await ua.getHighEntropyValues(['platform', 'platformVersion', 'architecture', 'bitness', 'fullVersionList']).catch(() => null) : null;
      return { userAgent: navigator.userAgent, userAgentData: hi };
    }),
  );

  // 1. start
  const t0 = Date.now();
  await page.getByRole('button', { name: /Play test movie/ }).click();
  let triedAnyway = false;
  let r = null;
  while (true) {
    if (Date.now() - t0 > START_TIMEOUT_MS) {
      result.reasons.push(`playback did not start within ${START_TIMEOUT_MS / 1000} s (status: ${await page.locator('.status').innerText()})`);
      return;
    }
    const alert = await pageAlert(page);
    if (alert) {
      const tryAnyway = page.getByRole('button', { name: 'Try anyway' });
      if (!triedAnyway && (await tryAnyway.count())) {
        result.notes.push(`The page refused HDR10 (${alert}); clicked "Try anyway" and continued.`);
        triedAnyway = true;
        await tryAnyway.click();
        await sleep(500);
        continue;
      }
      result.pageAlert = alert;
      result.report = await getReport(page);
      result.reasons.push(`the page stopped with: ${alert}`);
      return;
    }
    r = await getReport(page);
    if (r?.errors?.length) break;
    if (r && !r.playback.paused && r.playback.movieTimeSec > 0.3) break;
    if (/blocked autoplay/.test(await page.locator('.status').innerText())) {
      result.notes.push('Autoplay was blocked; started the video with video.play().');
      await page.evaluate(() => document.querySelector('video')?.play());
    }
    await sleep(500);
  }
  result.numbers.startWallSec = r1((Date.now() - t0) / 1000);

  // 2. untouched playback
  const playStart = Date.now();
  const before = r.playback;
  while (true) {
    await sleep(1000);
    r = await getReport(page);
    result.samples.push({ phase: 'play', ...sample(r, playStart) });
    const wall = (Date.now() - playStart) / 1000;
    const advance = r.playback.movieTimeSec - before.movieTimeSec;
    if (r.errors.length || (await pageAlert(page))) break;
    if (wall >= PLAY_SEC && (advance >= MIN_ADVANCE_SEC || wall >= PLAY_MAX_SEC)) break;
  }
  const playWall = (Date.now() - playStart) / 1000;
  result.numbers.play = {
    wallSec: r1(playWall),
    fromMovieSec: before.movieTimeSec,
    toMovieSec: r.playback.movieTimeSec,
    advanceSec: r1(r.playback.movieTimeSec - before.movieTimeSec),
    framesBefore: before.totalFrames,
    framesAfter: r.playback.totalFrames,
  };

  // 3. seek to 0:40 through the page's own seek field
  const seeksBefore = r.seeks.length;
  const seekStart = Date.now();
  await page.getByLabel('Seek to time').fill(`0:00:${SEEK_TO_SEC}`);
  await page.getByRole('button', { name: 'Seek', exact: true }).click();
  let landed = false;
  let resumed = false;
  while (Date.now() - seekStart < 45_000) {
    await sleep(500);
    r = await getReport(page);
    result.samples.push({ phase: 'seek', ...sample(r, seekStart) });
    if (r.errors.length || (await pageAlert(page))) break;
    const t = r.playback.movieTimeSec;
    // From ~20 s, natural playback cannot reach 0:39.5 within 10 s: being there means the seek landed.
    if (!landed && t >= SEEK_TO_SEC - 0.5 && Date.now() - seekStart < 10_000 && r.seeks.length > seeksBefore) landed = true;
    if (landed && !r.playback.paused && t >= SEEK_TO_SEC + AFTER_SEEK_SEC) {
      resumed = true;
      break;
    }
  }
  const seekStat = r.seeks[r.seeks.length - 1] ?? null;
  result.numbers.seek = { landed, resumed, wallSec: r1((Date.now() - seekStart) / 1000), stat: seekStat };

  await page.screenshot({ path: path.join(OUT, 'screenshot.png'), fullPage: true }).catch((e) => result.notes.push(`screenshot failed: ${e.message}`));
  r = await getReport(page);
  result.report = r;
  result.pageAlert = await pageAlert(page);

  try {
    const gpu = await gpuInfo(context);
    fs.writeFileSync(path.join(OUT, 'gpu.txt'), gpu);
    // The page renders "key", ":", "value" (or "key:", "value") as separate text nodes.
    const l = gpu.split('\n');
    const pairs = [];
    for (let i = 0; i + 1 < l.length; i++) {
      if (l[i + 1] === ':' && i + 2 < l.length) pairs.push([l[i], l[i + 2]]);
      else if (l[i].length > 1 && l[i].endsWith(':')) pairs.push([l[i].slice(0, -1), l[i + 1]]);
    }
    result.environment.gpuVideoLines = [
      ...new Set(pairs.filter(([k]) => /^(Video Decode|GL_RENDERER|Decode hevc main( 10)?)$/i.test(k)).map(([k, v]) => `${k}: ${v}`)),
    ];
  } catch (e) {
    result.notes.push(`chrome://gpu not read: ${e.message}`);
  }
}

// ---- verdict, summary, outputs ------------------------------------------------------------

function judge() {
  const r = result.report;
  const reasons = result.reasons;
  if (r) {
    const s = r.support;
    if (!s?.hevcOk) reasons.push('support.hevcOk is not true (Chrome cannot decode this HEVC stream through MSE)');
    if (!s?.audioOk) reasons.push('support.audioOk is not true (AAC in MSE not supported)');
    if (r.errors?.length) reasons.push(`player errors: ${r.errors.join(' | ')}`);
  } else if (!reasons.length) {
    reasons.push('no report from window.popcornPlayer');
  }
  const play = result.numbers.play;
  if (play) {
    if (!(play.advanceSec >= MIN_ADVANCE_SEC)) reasons.push(`playback advanced only ${play.advanceSec} s in ${play.wallSec} s (need ${MIN_ADVANCE_SEC} s)`);
    if (!(play.framesAfter > play.framesBefore)) reasons.push(`totalFrames did not increase (${play.framesBefore} -> ${play.framesAfter})`);
  } else if (r && !reasons.length) {
    reasons.push('playback phase did not run');
  }
  const seek = result.numbers.seek;
  if (seek && !seek.landed) reasons.push(`seek to 0:${SEEK_TO_SEC} did not land within 10 s`);
  else if (seek && !seek.resumed) reasons.push(`playback did not resume after the seek to 0:${SEEK_TO_SEC}`);
  else if (!seek && play) reasons.push('seek phase did not run');
  result.reasons = [...new Set(reasons)];
  result.verdict = result.reasons.length ? 'FAIL' : 'PASS';
}

const yn = (b) => (b === true ? 'yes' : b === false ? 'no' : 'n/a');
const dec = (d) => (d ? `supported ${yn(d.supported)}, smooth ${yn(d.smooth)}, power efficient ${yn(d.powerEfficient)}${d.error ? ` (${d.error})` : ''}` : 'n/a');

function summaryMarkdown() {
  const r = result.report;
  const e = result.environment;
  const o = e.os ?? {};
  const osText = o.macOS ? `macOS ${o.macOS} (${o.arch}${o.cpu ? `, ${o.cpu}` : ''})` : `${o.platform} ${o.version ?? o.release} (${o.arch})`;
  const lines = [`## Player spike in Chrome: ${result.verdict}`, ''];
  if (result.reasons.length) lines.push('**Why it failed**', '', ...result.reasons.map((x) => `- ${x}`), '');
  if (result.notes.length) lines.push(...result.notes.map((x) => `- Note: ${x}`), '');
  const rows = [
    ['Chrome', e.chromeVersion ?? 'n/a'],
    ['OS', osText],
    ['User agent', e.userAgent ?? 'n/a'],
  ];
  if (r) {
    const s = r.support ?? {};
    const p = r.playback;
    const play = result.numbers.play;
    const seek = result.numbers.seek;
    rows.push(
      ['Clip', `${r.movie?.video ?? 'n/a'}; ${r.movie?.audioIn ?? ''} -> ${r.movie?.audioOut ?? ''}`],
      ['Codec strings', r.codecs ? `${r.codecs.video} · ${r.codecs.audio}` : 'n/a'],
      ['hevcOk / audioOk / hdrOk', `${yn(s.hevcOk)} / ${yn(s.audioOk)} / ${yn(s.hdrOk)}`],
      ['decodingInfo, HDR10', dec(s.decodingHdr)],
      ['decodingInfo, no HDR fields', dec(s.decodingSdr)],
      ['Colour / HDR metadata', `${JSON.stringify(r.movie?.colour ?? null)}; mastering ${r.movie?.masteringDisplay ? 'yes' : 'none'}; CLL ${r.movie?.contentLightLevel ? `${r.movie.contentLightLevel.maxCLL}/${r.movie.contentLightLevel.maxFALL}` : 'none'}`],
      ['Startup', `playing ${r.startup?.selectToPlayingMs ?? 'n/a'} ms after Play · first frame ${r.startup?.firstFrameMs ?? 'n/a'} ms · ffmpeg.wasm load ${r.startup?.ffmpegLoadMs?.join(', ') ?? 'n/a'} ms`],
      ['Playback', play ? `${play.fromMovieSec} s -> ${play.toMovieSec} s (advanced ${play.advanceSec} s in ${play.wallSec} s wall); frames ${play.framesBefore} -> ${play.framesAfter}` : 'n/a'],
      ['Seek to 0:40', seek ? `landed ${yn(seek.landed)}, resumed ${yn(seek.resumed)}; seeked ${seek.stat?.seekedMs ?? 'n/a'} ms, first frame ${seek.stat?.firstFrameMs ?? 'n/a'} ms, in buffer ${yn(seek.stat?.buffered)}` : 'n/a'],
      ['Dropped frames (info only)', `${p.droppedFrames} / ${p.totalFrames} (${p.droppedPct}%)`],
      ['Stalls (info only)', `${p.stalls.length}${p.stalls.length ? ` (${p.stalls.map((x) => `${x.ms} ms at ${x.atSec} s`).join(', ')})` : ''}; during seeks ${p.stallsDuringSeeks}`],
      ['Windows', `${r.windows.produced} produced, realtime factor ${r.windows.avgRealtimeFactor ?? 'n/a'}x, ffmpeg runs ${r.windows.ffmpegEncodes}, failures ${r.windows.ffmpegFailures}`],
      ['Player errors', r.errors.length ? r.errors.join(' | ') : 'none'],
    );
  }
  if (e.gpuVideoLines?.length) rows.push(['chrome://gpu (excerpt)', e.gpuVideoLines.join('; ').slice(0, 600)]);
  if (result.pageErrors.length) rows.push(['Page console errors', result.pageErrors.slice(0, 5).join(' | ').slice(0, 600)]);
  const cell = (x) => String(x).replace(/\|/g, '\\|').replace(/\n/g, ' ');
  lines.push('| | |', '| --- | --- |', ...rows.map(([k, v]) => `| ${cell(k)} | ${cell(v)} |`), '');
  lines.push(`> ${CAVEAT}`, '', 'Full report JSON, screenshot and chrome://gpu text are in the workflow artifact.', '');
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
  const oneLine = result.verdict === 'PASS' ? 'decoded and played, seek resumed' : result.reasons.join('; ');
  if (IN_ACTIONS) {
    const esc = (s) => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');
    console.log(`::${result.verdict === 'PASS' ? 'notice' : 'error'} title=Player spike in Chrome::${esc(`${result.verdict}: ${oneLine}`)}`);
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
