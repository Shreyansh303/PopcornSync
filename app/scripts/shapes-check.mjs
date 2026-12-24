// Every screen of the designed app (?ui=1) at many shapes of window, in headless Chrome: small 16:9 laptops,
// 16:10 ones, big and ultrawide screens, half a screen, and zoomed-in pages. Nothing may stick out sideways,
// no words may be cut off, no two controls may lie over each other, and in an ordinary laptop window
// the first screens and the lobby need no scrolling. Two parts side by side, each with its own Chrome. Run
// after `npm run build`; needs playwright-core. About a minute. SHOTS=<dir> saves a picture of each.
//
//   node scripts/shapes-check.mjs [alone|together]
import { letIn } from './let-in.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { generateKey } from '../src/ui/key.ts';
import { buildSyntheticMkv } from '../src/test/synthMkv.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4231);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1`;
const shots = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** The page's part of the window, in CSS pixels. fits: nothing to scroll on the screens that promise it. */
const SHAPES = [
  { w: 1536, h: 680, fits: true, what: '1080p laptop at 125%, bookmarks shown' },
  { w: 1536, h: 730, fits: true, what: '1080p laptop at 125%' },
  { w: 1366, h: 625, fits: true, what: '768p laptop' },
  { w: 1280, h: 665, fits: true, what: '1920x1200 at 150%' },
  { w: 1440, h: 780, fits: true, what: 'MacBook Air' },
  { w: 1920, h: 950, fits: true, what: '1080p at 100%' },
  { w: 2560, h: 1300, fits: true, what: '1440p' },
  { w: 3840, h: 1980, fits: true, what: '4K at 100%' },
  { w: 2560, h: 940, fits: true, what: 'ultrawide 21:9' },
  { w: 3840, h: 1000, fits: true, what: 'super ultrawide 32:9' },
  { w: 1080, h: 1700, fits: true, what: 'a screen on its side' },
  { w: 1024, h: 640, what: '4:3, small' },
  { w: 960, h: 950, what: 'half of a 1080p screen' },
  { w: 768, h: 680, what: 'half of a laptop' },
  { w: 640, h: 360, what: 'zoomed in to 200%' },
];

let failed = 0;
let server;
const browsers = [];
const errors = [];
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
};
async function until(fn, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn().catch(() => false)) return true;
    if (Date.now() > end) return false;
    await sleep(100);
  }
}
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const is = (page, test, ms) => until(async () => test(await night(page)), ms);
const button = (page, name) => page.getByRole('button', { name, exact: true });

/** What is wrong with the page as it is now. */
const look = (page) => page.evaluate(() => {
  const seen = (el) => el.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true });
  const name = (el) => `${el.tagName.toLowerCase()}.${String(el.className?.baseVal ?? el.className).split(' ')[0]} "${(el.getAttribute('aria-label') ?? el.textContent ?? '').trim().slice(0, 30)}"`;
  // A dialog or a panel over the whole window: only it can be used.
  const dialog = document.querySelector('dialog[open], [aria-modal="true"]');
  const panel = document.querySelector('.panel');
  const top = dialog ?? (panel && panel.getBoundingClientRect().width >= innerWidth - 1 ? panel : document.body);
  const all = [...top.querySelectorAll('*')].filter(seen);
  const wide = document.documentElement.scrollWidth - innerWidth;
  const main = document.querySelector('.screen__main');
  const scrolls = Math.max(document.documentElement.scrollHeight - innerHeight, main && getComputedStyle(main).overflowY === 'auto' ? main.scrollHeight - main.clientHeight : 0);
  const controls = all.filter((el) => el.matches('button, a[href], input, select, [role="slider"]') && !el.closest('.layer-chat'));
  const boxes = controls.map((el) => ({ el, r: el.getBoundingClientRect() })).filter(({ r }) => r.width > 2 && r.height > 2);
  const out = boxes.filter(({ r }) => r.left < -1 || r.right > innerWidth + 1).map(({ el }) => name(el));
  const over = [];
  for (let i = 0; i < boxes.length; i++) for (let j = i + 1; j < boxes.length; j++) {
    const [a, b] = [boxes[i], boxes[j]];
    if (a.el.contains(b.el) || b.el.contains(a.el) || a.el.closest('.panel, .lobby-chat') !== b.el.closest('.panel, .lobby-chat')) continue;
    const x = Math.min(a.r.right, b.r.right) - Math.max(a.r.left, b.r.left);
    const y = Math.min(a.r.bottom, b.r.bottom) - Math.max(a.r.top, b.r.top);
    if (x > 2 && y > 2) over.push(`${name(a.el)} / ${name(b.el)}`);
  }
  // Words wider than their box. A box that ends in "…" on purpose has the whole text as its title.
  const cut = all.filter((el) => [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) && el.clientWidth > 2 && el.scrollWidth > el.clientWidth + 1 && getComputedStyle(el).display !== 'inline' && !el.closest('[title]') && !el.matches('.sr-only, input')).map(name);
  const go = all.find((el) => el.matches('.btn--primary, .long .btn--ink'));
  const r = go?.getBoundingClientRect();
  return { wide, scrolls, out, over: over.slice(0, 4), cut: cut.slice(0, 4), go: !r || (r.top >= 0 && r.bottom <= innerHeight) };
});

