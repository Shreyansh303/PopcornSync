// The end of the movie, a full disk, the warnings and the error screen (?ui=1) in headless Chrome, two
// people with separate profiles, with night-check's stand-in movie (src/ui/night/standin.ts). Three
// parts, each with its own Chrome and room, side by side. Run after `npm run build`; needs
// playwright-core. About a minute. SHOTS=<folder> also saves pictures of the design's states at
// 1440x900 and 1280x720. A part can be run alone: node scripts/ending-check.mjs end|disk|trouble
//
// The full disk is a real one as far as the browser goes: its storage allowance for the site is taken
// away through DevTools while the viewer's cache is writing.
import { letIn } from './let-in.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildSyntheticMkv } from '../src/test/synthMkv.ts';
import { intruders } from './subtitle-zone.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4209);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1`;
const shots = process.env.SHOTS ? path.resolve(process.env.SHOTS) : null;
const only = process.argv[2];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let server;
const browsers = [];
const errors = [];

const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
};
async function until(fn, ms = 10_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn().catch(() => false)) return true;
    if (Date.now() > end) return false;
    await sleep(100);
  }
}
const text = (page) => page.locator('body').innerText().then((s) => s.replace(/\s+/g, ' ').toLowerCase());
const says = (page, words, ms) => until(async () => (await text(page)).includes(words.toLowerCase()), ms);
const never = async (page, words) => !(await text(page)).includes(words.toLowerCase());
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const is = (page, test, ms = 30_000) => until(async () => test(await night(page)), ms);
const sync = (page) => page.evaluate(() => {
  const s = window.popcornSync?.stats();
  return s ? { pos: s.positionSec, moving: s.moving } : null;
});
const moving = (page, on = true, ms = 30_000) => until(async () => (await sync(page))?.moving === on, ms);
const stored = (page) => page.evaluate(async () => {
  const files = [];
  const walk = async (dir, at) => {
    for await (const [name, handle] of dir.entries()) {
      if (handle.kind === 'directory') await walk(handle, `${at}${name}/`);
      else files.push(at + name);
    }
  };
  await walk(await navigator.storage.getDirectory(), '');
  for (const n of (await navigator.storageBuckets?.keys()) ?? []) await walk(await (await navigator.storageBuckets.open(n)).getDirectory(), `${n}:`);
  return files;
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'ending-check-'));
const file = (name, bytes) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return p;
};
const films = {
  one: file('The.Quiet.Orchard.2019.2160p.mkv', buildSyntheticMkv(6)),
  two: file('Lantern.Harbour.2020.2160p.mkv', buildSyntheticMkv(8)),
  subs: file('The.Quiet.Orchard.2019.2160p.en.srt', '1\n00:00:00,000 --> 00:10:00,000\nWe should have left before the frost.\n'),
};

/** Stands in for what the browser can't do headless, and listens to what the page copies and connects to. */
function pageSetup(standIn) {
  const real = window.MediaSource?.isTypeSupported.bind(window.MediaSource);
  if (real) window.MediaSource.isTypeSupported = (type) => (/hvc1|hev1|mp4a/.test(type) ? true : real(type));
  if (navigator.mediaCapabilities) navigator.mediaCapabilities.decodingInfo = async () => ({ supported: true, smooth: true, powerEfficient: true });
  window.popcornStandIn = standIn;

  navigator.clipboard.writeText = async (value) => void (window.__copied = value);

  window.__addresses = new Set();
  const Real = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends Real {
    constructor(...args) {
      super(...args);
      this.addEventListener('icecandidate', (e) => e.candidate?.address && window.__addresses.add(e.candidate.address));
    }
  };

  const battery = Object.assign(new EventTarget(), { level: 0.8, charging: false });
  navigator.getBattery = async () => battery;
  window.__battery = (level, charging = false) => {
    Object.assign(battery, { level, charging });
    battery.dispatchEvent(new Event('levelchange'));
  };

  window.__locks = 0;
  Object.defineProperty(navigator, 'wakeLock', {
    value: {
      request: async () => {
        window.__locks++;
        const lock = Object.assign(new EventTarget(), {
          release: async () => {
            window.__locks--;
            lock.dispatchEvent(new Event('release'));
          },
        });
        return lock;
      },
    },
  });

  const clock = Date.now.bind(Date);
  window.__skew = 0;
  Date.now = () => clock() + window.__skew;
  Object.defineProperty(document, 'visibilityState', { get: () => (window.__hidden ? 'hidden' : 'visible') });
  Object.defineProperty(document, 'hidden', { get: () => Boolean(window.__hidden) });
  window.__hide = (hidden) => {
    window.__hidden = hidden;
    document.dispatchEvent(new Event('visibilitychange'));
  };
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

async function laptop(browser, who, standIn) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript(letIn);
  await context.addInitScript(pageSetup, { speed: 10e6, size: [3840, 1608], ...standIn });
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  return page;
}

