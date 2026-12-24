// Back in the movie after a reload, in headless Chrome, two people with separate profiles: the one who
// watches, the one with the file, and both at once; how long each takes, and where the time goes. Mute and
// deafen are kept. Run after `npm run build`; needs playwright-core. About a minute, muted.
//
//   node scripts/rejoin-check.mjs [viewer|host|both ...]     TIMES=3 repeats the reload; LOG=1 prints the rooms' logs
import { letIn } from './let-in.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { loadCore } from './ffmpeg-node.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4219);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1&hdr=ignore`;
const times = Number(process.env.TIMES ?? 1);
const only = process.argv.slice(2);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'popcorn-rejoin-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let server;
const browsers = [];
const errors = [];
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
  return ok;
};
async function until(fn, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn().catch(() => false)) return true;
    if (Date.now() > end) return false;
    await sleep(50);
  }
}
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const at = (page) => page.evaluate(() => {
  const v = document.querySelector('.player__video video');
  return v ? { t: v.currentTime, moving: !v.paused && window.popcornSync?.stats().moving === true, frames: v.getVideoPlaybackQuality().totalVideoFrames } : null;
});
const plays = (page, ms = 60_000) => until(async () => {
  const a = await at(page);
  if (!a?.moving) return false;
  await sleep(250);
  const b = await at(page);
  return b.t > a.t && b.frames > a.frames;
}, ms);

async function film() {
  const { core, lines } = await loadCore();
  const name = 'a.mkv';
  const code = core.exec('-hide_banner', '-loglevel', 'error', '-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=400', '-f', 'lavfi', '-i', 'sine=f=300:d=400', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-threads', '1', '-c:a', 'aac', name);
  if (code) throw new Error(lines.slice(-2).join(' | '));
  fs.writeFileSync(path.join(dir, name), core.FS.readFile(name));
  return path.join(dir, name);
}

async function watching(file) {
  const page = async (who) => {
    // A browser each: two laptops, and none of them in the background.
    const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL ?? 'chrome', headless: true, args: ['--mute-audio', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns', '--enable-gpu'] });
    browsers.push(browser);
    const p = await (await browser.newContext({ viewport: { width: 1280, height: 720 }, permissions: ['microphone'] })).newPage();
    await p.addInitScript(letIn);
    p.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    p.on('console', (m) => m.type() === 'error' && !/^WebSocket connection to 'wss:/.test(m.text()) && !m.location().url.endsWith('favicon.ico') && errors.push(`${who}: ${m.text()}`));
    return p;
  };
  const [ann, bo] = [await page('Ann'), await page('Bo')];
  await ann.goto(app);
  await ann.locator('[data-make]').first().click();
  await ann.locator('#setup-you').fill('Ann');
  await ann.keyboard.press('Tab');
  await ann.keyboard.type('Bo');
  await ann.keyboard.press('Enter');
  const link = new URL(await ann.locator('#invite-link').inputValue({ timeout: 20_000 }));
  link.searchParams.set('hdr', 'ignore');
  await bo.goto(link.href);
  await bo.locator('#invite-name').press('Enter', { timeout: 20_000 });
  for (const p of [ann, bo]) if (!(await until(async () => (await night(p))?.synced, 40_000))) throw new Error('the two never linked');
  if (!(await ann.locator('.lobby').count())) await ann.goto(app);
  await until(async () => (await night(ann))?.synced && (await night(bo))?.synced, 40_000);
  await ann.locator('.movie-input').setInputFiles([file]);
  await until(async () => (await night(bo))?.movie && (await night(bo)).canPlay.you);
  await bo.evaluate(() => window.popcornNight.setReady(true));
  await until(async () => { await bo.evaluate(() => window.popcornNight.start(true)); return (await night(bo)).stage !== 'lobby'; });
  if (!(await plays(ann)) || !(await plays(bo))) throw new Error('the movie never started');
  // Far in, so that loading the beginning first would show.
  await ann.evaluate(() => { const v = document.querySelector('.player'); v.focus(); });
  for (let i = 0; i < 12; i++) await ann.keyboard.press('ArrowRight');
  await until(async () => (await at(bo))?.t > 100 && (await at(bo)).moving);
  await sleep(6000); // long enough for the place to be known on both sides
  return [ann, bo];
}

/** Milliseconds from the reload to each stage on `page`. */
async function back(page, stages) {
  const t0 = Date.now();
  const out = {};
  await page.reload({ waitUntil: 'commit' });
  for (const [name, fn, ms = 60_000] of stages) {
    if (!(await until(() => fn(page), ms))) return { ...out, [name]: 'never' };
    out[name] = Date.now() - t0;
  }
  return out;
}
const linked = ['linked', async (p) => (await night(p))?.linked];
const synced = ['synced', async (p) => (await night(p))?.synced];
const player = ['player', async (p) => (await at(p)) !== null];
const moving = ['moving', async (p) => (await at(p))?.moving];
const asked = ['asked for the file', async (p) => (await night(p))?.needFile];
const logs = async (pages) => {
  if (!process.env.LOG) return;
  for (const [who, p] of Object.entries(pages)) console.log(`--- ${who}\n${(await p.evaluate(() => window.popcornNight.netLog().map((e) => JSON.stringify(e)))).join('\n')}`);
};

const cases = {
  async viewer(file) {
    const [ann, bo] = await watching(file);
    for (let i = 0; i < times; i++) {
      const before = (await at(bo)).t;
      await bo.keyboard.press('m');
      await sleep(300);
      const muted = (await night(bo)).muted;
      const t = await back(bo, [linked, synced, player, moving]);
      await logs({ ann, bo });
      check(`the one who watches reloads: back in the movie within 12 s`, t.moving < 12_000, t);
      const [a, b] = [await at(ann), await at(bo)];
      check('at the same spot, together', a && b && b.t > before - 3 && b.t < before + 30 && Math.abs(a.t - b.t) < 1, { before, ann: a?.t, bo: b?.t });
      check('still muted', muted === true && await until(async () => (await night(bo)).muted === true, 3000), { muted, now: (await night(bo)).muted });
      await bo.keyboard.press('m');
      await sleep(5000);
    }
  },
  async host(file) {
    const [ann, bo] = await watching(file);
    for (let i = 0; i < times; i++) {
      const before = (await at(bo)).t;
      await ann.keyboard.press('d');
      await sleep(300);
      const t = await back(ann, [linked, synced, asked]);
      check('the one with the file reloads: asked for the file within 8 s', t['asked for the file'] < 8000, t);
      const t0 = Date.now();
      await ann.locator('.movie-input').setInputFiles([file]);
      const ok = await plays(ann) && await plays(bo);
      await logs({ ann, bo });
      check('and with it the movie goes on within 8 s', ok && Date.now() - t0 < 8000, `${Date.now() - t0} ms`);
      const [a, b] = [await at(ann), await at(bo)];
      check('at the same spot, together', a && b && a.t > before - 3 && a.t < before + 30 && Math.abs(a.t - b.t) < 1, { before, ann: a?.t, bo: b?.t });
      check('still deafened', (await night(ann)).deaf === true);
      await ann.keyboard.press('d');
      await sleep(5000);
    }
  },
  async both(file) {
    const [ann, bo] = await watching(file);
    for (let i = 0; i < times; i++) {
      const before = (await at(bo)).t;
      const [a1, b1] = await Promise.all([back(ann, [linked, synced, asked]), back(bo, [linked, synced])]);
      check('both reload: the one with the file is asked for it within 12 s', a1['asked for the file'] < 12_000, { ann: a1, bo: b1 });
      check('the other one waits in the movie', (await night(bo)).stage === 'watching' && Boolean((await night(bo)).waitingForFile), { stage: (await night(bo)).stage });
      await ann.locator('.movie-input').setInputFiles([file]);
      const t0 = Date.now();
      const ok = await plays(ann, 30_000) && await plays(bo, 30_000);
      await logs({ ann, bo });
      const [a, b] = [await at(ann), await at(bo)];
      check('and the movie goes on for both, where it was', ok && a.t > before - 6 && a.t < before + 30 && Math.abs(a.t - b.t) < 1, { ms: Date.now() - t0, before, ann: a?.t, bo: b?.t });
      await sleep(4000);
    }
  },
};

const started = Date.now();
try {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(() => fetch(base).then((r) => r.ok)))) throw new Error('the preview server did not start');
  const file = await film();
  const results = await Promise.allSettled(Object.entries(cases).filter(([n]) => !only.length || only.includes(n)).map(([, f]) => f(file)));
  for (const r of results) if (r.status === 'rejected') check('a part ran to the end', false, r.reason?.message?.split('\n').slice(0, 3).join(' | '));
  check('no errors in the pages', !errors.length, errors.slice(0, 6));
} catch (e) {
  check('the check ran', false, String(e?.stack ?? e).slice(0, 600));
} finally {
  await Promise.all(browsers.map((b) => b.close().catch(() => undefined)));
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${failed ? `FAIL: ${failed} check(s)` : 'PASS'} in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed ? 1 : 0);
