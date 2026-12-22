// The movie night (?ui=1) with a real movie, two people, a window each, muted: invite, join, choose,
// ready, Start, then 20 s each of the gap between the two and of dropped frames with the controls
// shown, with them hidden, and with the bare picture (everything over it taken away), the viewer
// reloads, and 10 s more. Chrome's fake microphone only. Run after `npm run build`:
//
//   MOVIE_PATH=/path/to/movie.mkv node scripts/night-movie.mjs [maker|joiner] [end]
//
// The first argument says who hosts. With `end`, instead of the measuring: the last seconds of the
// movie, the end screen, what is left on the viewer's disk, "Copy details" and "Watch again" (a minute). SUBS_PATH (optional) is served beside the movie; E2E_HDR=ignore plays
// although Chrome reports the HDR picture as unsupported. About two and a half minutes.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { absStats } from './watch-stats.mjs';
import { root, sample, sleep, writeFakeVoice } from './watch-lib.mjs';

const hosting = process.argv[2] === 'joiner' ? 'joiner' : 'maker';
const toTheEnd = process.argv.includes('end');
const port = Number(process.env.E2E_PORT ?? 4203);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1${process.env.E2E_HDR === 'ignore' ? '&hdr=ignore' : ''}`;
if (!fs.existsSync(process.env.MOVIE_PATH ?? '')) {
  console.error('night-movie: set MOVIE_PATH to a local movie');
  process.exit(2);
}
let failed = 0;
let server = null;
let browser = null;
const errors = [];
const started = Date.now();
const at = () => `${String(Math.round((Date.now() - started) / 1000)).padStart(3)} s`;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${at()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
  return ok;
};
async function until(what, fn, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn().catch(() => false)) return check(what, true);
    if (Date.now() > end) throw new Error(`never: ${what}`);
    await sleep(100);
  }
}
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const is = (what, page, test, ms) => until(what, async () => test(await night(page)), ms);
const moving = (page) => page.evaluate(() => window.popcornSync?.stats().moving === true);

async function inSync(name, host, viewer, seconds) {
  const gaps = [];
  for (let i = 0; i < seconds * 4; i++) {
    const s = await sample(host, viewer);
    if (s.both) gaps.push(s.gapMs);
    await sleep(250);
  }
  const g = absStats(gaps);
  check(`${name}: gap p95 under 50 ms over ${seconds} s`, g.samples >= seconds * 3 && g.p95Ms < 50, g);
}

const frames = (page) => page.evaluate(() => {
  const q = document.querySelector('.player__video video').getVideoPlaybackQuality();
  return { total: q.totalVideoFrames, dropped: q.droppedVideoFrames };
});

/** 20 s as the screen is: the gap, and each laptop's frames. */
async function stretch(name, host, viewer) {
  const before = [await frames(host), await frames(viewer)];
  await inSync(name, host, viewer, 20);
  const after = [await frames(host), await frames(viewer)];
  const [h, v] = after.map((a, i) => ({ frames: a.total - before[i].total, dropped: a.dropped - before[i].dropped }));
  console.log(`      ${name}: host ${h.dropped} of ${h.frames} frames dropped, viewer ${v.dropped} of ${v.frames}`);
  return h.dropped + v.dropped;
}

/** The pointer on the control bar holds it; anywhere else it goes 3 s after the last move. */
async function controls(pages, shown) {
  for (const page of pages) {
    const size = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
    await page.mouse.move(size[0] / 2, shown ? size[1] - 40 : size[1] / 3, { steps: 3 });
  }
  await sleep(shown ? 500 : 4000);
  for (const page of pages) {
    check(`the controls are ${shown ? 'shown' : 'hidden'}`, (await page.evaluate(() => Boolean(document.querySelector('.controls') && !document.querySelector('.controls').closest('.is-hidden')))) === shown);
  }
}

/** Every file in this browser's own storage for the site, with its size. */
const stored = (page) => page.evaluate(async () => {
  const files = [];
  const walk = async (dir, at) => {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') await walk(h, `${at}${name}/`);
      else files.push([at + name, (await h.getFile()).size]);
    }
  };
  await walk(await navigator.storage.getDirectory(), '');
  return files;
});

async function theEnd(host, viewer) {
  const title = (await night(host)).movie;
  await until('parts of the movie are on the viewer’s disk', async () => (await stored(viewer)).reduce((n, f) => n + f[1], 0) > 5e6);
  await host.bringToFront();
  await host.locator('.seek').focus();
  await host.keyboard.press('End');
  await is('the end screen on the host', host, (s) => s.stage === 'ended', 40_000);
  await is('and on the viewer', viewer, (s) => s.stage === 'ended', 10_000);
  await is('the viewer has deleted the movie', viewer, (s) => s.deleted, 15_000);
  await is('and the host knows', host, (s) => s.deleted, 5000);
  const left = await stored(viewer);
  check('nothing is left on the viewer’s disk', left.length === 0, left.length);
  if (process.env.SHOTS) for (const [who, page] of [['host', host], ['viewer', viewer]]) await page.screenshot({ path: path.join(process.env.SHOTS, `end-${who}.png`) });

  for (const [who, page] of [['host', host], ['viewer', viewer]]) {
    await page.evaluate(() => {
      window.copied = '';
      navigator.clipboard.writeText = async (text) => void (window.copied = text);
    });
    await page.locator('.topbar button').last().click();
    const button = page.locator('[data-details]');
    if (!(await button.isVisible().catch(() => false))) await page.getByRole('tab', { name: /room/i }).click();
    await button.click();
    const text = await page.evaluate(() => window.copied);
    const key = await page.evaluate(() => JSON.parse(localStorage.getItem('popcornsync.room')).key);
    const bad = [key, '.mkv', '.srt', title?.title ?? 'no title', path.basename(process.env.MOVIE_PATH), os.userInfo().username, ...Object.values(os.networkInterfaces()).flat().map((n) => n.address)]
      .filter((w) => w && text.toLowerCase().includes(w.toLowerCase()));
    if (/\b(Ann|Bo)\b/i.test(text)) bad.push('a name'); // whole words: "channels" has one in it
    check(`"Copy details" on the ${who} has numbers and nothing private`, text.includes('stage=ended') && text.split('\n').length > 20 && bad.length === 0, [text.split('\n').length, bad.length]);
    if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, `details-${who}.txt`), text);
    await page.keyboard.press('Escape');
  }

  await host.bringToFront();
  await host.getByRole('button', { name: 'Watch again', exact: true }).click();
  await until('"Watch again" plays it on both, from the beginning', async () => (await moving(host)) && (await moving(viewer)) && (await host.evaluate(() => window.popcornSync.stats().positionSec)) < 30, 40_000);
  await sleep(3000);
  await inSync('the second time', host, viewer, 5);
}

async function main() {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  await until('the preview server is up', async () => (await fetch(base)).ok);
  const voice = writeFakeVoice(path.join(os.tmpdir(), 'night-movie-voice.wav'));
  browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: process.env.E2E_HEADLESS === '1',
    args: [
      '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${voice}`,
      '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion',
      '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding',
    ],
  });
  const laptop = async (who, left) => {
    const context = await browser.newContext({ viewport: { width: 960, height: 600 } });
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => {
      const url = m.location()?.url ?? '';
      if (m.type() === 'error' && !url.endsWith('/favicon.ico')) errors.push(`${who}: ${m.text()} ${url ? new URL(url).pathname : ''}`);
    });
    const cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left, top: 40 } }).catch(() => {});
    return page;
  };
  const maker = await laptop('maker', 0);
  const joiner = await laptop('joiner', 700);

  await maker.goto(app);
  await maker.locator('#setup-you').fill('Ann');
  await maker.keyboard.press('Tab');
  await maker.keyboard.type('Bo');
  await maker.keyboard.press('Enter');
  const link = await maker.locator('#invite-link').inputValue({ timeout: 20_000 });
  const invite = new URL(link);
  if (process.env.E2E_HDR === 'ignore') invite.searchParams.set('hdr', 'ignore');
  await joiner.goto(invite.href);
  await joiner.locator('#invite-name').press('Enter', { timeout: 20_000 });
  await sleep(3000);
  if (!(await maker.locator('.lobby').count())) await maker.goto(app);
  await is('invited and joined: both in the lobby', maker, (s) => s?.synced, 60_000);
  await is('the joiner too', joiner, (s) => s?.synced, 60_000);

  const host = hosting === 'maker' ? maker : joiner;
  const viewer = hosting === 'maker' ? joiner : maker;
  await host.bringToFront();
  await host.evaluate(() => window.popcornNight.chooseTestMovie());
  await is(`the ${hosting} chose the movie and hosts`, host, (s) => s.role === 'host' && s.movie !== null);
  await is('it plays on the other laptop', host, (s) => s.canPlay.them === true);
  await is('the connection was measured', host, (s) => s.speed.measured !== null, 40_000);
  const lobby = await night(host);
  console.log(`      link ${Math.round((lobby.speed.measured * 8) / 1e6)} Mbps, movie ${Math.round((lobby.speed.need * 8) / 1e6)} Mbps, subtitles ${lobby.subs.file ? 'attached' : 'none'}`);
  await viewer.bringToFront();
  await viewer.keyboard.press('r');
  await is('ready', host, (s) => s.start.allowed);
  await host.bringToFront();
  await host.getByRole('button', { name: 'Start the movie', exact: true }).click();
  await until('the movie plays on both', async () => (await moving(host)) && (await moving(viewer)), 30_000);
  check('full screen on the laptop that pressed Start', await host.evaluate(() => document.fullscreenElement?.classList.contains('player') ?? false));
  // One screen here: the host's full-screen window would cover the other one.
  await host.evaluate(() => document.exitFullscreen());
  await viewer.bringToFront();
  await viewer.evaluate(() => {
    window.fullCalls = 0;
    window.fullErrors = [];
    window.keysSeen = [];
    window.addEventListener('keydown', (e) => window.keysSeen.push(`${e.key} ${e.isTrusted} ${document.hasFocus()}`), true);
    const real = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function (...a) {
      window.fullCalls++;
      return real.apply(this, a).catch((e) => {
        window.fullErrors.push(`${e.message}; active ${navigator.userActivation.isActive}; ${document.visibilityState}`);
        throw e;
      });
    };
  });
  await viewer.keyboard.press('f');
  await sleep(2000);
  const full = await viewer.evaluate(() => [document.fullscreenElement?.classList.contains('player') ?? false, window.fullCalls, window.fullErrors, window.keysSeen, document.hasFocus(), document.querySelector('.layer-notes')?.textContent]);
  check('and on the other after its next key', full[0], full.slice(1));
  await sleep(3000);
  const both = [host, viewer];
  if (toTheEnd) {
    await theEnd(host, viewer);
    check('no page or console errors', errors.length === 0, errors.slice(0, 8));
    return;
  }
  await controls(both, true);
  const shown = await stretch('controls shown', host, viewer);
  await controls(both, false);
  const hidden = await stretch('controls hidden', host, viewer);
  for (const page of both) await page.addStyleTag({ content: '.player__stage > :not(.player__video) { display: none !important; }' });
  const bare = await stretch('bare picture', host, viewer);
  // A frame or two either way is the laptop, not the screen.
  check('no more frames dropped with the player than with the bare picture', shown <= bare + 5 && hidden <= bare + 5, { shown, hidden, bare });

  await viewer.reload();
  await until('the viewer reloads straight back into the movie', async () => (await night(viewer))?.stage === 'watching' && (await moving(viewer)) && (await moving(host)), 40_000);
  const need = await night(viewer);
  check('without a press', need.needPress === false);
  await sleep(4000);
  await inSync('after the reload', host, viewer, 10);
  const pos = await host.evaluate(() => window.popcornSync.stats().positionSec);
  check('further on, not from the beginning', pos > 30, Math.round(pos));
  check('no page or console errors', errors.length === 0, errors.slice(0, 8));
}

const watchdog = setTimeout(async () => {
  console.log('night-movie: timed out');
  await browser?.close().catch(() => {});
  server?.kill();
  process.exit(1);
}, 220_000);
try {
  await main();
} catch (e) {
  check('the run', false, e.message);
  for (const context of browser?.contexts() ?? []) for (const p of context.pages()) console.log(JSON.stringify(await night(p).catch(() => null)));
} finally {
  clearTimeout(watchdog);
  await browser?.close().catch(() => {});
  server?.kill();
}
console.log(`\n${failed ? `FAIL: ${failed} check(s)` : 'PASS'} in ${Math.round((Date.now() - started) / 1000)} s, ${hosting} hosting`);
process.exit(failed ? 1 : 0);