/** Ann makes a room and chooses the movie, Bo joins and is ready, Ann starts: both watching. */
async function watching({ names = ['Ann', 'Bo'], ...standIn } = {}) {
  const browser = await chrome();
  const ann = await laptop(browser, names[0], standIn);
  const bo = await laptop(browser, names[1], standIn);
  await ann.goto(app);
  await ann.locator('[data-make]').first().click();
  await ann.locator('#setup-you').fill(names[0]);
  await ann.keyboard.press('Tab');
  await ann.keyboard.type(names[1]);
  await ann.keyboard.press('Enter');
  const link = await ann.locator('#invite-link').inputValue({ timeout: 20_000 });
  await bo.goto(link);
  await bo.locator('#invite-name').press('Enter', { timeout: 20_000 });
  await until(async () => (await night(ann))?.synced, 40_000);
  if (!(await ann.locator('.lobby').count())) await ann.goto(app);
  if (!(await is(ann, (s) => s.synced, 40_000)) || !(await is(bo, (s) => s.synced, 40_000))) throw new Error('the two never linked');
  await ann.locator('.movie-input').setInputFiles([films.one, films.subs]);
  await startMovie(ann, bo);
  return { ann, bo, link };
}

async function startMovie(ann, bo) {
  await is(bo, (s) => s.canPlay.you === true);
  await bo.evaluate(() => window.popcornNight.setReady(true));
  await is(ann, (s) => s.start.allowed);
  await ann.getByRole('button', { name: 'Start movie' }).click({ timeout: 3000 }).catch(() => ann.evaluate(() => window.popcornNight.start()));
  if (!(await moving(ann)) || !(await moving(bo))) throw new Error('the movie never played on both');
}

/** The seek bar's End key, from either laptop. */
async function toEnd(page) {
  await page.mouse.move(300, 200);
  await page.mouse.move(400, 250);
  await page.locator('[role="slider"][aria-label="Seek"]').focus();
  await page.keyboard.press('End');
}

const clean = async (page, name) => {
  await sleep(500);
  const found = await intruders(page);
  check(`nothing in the subtitle zone: ${name}`, found.length === 0, found.slice(0, 5));
};

