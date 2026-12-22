// The website gone while the movie plays (its server stopped, or a new version put up in its place): the
// host's page must play on. It once fetched the audio converter again every 60 pieces of movie, about
// every four minutes. Here the server stops once the movie plays, and seeks ask for well over 60 pieces.
//
//   MOVIE_PATH=/path/to/movie.mkv node scripts/site-gone-check.mjs     (after `npm run build`)
//
// Headless Chrome, muted, about a minute. The movie needs to be longer than 25 minutes or so.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4213);
const base = `http://localhost:${port}/`;
const PIECES = 130; // two replacements of the converter
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use`);
const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { cwd: root, stdio: 'ignore' });
let browser = null;
let failed = null;
let seeks = 0;
let made = 0;
try {
  for (let i = 0; i < 60 && !(await fetch(base).then((r) => r.ok, () => false)); i++) await sleep(250);
  browser = await chromium.launch({ channel: process.env.E2E_CHANNEL ?? 'chrome', headless: true, args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
  const page = await browser.newPage();
  // Counts the pieces: each is one message with "exec" to a converter.
  await page.addInitScript(() => {
    window.pieces = 0;
    const real = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (m, ...rest) {
      if (m?.type === 'EXEC') window.pieces++;
      return real.call(this, m, ...rest);
    };
  });
  await page.goto(`${base}?dev=1&tabs=0&hdr=ignore`);
  await page.locator('.local-movie input[type=file]').first().setInputFiles(process.env.MOVIE_PATH);
  const state = () => page.evaluate(() => {
    const v = document.querySelector('.local-movie video');
    return { ready: v?.readyState ?? 0, at: v?.currentTime ?? 0, pieces: window.pieces, alert: document.querySelector('.error[role="alert"]')?.innerText ?? null };
  });
  const playable = async (what, ms) => {
    const anyway = page.getByRole('button', { name: 'Try anyway' });
    for (const end = Date.now() + ms; ; await sleep(100)) {
      if (await anyway.count()) await anyway.click().catch(() => {});
      const s = await state();
      if (s.ready >= 3) return s;
      if (Date.now() > end) throw new Error(`${what}: ${JSON.stringify(s)}`);
    }
  };
  await playable('the movie does not start', 30_000);
  await page.evaluate(() => document.querySelector('.local-movie video').play());
  await sleep(1000);
  server.kill();
  for (let i = 0; i < 20 && (await fetch(base).then(() => true, () => false)); i++) await sleep(250);
  if (await fetch(base).then(() => true, () => false)) throw new Error('the server did not stop');
  for (let at = 60; made < PIECES; at += 45) {
    await page.evaluate((sec) => { document.querySelector('.local-movie video').currentTime = sec; }, at);
    seeks++;
    await sleep(700);
    made = (await playable(`stopped after ${made} pieces`, 15_000)).pieces;
    if (seeks > 60) throw new Error(`only ${made} pieces after ${seeks} seeks`);
  }
  await sleep(1000);
} catch (e) {
  failed = e.message.split('\n')[0];
} finally {
  await browser?.close().catch(() => {});
  server.kill();
}
console.log(failed ? `FAIL: ${failed}` : `PASS: ${made} pieces of movie made without the website, ${seeks} seeks`);
process.exit(failed ? 1 : 0);
