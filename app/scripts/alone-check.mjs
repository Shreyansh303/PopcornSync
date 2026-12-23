// How many movie frames this computer drops when it only plays a file: one page, no room, nobody
// watching along. It tells a computer too slow for the film from a fault in watching together. It
// measures and never fails for dropped frames. Run after `npm run build`:
//
//   node scripts/alone-check.mjs movie.mkv [more.mkv ...]
//
// Muted. About 15 s a movie.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4211);
const base = `http://localhost:${port}/`;
const SECONDS = 8;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const frames = (page) => page.evaluate(() => {
  const v = document.querySelector('.local-movie video');
  const q = v.getVideoPlaybackQuality();
  return { total: q.totalVideoFrames, dropped: q.droppedVideoFrames, at: v.currentTime, size: `${v.videoWidth}x${v.videoHeight}` };
});

let failed = false;
const lines = [];
for (const movie of process.argv.slice(2)) {
  let server = null;
  let browser = null;
  try {
    if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use`);
    server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore', env: { ...process.env, MOVIE_PATH: movie } });
    for (let i = 0; i < 60 && !(await fetch(base).then((r) => r.ok, () => false)); i++) await sleep(250);
    browser = await chromium.launch({ channel: process.env.E2E_CHANNEL ?? 'chrome', headless: process.env.E2E_HEADLESS === '1', args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required'] });
    const page = await browser.newPage({ viewport: { width: 960, height: 700 } });
    await page.goto(`${base}?dev=1&movie=/__movie&tabs=0&hdr=ignore`);
    await page.getByRole('button', { name: /Play test movie/ }).click();
    const anyway = page.getByRole('button', { name: 'Try anyway' }); // Chrome may refuse the HDR picture here
    for (let i = 0; ; i++) {
      if (await page.evaluate(() => (document.querySelector('.local-movie video')?.readyState ?? 0) >= 3)) break;
      if (i > 150) throw new Error('it did not start within 30 s');
      if (await anyway.count()) await anyway.click().catch(() => {});
      await sleep(200);
    }
    await page.evaluate(() => {
      const v = document.querySelector('.local-movie video');
      v.scrollIntoView({ block: 'center' });
      return v.play();
    });
    await sleep(2000);
    const a = await frames(page);
    await sleep(SECONDS * 1000);
    const b = await frames(page);
    lines.push(`${b.size}: ${b.dropped - a.dropped} of ${b.total - a.total} frames dropped, ${(b.at - a.at).toFixed(1)} s of movie in ${SECONDS} s`);
  } catch (e) {
    failed = true;
    lines.push(`could not play ${path.basename(movie)}: ${e.message.split('\n')[0]}`);
  } finally {
    await browser?.close().catch(() => {});
    server?.kill();
    for (let i = 0; i < 20 && (await fetch(base).then(() => true, () => false)); i++) await sleep(250);
  }
}
console.log(lines.join('\n'));
if (process.env.GITHUB_ACTIONS) console.log(`::notice title=One page, only playing::${lines.join('%0A')}`);
process.exit(failed ? 1 : 0);