const shot = async (page, name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  if (await page.evaluate(() => Boolean(document.fullscreenElement))) await page.evaluate(() => document.exitFullscreen());
  for (const [w, h] of [[1440, 900], [1280, 720]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((css) => { const s = new CSSStyleSheet(); s.replaceSync(css); document.adoptedStyleSheets.push(s); }, '.player__video > div { position: absolute; inset: 0; background: linear-gradient(160deg, #3b4a5a, #6b5346 55%, #1d2622) no-repeat center var(--pic-top) / 100% var(--pic-h); }');
    await sleep(600);
    await page.screenshot({ path: path.join(shots, `${name}-${w}.png`) });
  }
  await page.setViewportSize({ width: 1280, height: 720 });
};

/** On the end screen, in windows of several sizes, alone and beside the chat history: no button cut off, nothing to scroll sideways to. */
async function inReach(page, who) {
  const wrong = [];
  for (const panel of [false, true]) {
    if (panel) await page.keyboard.press('h');
    for (const [w, h] of [[1440, 900], [1280, 720], [1024, 640], [960, 600], [640, 700]]) {
      await page.setViewportSize({ width: w, height: h });
      await sleep(250);
      wrong.push(...(await page.evaluate(([at]) => {
        const screen = document.querySelector('.end-screen');
        const main = screen.querySelector('.screen__main');
        const right = screen.getBoundingClientRect().right;
        const cut = [...screen.querySelectorAll('button')].filter((b) => b.getBoundingClientRect().width && b.getBoundingClientRect().right > right + 0.5).map((b) => b.textContent);
        return [...cut, ...(main.scrollWidth > main.clientWidth + 1 ? ['scrolls sideways'] : [])].map((x) => `${at}: ${x}`);
      }, [`${w}x${h}${panel ? ' with a panel' : ''}`])));
      if (shots && w === 1024) await page.screenshot({ path: path.join(shots, `end-${who}-1024${panel ? '-panel' : ''}.png`) });
    }
  }
  await page.setViewportSize({ width: 1280, height: 720 });
  await page.keyboard.press('h');
  check(`the end screen fits every window, ${who}`, wrong.length === 0, wrong);
}

/** Copies the details from Settings, "Room and chat". */
async function settingsDetails(page) {
  await page.keyboard.press('s');
  await page.getByRole('tab', { name: 'Room and chat' }).click({ timeout: 5000 });
  await page.locator('[data-details]').click({ timeout: 5000 });
  await until(() => page.evaluate(() => Boolean(window.__copied)), 3000);
  return page.evaluate(() => window.__copied ?? '');
}

/** What must never be in the copied text. */
async function nothingPrivate(label, copied, pages, link) {
  const key = new URL(link).hash.match(/[0-9A-HJKMNP-TV-Z]{28}/i)?.[0] ?? '';
  const addresses = [];
  for (const page of pages) addresses.push(...(await page.evaluate(() => [...window.__addresses])));
  const secrets = [key, key.slice(0, 8), 'Zelda', 'Quillon', 'Orchard', 'Quiet', 'Lantern', 'the frost', 'private words', '.mkv', '.srt', os.userInfo().username, ...addresses];
  const lower = copied.toLowerCase();
  const found = secrets.filter((s) => s && lower.includes(s.toLowerCase()));
  const shaped = copied.match(/\b(?:\d{1,3}\.){3}\d{1,3}\b(?![\d.])|\b(?:[0-9a-f]{1,4}:){3,7}[0-9a-f]{1,4}\b|\w::\w|candidate:|\.local\b/gi) ?? [];
  // A browser's own version number looks like an IPv4 address.
  const ips = shaped.filter((s) => !copied.includes(`Chrome ${s}`) && !copied.includes(`Edge ${s}`));
  check(`${label}: the key, the names, the titles and every address are not in it`, copied.includes('PopcornSync details') && key.length === 28 && addresses.length > 0 && !found.length && !ips.length,
    { key: key.length, addresses: addresses.length, found, ips, start: copied.slice(0, 80) });
}

// ------------------------------------------------------------------------------------------------

async function end() {
  const names = ['Zelda', 'Quillon'];
  const { ann, bo, link } = await watching({ names, duration: 24, cache: true });
  await ann.keyboard.press('t');
  await ann.keyboard.type('private words');
  await ann.keyboard.press('Enter');
  await ann.keyboard.press('Escape');
  check('while the movie runs both keep their screen awake', await until(async () => (await ann.evaluate(() => window.__locks)) === 1 && (await bo.evaluate(() => window.__locks)) === 1, 5000));
  await sleep(14_000);
  check('the viewer is storing the movie', (await stored(bo)).length > 0);
  await toEnd(ann);
  const reached = (await says(ann, 'that’s a wrap', 15_000)) && (await says(bo, 'that’s a wrap', 5000));
  check('both reach the end screen', reached, [await night(ann), await night(bo)].map((s) => s?.stage));
  check('it says they watched it together and counts the message', await says(bo, 'you watched it together') && (await says(bo, 'sent each other 1 message', 3000)));
  check('the viewer is told what was deleted, and it is', (await says(bo, 'the parts of the movie on this laptop have been deleted', 10_000)) && (await stored(bo)).length === 0, await stored(bo));
  check('the screens are let go', await until(async () => (await ann.evaluate(() => window.__locks)) === 0 && (await bo.evaluate(() => window.__locks)) === 0, 3000));
  await shot(ann, 'F1-end-host');
  await shot(bo, 'F2-end-viewer');
  await inReach(ann, 'host');
  await inReach(bo, 'viewer');

  await bo.getByRole('button', { name: 'Stay and talk' }).click();
  await bo.keyboard.type('still here');
  await bo.keyboard.press('Enter');
  check('chat still works there', await says(ann, 'still here', 8000));
  await bo.keyboard.press('Escape');
  await bo.keyboard.press('m');
  check('M mutes there, and the button says so', await until(() => bo.getByRole('button', { name: 'Muted. Unmute (M)' }).isVisible(), 3000), (await night(bo))?.mic);
  await bo.getByRole('button', { name: 'Muted. Unmute (M)' }).click({ timeout: 2000 }).catch(() => {});
  check('and the button unmutes', await until(() => bo.getByRole('button', { name: 'Mute (M)', exact: true }).isVisible(), 3000));

  await bo.reload();
  const reloaded = Date.now();
  const back = await says(bo, 'that’s a wrap', 45_000); // over the public relays, which now and then take their time
  const after = Date.now() - reloaded;
  check('a reload on the end screen comes back to it, and it is still true', back && (await says(bo, 'have been deleted', 10_000)) && (await stored(bo)).length === 0,
    [after, await stored(bo), (await bo.locator('body').innerText()).replace(/\s+/g, ' ').slice(0, 200), JSON.stringify(await bo.evaluate(() => (window.popcornNight?.netLog?.() ?? []).slice(-8).map((e) => [Math.round(e.at), e.type]))).slice(0, 300)]);

  await ann.getByRole('button', { name: 'Watch again' }).click();
  check('“Watch again” plays on both from the beginning', (await moving(ann)) && (await moving(bo)) && (await sync(bo)).pos < 12, [await sync(ann), await sync(bo)]);
  await toEnd(ann);
  await says(ann, 'that’s a wrap', 15_000);
  await says(bo, 'that’s a wrap', 5000);
  // Both at once: the two ways off the screen. The first one there can take the other's button away.
  await Promise.all([
    ann.getByRole('button', { name: 'Pick another movie' }).click({ timeout: 4000 }).catch(() => {}),
    bo.getByRole('button', { name: 'Back to the lobby' }).click({ timeout: 4000 }).catch(() => {}),
  ]);
  check('both pressing at once lands both in the lobby', (await is(ann, (s) => s.stage === 'lobby', 8000)) && (await is(bo, (s) => s.stage === 'lobby', 8000)));
  await ann.locator('.movie-input').setInputFiles([films.two]);
  await is(bo, (s) => s.movie?.title === 'Lantern Harbour');
  await startMovie(ann, bo);
  check('the next movie plays', true);
  await nothingPrivate('copied from Settings', await settingsDetails(bo), [ann, bo], link);
}

async function disk() {
  const { ann, bo } = await watching({ cache: true });
  const cdp = await bo.context().newCDPSession(bo);
  const allow = (quotaSize) => cdp.send('Storage.overrideQuotaForOrigin', { origin: new URL(base).origin, ...(quotaSize === undefined ? {} : { quotaSize }) });
  await until(async () => (await stored(bo)).length > 3);
  await allow(100_000);
  check('a full disk pauses both', (await moving(ann, false, 15_000)) && (await moving(bo, false, 5000)), [await night(bo), await stored(bo)].map((x) => x?.full ?? x?.length));
  check('the viewer’s card has the numbers', (await says(bo, 'this laptop is full', 5000)) && /needs about 4 mb free .* there’s 0 mb/.test(await text(bo)), await night(bo));
  check('and the host is told', await says(ann, 'bo’s laptop is out of space', 5000));
  await clean(bo, 'full disk, viewer');
  await clean(ann, 'full disk, host');
  await shot(bo, 'D17-full-viewer');
  await shot(ann, 'D17-full-host');

  const before = (await stored(bo)).filter((f) => f.endsWith('probe') || f.endsWith('.crswap'));
  await ann.keyboard.press(' ');
  await ann.keyboard.press(' ');
  await bo.getByRole('button', { name: 'Try again' }).click();
  await sleep(3000);
  const writes = (await stored(bo)).length;
  await sleep(2000);
  check('“Try again” on a disk still full keeps both paused, with nothing half written and nothing more stored', (await says(bo, 'this laptop is full', 2000)) && !(await sync(ann)).moving && before.length === 0
    && (await stored(bo)).length === writes && !(await stored(bo)).some((f) => f.endsWith('probe')), await stored(bo));

  await allow(undefined);
  await bo.getByRole('button', { name: 'Try again' }).click();
  check('with room again both go on', (await moving(ann, true, 15_000)) && (await moving(bo, true, 5000)), await night(bo));
  check('and the cache is back on the disk', await until(async () => (await stored(bo)).length > writes, 5000));
  await bo.evaluate(() => window.popcornNight.backToLobby());
  check('in the lobby nothing is left stored', await until(async () => (await stored(bo)).length === 0, 8000), await stored(bo));
}

async function trouble() {
  const { ann, bo, link } = await watching({ names: ['Zelda', 'Quillon'] });
  const toast = (page) => page.locator('.evening-toast').allInnerTexts().then((all) => all.join(' ').replace(/\s+/g, ' '));

  check('the host has the one-time note at the first start', await says(ann, 'keep this tab open and your laptop awake', 5000));
  check('the viewer has none', (await bo.locator('.evening-toast').count()) === 0);
  await ann.locator('.evening-toast button').click();

  await ann.evaluate(() => window.__battery(0.15));
  await bo.evaluate(() => window.__battery(0.1));
  check('15 % battery warns the host', await says(ann, 'battery at 15%. plug in: if this laptop sleeps, the movie stops for quillon too', 5000), await toast(ann));
  check('not the viewer', await never(bo, 'battery'));
  await clean(ann, 'battery');
  await shot(ann, 'D16-battery');
  await ann.locator('.evening-toast button').click();
  await ann.evaluate(() => window.__battery(0.09));
  await sleep(500);
  check('once', (await ann.locator('.evening-toast').count()) === 0, await toast(ann));
  await ann.evaluate(() => window.__battery(0.05));
  check('and again at 5 %', await says(ann, 'battery at 5%', 3000));
  await ann.evaluate(() => window.__battery(0.05, true));
  check('plugged in, the warning goes', await until(async () => (await ann.locator('.evening-toast').count()) === 0, 3000));

  const title = await ann.title();
  await ann.evaluate(() => window.__hide(true));
  await bo.evaluate(() => window.__hide(true));
  check('the host’s hidden tab says to keep it open', await until(async () => (await ann.title()) === 'Quillon is watching. Keep this tab open', 3000), await ann.title());
  check('the viewer’s title stays', (await bo.title()) === title, await bo.title());
  await ann.evaluate(() => ((window.__skew = 61_000), window.__hide(false)));
  await bo.evaluate(() => window.__hide(false));
  check('back after a minute the host is told why', await says(ann, 'welcome back. keep this tab open while you watch: the movie plays to quillon from here', 5000), await toast(ann));
  check('and the title is as it was', (await ann.title()) === title, await ann.title());
  check('the screen is kept awake again', await until(async () => (await ann.evaluate(() => window.__locks)) === 1, 3000));
  await clean(ann, 'welcome back');
  await shot(ann, 'D16b-back');
  await ann.locator('.evening-toast button').click();

  await bo.evaluate(() => window.dispatchEvent(new Event('popcorn-break')));
  check('a draw that throws puts up the error screen', await says(bo, 'popcornsync stopped working', 8000));
  check('with what a reload brings back', await says(bo, 'back to zelda and the movie', 2000));
  await shot(bo, 'F7-crash');
  check('the other laptop is told and offered to carry on', await says(ann, 'keep watching alone', 15_000));
  await ann.getByRole('button', { name: 'Keep watching alone' }).click();
  check('and it goes on', await moving(ann, true, 15_000));
  await bo.locator('[data-details]').click();
  check('it says what was copied', await says(bo, 'details copied. they don’t include your chat or names', 3000));
  const copied = await bo.evaluate(() => window.__copied ?? '');
  check('the copied text says what broke and where', /TypeError: Cannot read properties of undefined/.test(copied) && /\bat \w+-[\w-]{8}\.js:\d+:\d+/.test(copied) && copied.includes('stage=watching'), copied.slice(0, 600));
  await nothingPrivate('copied from the error screen', copied, [ann, bo], link);
  await bo.getByRole('button', { name: 'Reload' }).click();
  check('“Reload” brings the viewer back to the movie', (await is(bo, (s) => s.stage === 'watching', 40_000)) && (await moving(bo)), await night(bo));
}

async function main() {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use; stop that server or pick another E2E_PORT`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok, 30_000))) throw new Error('vite preview did not come up');
  const all = { end, disk, trouble };
  const parts = await Promise.allSettled((only ? [all[only]] : Object.values(all)).map((f) => f()));
  for (const p of parts) if (p.status === 'rejected') check('a part ran to the end', false, p.reason?.message?.split('\n').slice(0, 4).join(' | '));
  // The one thrown on purpose is caught by the page.
  check('no page errors', errors.length === 0, errors.slice(0, 5));
}

const started = Date.now();
try {
  await main();
} catch (e) {
  check('the check ran', false, e.message);
} finally {
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${failed ? `FAIL: ${failed} check(s)` : 'PASS'} in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed ? 1 : 0);