/** Goes through the shapes. noScroll: this screen promises to fit where the shape says so. */
async function shapes(page, screen, { noScroll = false, before } = {}) {
  const bad = [];
  for (const { w, h, fits, what } of SHAPES) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate(() => scrollTo(0, 0));
    await before?.();
    await sleep(120);
    const f = await look(page);
    const wrong = [];
    if (f.wide > 0) wrong.push(`${f.wide} px too wide`);
    if (noScroll && fits && f.scrolls > 1) wrong.push(`${f.scrolls} px to scroll`);
    if (noScroll && fits && !f.go) wrong.push('its main button is not on screen');
    if (f.out.length) wrong.push(`outside: ${f.out.join(', ')}`);
    if (f.over.length) wrong.push(`over each other: ${f.over.join(', ')}`);
    if (f.cut.length) wrong.push(`cut off: ${f.cut.join(', ')}`);
    if (wrong.length) bad.push(`\n       ${w}x${h} (${what}): ${wrong.join('; ')}`);
    if (shots) await page.screenshot({ path: path.join(shots, `${screen.replace(/\W+/g, '-')}-${w}x${h}.png`) });
  }
  check(screen, bad.length === 0, bad.join(''));
}

async function chrome() {
  const browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: process.env.E2E_HEADLESS !== '0',
    args: ['--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  browsers.push(browser);
  return browser;
}
/** The other laptop's part of a page: it plays everything, and the player is a stand-in that keeps time. */
function pageSetup() {
  const real = window.MediaSource?.isTypeSupported.bind(window.MediaSource);
  if (real) window.MediaSource.isTypeSupported = (type) => /hvc1|hev1|mp4a/.test(type) || real(type);
  if (navigator.mediaCapabilities) navigator.mediaCapabilities.decodingInfo = async () => ({ supported: true, smooth: true, powerEfficient: true });
  window.popcornStandIn = { speed: 10e6, duration: 600, size: [3840, 1608] };
}
async function laptop(browser, who) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript(letIn);
  await context.addInitScript(pageSetup);
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  return page;
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'shapes-check-'));
const film = (name) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, buildSyntheticMkv(6));
  return p;
};

/** The screens before there is anyone else. */
async function alone() {
  const browser = await chrome();
  const ann = await laptop(browser, 'Ann');
  await ann.goto(app);
  await ann.locator('.fp-top').waitFor();
  await shapes(ann, 'the front page');
  await ann.locator('[data-make]').first().click();
  await ann.locator('#setup-you').waitFor();
  await shapes(ann, 'setup', { noScroll: true });
  await ann.locator('#setup-you').fill('Ann');
  await ann.locator('#setup-you').press('Tab');
  await ann.keyboard.type('Maximiliane');
  await ann.keyboard.press('Enter');
  await ann.locator('#invite-link').waitFor();
  await shapes(ann, 'the link', { noScroll: true });

  await ann.goto(app);
  await ann.locator('.lobby').waitFor();
  await shapes(ann, 'lobby, the other not here yet', { noScroll: true });

  const bo = await laptop(browser, 'Bo');
  await bo.goto(`${app}#k=${generateKey()}&n=Ann`);
  await bo.locator('#invite-name').waitFor();
  await shapes(bo, 'invite', { noScroll: true });
  await bo.locator('#invite-name').fill('Bo');
  await bo.keyboard.press('Enter');
  await bo.locator('.lobby').waitFor();
  await shapes(bo, 'lobby, nobody there', { noScroll: true });

  for (const count of [1, 3, 9]) {
    const cy = await laptop(browser, 'Cy');
    const names = ['Robert', 'Annie', 'Maximiliane', 'Noor', 'Jules', 'Alex', 'Bo', 'Sam', 'Christopher'];
    await cy.goto(`${base}favicon.svg`).catch(() => {});
    await cy.evaluate((rooms) => localStorage.setItem('popcornsync.rooms', JSON.stringify({ v: 1, rooms })),
      names.slice(0, count).map((them, i) => ({ v: 1, key: generateKey(), role: 'maker', me: 'Cy', them, note: '', usedAt: Date.now() - i * 90_000_000 })));
    await cy.goto(app);
    await cy.locator('.hall').waitFor({ timeout: 10_000 });
    await shapes(cy, `the doors, ${count}`, { noScroll: count < 9 });
    await cy.context().close();
  }
}

/** Two people: the lobby in its states, the panels, the movie and its end. */
async function together() {
  const browser = await chrome();
  const [ann, bo] = [await laptop(browser, 'Ann'), await laptop(browser, 'Bo')];
  await ann.goto(app);
  await ann.locator('[data-make]').first().click();
  await ann.locator('#setup-you').fill('Ann');
  await ann.keyboard.press('Tab');
  await ann.keyboard.type('Maximiliane');
  await ann.keyboard.press('Enter');
  const link = await ann.locator('#invite-link').inputValue({ timeout: 20_000 });
  await bo.goto(link);
  await bo.locator('#invite-name').press('Enter', { timeout: 20_000 });
  await is(ann, (s) => s?.synced, 40_000);
  if (!(await ann.locator('.lobby').count())) await ann.goto(app);
  if (!(await is(ann, (s) => s.synced, 40_000)) || !(await is(bo, (s) => s.synced, 40_000))) throw new Error('the two never linked');

  await Promise.all([shapes(ann, 'lobby, choosing', { noScroll: true }), shapes(bo, 'lobby, waiting for a movie', { noScroll: true })]);
  await button(ann, 'Share your screen').click();
  await shapes(ann, 'the dialog to share');
  await ann.keyboard.press('Escape');
  for (const [key, name] of [['s', 'settings'], ['h', 'chat history']]) {
    await ann.keyboard.press(key);
    await ann.locator('.panel').waitFor();
    await sleep(600); // it slides in
    await shapes(ann, name);
    await ann.keyboard.press('Escape');
  }

  await ann.locator('.movie-input').setInputFiles(film('Quite A Long Name For A Movie Recorded 2025-08-04 15-08-10.mkv'));
  await is(bo, (s) => s.movie && s.canPlay.you === true);
  await bo.evaluate(() => document.activeElement?.blur());
  await bo.keyboard.press('m');
  await Promise.all([shapes(ann, 'lobby, long title', { noScroll: true }), shapes(bo, 'lobby, long title, muted', { noScroll: true })]);
  await button(ann, 'Change').click();
  await button(bo, 'Choose something yourself').click();
  await Promise.all([shapes(ann, 'lobby, choosing again', { noScroll: true }), shapes(bo, 'lobby, the viewer choosing', { noScroll: true })]);
  await Promise.all([ann, bo].map((p) => p.keyboard.press('Escape')));
  await bo.keyboard.press('r');
  await is(ann, (s) => s.start.allowed);
  await Promise.all([shapes(ann, 'lobby, both ready', { noScroll: true }), shapes(bo, 'lobby, both ready, the viewer', { noScroll: true })]);

  await bo.evaluate(() => window.popcornNight.setReady(true));
  await is(ann, (s) => s.start.allowed);
  await ann.evaluate(() => window.popcornNight.start());
  if (!(await is(bo, (s) => s.stage === 'watching', 30_000))) throw new Error('the movie never started');
  await sleep(1500);
  const awake = async () => {
    await bo.mouse.move(200 + Math.random() * 60, 150);
    await sleep(150);
  };
  await shapes(bo, 'the movie', { before: awake });
  await bo.setViewportSize({ width: 1280, height: 720 });
  await awake();
  await bo.locator('[role="slider"][aria-label="Seek"]').focus();
  await bo.keyboard.press('End');
  if (!(await until(() => bo.locator('.wrap-board').isVisible(), 30_000))) throw new Error('the movie never ended');
  await shapes(bo, 'the end', { noScroll: true });
}

const parts = { alone, together };
const only = process.argv[2];
const startedAt = Date.now();
try {
  if (shots) fs.mkdirSync(shots, { recursive: true });
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok))) throw new Error('the preview server did not start');
  for (const r of await Promise.allSettled((only ? [parts[only]] : Object.values(parts)).map((part) => part()))) if (r.status === 'rejected') check('a part ran to the end', false, r.reason.message.replace(/\s+/g, ' ').slice(0, 400));
  check('no page errors', errors.length === 0, errors.slice(0, 5));
} catch (e) {
  check('the check itself ran', false, e.message);
} finally {
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`${failed ? `FAIL: ${failed} check(s)` : 'PASS'} in ${Math.round((Date.now() - startedAt) / 1000)} s`);
process.exit(failed ? 1 : 0);
