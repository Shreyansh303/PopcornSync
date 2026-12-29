// The watching screen (?ui=1) in headless Chrome, two people with separate profiles, with night-check's
// stand-in movie (src/ui/night/standin.ts: a box that keeps time, no video to decode): keyboard only on
// both sides, the notes, the chat lane, the timing bar, mute, full screen, what may enter the bottom 20%
// of the picture, a reload, a player that fails, a laptop that dies and comes back. Three parts, each
// with its own Chrome and room, side by side. Run after `npm run build`; needs playwright-core. About a
// minute and a half (one part waits out the 60 s a silent drop takes). SHOTS=<folder> also saves
// pictures of the design's states at 1440x900 and 1280x720.
import { letIn } from './let-in.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildSyntheticMkv } from '../src/test/synthMkv.ts';
import { chatPlace, intruders, onSubtitles } from './subtitle-zone.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4205);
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
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const is = (page, test, ms = 30_000) => until(async () => test(await night(page)), ms);
const sync = (page) => page.evaluate(() => {
  const h = window.popcornSync;
  if (!h) return null;
  const s = h.stats();
  return { pos: s.positionSec, moving: s.moving, phase: s.phase, playing: h.state().playing, ver: h.state().ver };
});
const plays = (page, on, ms) => until(async () => (await sync(page))?.playing === on, ms);
const moving = (page, on = true, ms = 30_000) => until(async () => (await sync(page))?.moving === on, ms);
const note = (page, words, ms = 4000) => until(async () => (await page.locator('.note').innerText({ timeout: 200 })).replace(/\s+/g, ' ').toLowerCase().includes(words.toLowerCase()), ms);
const card = (page) => page.locator('.state-card').innerText({ timeout: 200 }).then((s) => s.replace(/\s+/g, ' ').toLowerCase(), () => '');
const cardSays = (page, words, ms) => until(async () => (await card(page)).includes(words.toLowerCase()), ms);
const full = (page) => page.evaluate(() => Boolean(document.fullscreenElement));
/** Full screen, with the picture's container over all of it. */
const fullMovie = (page) => page.evaluate(() => {
  const r = document.querySelector('.player')?.getBoundingClientRect();
  return Boolean(document.fullscreenElement && r && r.width === innerWidth && r.height === innerHeight && r.top === 0);
});
const focus = (page) => page.evaluate(() => {
  const el = document.activeElement;
  return !el || el === document.body ? 'nowhere' : el.classList.contains('player') ? 'player' : (el.getAttribute('aria-label') || el.textContent || el.tagName).trim().slice(0, 40);
});
const focusIs = async (page, want, ms = 3000) => (await until(async () => (await focus(page)) === want, ms)) || (await focus(page));
const controlsShown = (page) => page.evaluate(() => {
  const c = document.querySelector('.controls');
  return Boolean(c) && !c.closest('.is-hidden');
});

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'player-check-'));
const file = (name, bytes) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return p;
};
const long = 'We should have left before the frost came down over the whole orchard,';
const films = {
  one: file('The.Quiet.Orchard.2019.2160p.mkv', buildSyntheticMkv(6)),
  subs: file('The.Quiet.Orchard.2019.2160p.en.srt', `1\n00:00:00,000 --> 00:10:00,000\n${long}\nand I kept the lantern lit for you, just in case you came back.\n`),
};

function videoSupport() {
  const real = window.MediaSource?.isTypeSupported.bind(window.MediaSource);
  if (real) window.MediaSource.isTypeSupported = (type) => (/hvc1|hev1|mp4a/.test(type) ? true : real(type));
  if (navigator.mediaCapabilities) navigator.mediaCapabilities.decodingInfo = async () => ({ supported: true, smooth: true, powerEfficient: true });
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

async function laptop(browser, who, { size = [3840, 1608], viewport = { width: 1280, height: 720 } } = {}) {
  const context = await browser.newContext({ viewport });
  await context.addInitScript(letIn);
  await context.addInitScript(videoSupport);
  await context.addInitScript((s) => (window.popcornStandIn = { speed: 10e6, size: s }), size);
  const page = await context.newPage();
  watchErrors(page, who);
  return page;
}
const watchErrors = (page, who) => {
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  // From the start: asked for only at the press, a slow machine opens the window before anyone listens.
  page.on('filechooser', () => {});
};

/** Ann makes a room and chooses the movie, Bo joins and is ready, Ann starts: both watching. */
async function watching({ names = ['Ann', 'Bo'], boInit, bare = false, ...options } = {}) {
  const browser = await chrome();
  const ann = await laptop(browser, 'Ann', options);
  const bo = await laptop(browser, 'Bo', options);
  if (boInit) await bo.addInitScript(boInit);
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
  await ann.locator('.movie-input').setInputFiles(bare ? [films.one] : [films.one, films.subs]);
  await is(bo, (s) => s.canPlay.you === true && (bare || s.subs.file?.ready));
  await bo.keyboard.press('r');
  await is(ann, (s) => s.start.allowed);
  await ann.evaluate(() => document.activeElement?.blur());
  await ann.keyboard.press('Enter');
  if (!(await moving(ann)) || !(await moving(bo))) throw new Error('the movie never played on both');
  return { browser, ann, bo, link };
}

/** Animations (a slide or a fade in) are over before anything is measured. */
const clean = async (page, name) => {
  await sleep(500);
  const found = await intruders(page);
  check(`nothing in the subtitle zone: ${name}`, found.length === 0, found.slice(0, 5));
  const on = await onSubtitles(page);
  check(`nothing on the subtitles’ letters: ${name}`, on.length === 0, on.slice(0, 5));
};

const shot = async (page, name) => {
  if (!shots) return;
  fs.mkdirSync(shots, { recursive: true });
  const was = page.viewportSize();
  const wasFull = await full(page);
  if (wasFull) await page.evaluate(() => document.exitFullscreen());
  for (const [w, h] of [[1440, 900], [1280, 720]]) {
    await page.setViewportSize({ width: w, height: h });
    await page.evaluate((css) => { const s = new CSSStyleSheet(); s.replaceSync(css); document.adoptedStyleSheets.push(s); }, '.player__video > div { position: absolute; inset: 0; background: linear-gradient(160deg, #3b4a5a, #6b5346 55%, #1d2622) no-repeat center var(--pic-top) / 100% var(--pic-h); }');
    await sleep(600);
    await page.screenshot({ path: path.join(shots, `${name}-${w}.png`) });
  }
  await page.setViewportSize(was);
};

// ------------------------------------------------------------------------------------------------

async function keyboard() {
  const { ann, bo } = await watching();
  check('both are full screen: who pressed Start, and who only said ready', (await fullMovie(ann)) && (await fullMovie(bo)), [await fullMovie(ann), await fullMovie(bo)]);
  check('and nobody is asked for a press', !(await text(bo)).includes('to go full screen') && !(await text(ann)).includes('to go full screen'));
  await ann.evaluate(() => document.exitFullscreen().catch(() => {}));
  // Chrome may let the page go full screen by itself after a reload, or not: here it does not.
  await bo.addInitScript(() => {
    const real = Element.prototype.requestFullscreen;
    let pressed = false;
    for (const type of ['keydown', 'pointerdown']) window.addEventListener(type, () => (pressed = true), true);
    Element.prototype.requestFullscreen = function (...a) {
      return pressed ? real.apply(this, a) : Promise.reject(new TypeError('no press'));
    };
  });
  await bo.reload();
  check('after a reload it plays on, and asks for a press if Chrome wants one', (await moving(bo)) && (await says(bo, 'press any key or click to go full screen')), [await sync(bo), await full(bo)]);
  await bo.keyboard.press(' ');
  check('that press goes full screen', await until(() => full(bo), 3000));
  await sleep(500);
  check('and does not pause the movie for both', (await sync(ann)).playing && (await sync(bo)).playing);
  check('the focus is in the player', (await focus(bo)) === 'player', await focus(bo));

  await sleep(1200); // or it is "just after" the movie starting
  await bo.keyboard.press(' ');
  check('Space pauses both', (await plays(ann, false)) && (await plays(bo, false)));
  check('both say who', (await note(ann, 'Bo paused at 0:00')) && (await note(bo, 'You paused at 0:00')), [await ann.locator('.layer-notes').innerHTML(), await bo.locator('.layer-notes').innerHTML()]);
  check('the controls show while paused', (await controlsShown(ann)) && (await controlsShown(bo)));
  await shot(ann, 'D5-who-paused');
  await ann.keyboard.press('k');
  check('K plays both again', (await moving(ann)) && (await moving(bo)));
  await bo.mouse.move(600, 300);
  await bo.keyboard.press('Shift');
  await sleep(3600);
  check('the controls hide 3 s after the last move or key, with the pointer', !(await controlsShown(bo)) && (await bo.locator('.player.is-idle').count()) === 1);
  await shot(ann, 'D2-hidden');
  await bo.mouse.move(640, 320);
  check('a move brings them back', await until(() => controlsShown(bo), 2000));
  await shot(bo, 'D1-controls');
  await bo.evaluate(() => document.querySelector('.player').requestFullscreen().catch(() => {}));

  // Held arrows: one action for both, when let go.
  await ann.keyboard.press(' ');
  await plays(bo, false);
  await sleep(700);
  const before = await sync(ann);
  await ann.keyboard.down('ArrowRight');
  await sleep(1150);
  check('while held nothing is sent', (await sync(bo)).ver === (await sync(ann)).ver && (await sync(ann)).ver === before.ver, [before.ver, (await sync(ann)).ver]);
  await ann.keyboard.up('ArrowRight');
  check('let go, both jump', await until(async () => (await sync(bo)).pos > before.pos + 25 && (await sync(ann)).pos > before.pos + 25, 4000), [before.pos, (await sync(bo))?.pos]);
  const after = await sync(ann);
  check('once', after.ver === before.ver + 1, [before.ver, after.ver]);
  const jumped = after.pos - before.pos;
  check('by 10 s a step: at once, after 500 ms, then every 250 ms', jumped >= 39 && jumped <= 51, jumped);
  check('the other is told where from', (await note(bo, 'Ann jumped ahead to 0:00:')) && (await note(bo, 'from 0:00:')), await text(bo));
  await shot(bo, 'D7-jumped');

  // Held, and let go over the panel: that ends it too.
  await ann.keyboard.press('h');
  await ann.evaluate(() => document.querySelector('.player').focus());
  const start = await sync(ann);
  const pressed = Date.now();
  await ann.keyboard.down('ArrowRight');
  await sleep(100);
  await ann.locator('[data-history-input]').click();
  await ann.keyboard.up('ArrowRight');
  const most = 10 * (1 + Math.max(0, Math.ceil((Date.now() - pressed - 500) / 250) + 1)) + 6;
  check('an arrow let go inside the panel ends the hold', await until(async () => (await sync(bo)).ver === start.ver + 1, 2500), [start, await sync(bo)]);
  // 10 s, or more if the click took over half a second, as on a slow runner; and then no more.
  const gone = (await sync(ann)).pos - start.pos;
  await sleep(1500);
  const later = await sync(ann);
  check('no running away', gone > 9 && gone < most && later.ver === start.ver + 1 && later.pos - start.pos < gone + 3, [gone, most, later]);
  await ann.keyboard.press('Escape');
  await ann.keyboard.press('Escape');
  await ann.evaluate(() => document.querySelector('.player').focus());

  // Just after each other.
  await sleep(1800);
  await ann.keyboard.press(' ');
  await plays(bo, true);
  await sleep(250);
  await bo.keyboard.press(' ');
  check('"just after" when the two act within a second', (await note(ann, 'Bo paused, just after you pressed play')) && (await note(bo, 'You paused, just after Ann pressed play')), [await text(ann), await text(bo)]);
  await shot(ann, 'D6-just-after');

  // The seek bar is a slider.
  await ann.locator('.seek').focus();
  await ann.keyboard.press('Home');
  check('Home on the seek bar jumps to the start', await until(async () => (await sync(bo)).pos < 1, 4000), (await sync(bo))?.pos);
  await ann.keyboard.press('PageUp');
  check('PageUp a minute on', await until(async () => Math.abs((await sync(bo)).pos - 60) < 1, 4000), (await sync(bo))?.pos);
  await ann.keyboard.press('PageDown');
  check('PageDown a minute back', await until(async () => (await sync(bo)).pos < 1, 4000), (await sync(bo))?.pos);
  await ann.keyboard.press('PageUp');
  await plays(bo, false);
  await until(async () => (await sync(ann)).pos > 59, 4000);
  const spoken = await ann.locator('.seek').getAttribute('aria-valuetext');
  check('and says where it is', spoken === '0:01:00 of 0:10:00', spoken);
  const held = await bo.locator('.seek__buffered').count();
  check('what the viewer holds is drawn, the host holds it all', held >= 1 && (await ann.locator('.seek__buffered').evaluate((e) => e.style.width)) === '100%', held);

  // Volumes.
  await ann.evaluate(() => document.querySelector('.player').focus());
  const voiceBefore = await ann.evaluate(() => window.popcornVoice.stats().volumes);
  await ann.keyboard.press('ArrowDown');
  await ann.keyboard.press('ArrowDown');
  const volumes = await ann.evaluate(() => window.popcornVoice.stats().volumes);
  check('down turns the movie down, by tenths, and leaves the voice', Math.abs(volumes.movie - (voiceBefore.movie - 0.2)) < 0.001 && volumes.voice === voiceBefore.voice, [voiceBefore, volumes]);
  check('on the movie itself', await ann.evaluate((v) => Math.abs(document.querySelector('.player__video > *').volume - v) < 0.001, volumes.movie));
  check('and not on the other laptop', (await bo.evaluate(() => window.popcornVoice.stats().volumes.movie)) === 1);

  // Voice.
  await ann.keyboard.press('m');
  if (!(await until(() => ann.evaluate(() => window.popcornVoice.stats().mic === 'on'), 5000))) check('M turns the microphone on', false);
  if (!(await ann.evaluate(() => window.popcornVoice.stats().muted))) await ann.keyboard.press('m');
  check('M mutes', await until(() => ann.evaluate(() => window.popcornVoice.stats().muted), 3000));
  check('with a note here', await note(ann, 'muted. Press M to talk.'), await text(ann));
  check('and the chip says so on the other laptop', await until(async () => (await bo.locator('.presence').innerText()).toLowerCase().includes('ann') && (await bo.locator('.presence__chip--a .sr-only').innerText({ timeout: 200 })) === 'Ann is muted', 5000));
  await shot(ann, 'D11-muted');
  await ann.keyboard.press('m');
  check('M again unmutes', await note(ann, 'talking again'));

  // Deafen: Ann's side only, and never the movie.
  const sound = (page) => page.evaluate(() => {
    const v = document.querySelector('.player__video > *');
    const { muted, deaf, peer } = window.popcornVoice.stats();
    return { muted, deaf, peer, movie: [v.muted, v.volume] };
  });
  const loud = await sound(ann);
  await ann.keyboard.press('d');
  check('D deafens: muted, and a note', (await until(async () => ((x) => x.deaf && x.muted)(await sound(ann)), 3000)) && (await note(ann, 'Voices are off')), await text(ann));
  const deaf = await sound(ann);
  check('the movie sounds as before', JSON.stringify(deaf.movie) === JSON.stringify(loud.movie), [loud, deaf]);
  check('the other laptop sees it, and is not deafened itself', await until(async () => ((x) => x.peer.deaf && !x.deaf)(await sound(bo)) && (await bo.locator('.presence__chip--a .sr-only').innerText({ timeout: 200 })) === 'Ann is deafened', 5000), await sound(bo));
  await ann.mouse.move(300, 300);
  await ann.mouse.move(340, 320);
  await shot(ann, 'D11-deafened');
  await shot(bo, 'D11-deafened-other');
  await ann.getByRole('button', { name: /^Undeafen/ }).click({ timeout: 3000 }).catch(() => {});
  check('the button brings both voices back', (await until(async () => ((x) => !x.deaf && !x.muted)(await sound(ann)), 3000)) && (await note(ann, 'again, and')), await text(ann));
  await ann.evaluate(() => document.querySelector('.player').focus());

  // Subtitles.
  check('the subtitles are on the picture', (await bo.locator('.subtitle').count()) === 1);
  await bo.keyboard.press('c');
  check('C hides them here only', (await until(async () => (await bo.locator('.subtitle').count()) === 0, 2000)) && (await ann.locator('.subtitle').count()) === 1);
  await bo.keyboard.press('c');
  await ann.keyboard.press(']');
  await ann.keyboard.press(']');
  check('] moves them later for both', await is(bo, (s) => s.subs.offsetMs === 200, 4000), (await night(bo)).subs);
  check('with a note', await note(bo, 'Ann moved subtitles 0.2 s later'), await text(bo));
  await ann.locator('[data-timing="open"]').focus();
  await ann.keyboard.press('Enter');
  check('the control bar becomes the timing bar, the focus in it', (await focusIs(ann, 'Back to the controls')) === true && (await ann.locator('.timing-row').count()) === 1, await focus(ann));
  await ann.getByRole('button', { name: 'Show subtitles earlier, [' }).click();
  check('its buttons move them too', await is(bo, (s) => s.subs.offsetMs === 100, 4000));
  await sleep(3600);
  check('and it stays while open', await controlsShown(ann));
  check('with what the other sees', await says(ann, 'Showing 0.1 s later'));
  await shot(ann, 'D10-timing');
  const shows = ann.getByRole('switch', { name: 'Show subtitles on this laptop (C)' });
  check('it has the switch for the subtitles', (await shows.getAttribute('aria-checked')) === 'true');
  await shows.click();
  check('which hides them here only', (await until(async () => (await ann.locator('.subtitle').count()) === 0, 2000)) && (await bo.locator('.subtitle').count()) === 1);
  await shows.click();
  check('and shows them again', await until(async () => (await ann.locator('.subtitle').count()) === 1, 2000));
  await ann.getByRole('button', { name: 'Reset', exact: true }).click();
  check('Reset', await is(bo, (s) => s.subs.offsetMs === 0, 4000));
  const letters = (p) => p.locator('.subtitle').evaluate((el) => parseFloat(getComputedStyle(el).fontSize) / document.querySelector('.player__stage').clientWidth);
  const [mine, theirs] = [await letters(ann), await letters(bo)];
  const grown = (by) => until(async () => Math.abs((await letters(ann)) / mine - by) < 0.01, 2000);
  await ann.getByRole('button', { name: 'Bigger subtitles, just for you' }).focus();
  for (let i = 0; i < 3; i++) await ann.keyboard.press('Enter');
  check('bigger subtitles, three steps', (await grown(1.5)) && (await ann.locator('.size-steps__value').innerText()) === '150%', await letters(ann));
  for (let i = 0; i < 4; i++) await ann.keyboard.press('Enter');
  check('twice as big at most, the focus still on the button', (await grown(2)) && (await focusIs(ann, 'Bigger subtitles, just for you')) === true, await focus(ann));
  await shot(ann, 'D10-size-200');
  const smaller = ann.getByRole('button', { name: 'Smaller subtitles, just for you' });
  for (let i = 0; i < 10; i++) await smaller.click();
  check('and no smaller', (await smaller.getAttribute('aria-disabled')) === 'true');
  check('half as big at least', await grown(0.5), await letters(ann));
  await shot(ann, 'D10-size-50');
  check('the other laptop keeps its own size', (await letters(bo)) === theirs);
  for (let i = 0; i < 5; i++) await ann.getByRole('button', { name: 'Bigger subtitles, just for you' }).click();
  check('and back to 100%', await grown(1));
  await ann.locator('[data-timing="back"]').focus();
  await ann.keyboard.press('Escape');
  check('Esc closes it, the focus back on its button', (await ann.locator('.timing-row').count()) === 0 && (await focusIs(ann, 'Subtitles and their timing')) === true, await focus(ann));

  // The connection.
  for (const [p, ahead] of [[bo, 'Loaded ahead'], [ann, 'Loaded ahead on Bo’s laptop']]) {
    await p.mouse.move(500, 300);
    await p.getByRole('button', { name: 'Connection', exact: true }).hover();
    const rows = await until(async () => /^(\d+ (min|s)|Up to the end)/.test(await p.locator('.conn__row b').first().innerText({ timeout: 500 })), 4000);
    const said = await p.locator('.conn__card').innerText({ timeout: 500 }).catch(() => '');
    check(`the globe says how much is loaded and how fast (${p === bo ? 'without' : 'with'} the file)`, rows && said.includes(ahead) && /Speed now\s+[\d.]+ Mbps/.test(said) && /The movie needs\s+[\d.]+ Mbps/.test(said), said);
    const inside = await p.locator('.conn__card').evaluate((c) => { const r = c.getBoundingClientRect(); return r.left >= 0 && r.right <= innerWidth && r.top >= 0; });
    check('its card is inside the window', inside);
    await sleep(300);
    if (shots) await p.screenshot({ path: path.join(shots, `connection-${p === bo ? 'viewer' : 'host'}.png`) });
    await p.mouse.move(500, 300);
    check('and goes with the pointer', await until(async () => (await p.locator('.conn__card').count()) === 0, 1000));
  }

  // Chat.
  await ann.evaluate(() => document.querySelector('.player').focus());
  await bo.evaluate(() => (window.hiddenFake = true) && Object.defineProperty(document, 'hidden', { get: () => window.hiddenFake, configurable: true }));
  await ann.keyboard.press('t');
  check('T opens the chat box', (await focusIs(ann, 'Message to Bo')) === true, await focus(ann));
  const was = await sync(ann);
  const held2 = await ann.evaluate(() => window.popcornVoice.stats().muted);
  await ann.keyboard.type('km c [] f? s h ');
  await ann.keyboard.press('ArrowLeft');
  await ann.keyboard.press('ArrowUp');
  await sleep(1300);
  check('in the box, keys type', (await ann.locator('.layer-chat input').inputValue()) === 'km c [] f? s h ' && (await sync(ann)).ver === was.ver
    && (await ann.evaluate(() => window.popcornVoice.stats().muted)) === held2 && (await ann.locator('.panel, .help').count()) === 0 && (await night(ann)).subs.offsetMs === 0);
  check('the other sees the typing', await says(bo, 'Ann is typing', 3000));
  await ann.keyboard.press('Escape');
  check('Esc closes it', (await ann.locator('.layer-chat form').count()) === 0 && (await focusIs(ann, 'player')) === true, await focus(ann));
  await ann.keyboard.press('Enter');
  check('Enter opens it again, the draft kept', (await ann.locator('.layer-chat input').inputValue({ timeout: 2000 })) === 'km c [] f? s h ');
  await ann.keyboard.press('ControlOrMeta+a');
  await ann.keyboard.type('the lanterns!!');
  await ann.keyboard.press('Enter');
  check('Enter sends, and it pops up on both', (await says(bo, 'the lanterns!!')) && (await says(ann, 'the lanterns!!')));
  check('unread in the tab title while hidden', await until(async () => (await bo.title()) === '(1) The Quiet Orchard with Ann', 3000), await bo.title());
  await bo.evaluate(() => {
    window.hiddenFake = false;
    document.dispatchEvent(new Event('visibilitychange'));
  });
  check('cleared when seen', (await bo.title()) !== '(1) The Quiet Orchard with Ann', await bo.title());
  check('the movie kept playing or paused as it was', (await sync(ann)).playing === was.playing);
  await shot(ann, 'D4-writing');
  await ann.keyboard.press('Escape');
  await shot(bo, 'D3-chat');

  // Panels, the list, full screen, Esc order.
  await bo.keyboard.press('h');
  check('H opens the chat history beside the picture', (await bo.locator('.panel').count()) === 1 && (await bo.evaluate(() => document.querySelector('.player__stage').clientWidth < window.innerWidth)));
  await bo.keyboard.press('t');
  await bo.keyboard.press('Escape');
  check('Esc closes the chat box first', (await bo.locator('.layer-chat form').count()) === 0 && (await bo.locator('.panel').count()) === 1);
  await bo.keyboard.press('Escape');
  check('then the panel', (await bo.locator('.panel').count()) === 0);
  await bo.keyboard.press('s');
  check('S opens the settings', (await bo.locator('.panel').count()) === 1);
  await bo.keyboard.press('s');
  check('and closes them, the focus not nowhere', (await bo.locator('.panel').count()) === 0 && (await focus(bo)) !== 'nowhere');
  await bo.evaluate(() => document.querySelector('.player').focus());
  const paused = await sync(bo);
  await bo.keyboard.press('?');
  check('? shows the shortcuts, the focus on Close', (await bo.locator('.help').count()) === 1 && (await focusIs(bo, 'Close (Esc)')) === true, await focus(bo));
  await bo.keyboard.press('Tab');
  await bo.keyboard.press('k');
  await bo.keyboard.press('h');
  await sleep(500);
  check('the list is modal', (await focus(bo)) === 'Close (Esc)' && (await sync(bo)).ver === paused.ver && (await bo.locator('.panel').count()) === 0);
  await shot(bo, 'D19-shortcuts');
  await bo.keyboard.press('Escape');
  check('Esc closes it, the focus back', (await bo.locator('.help').count()) === 0 && (await focus(bo)) === 'player', await focus(bo));
  await bo.evaluate(() => document.querySelector('.player').requestFullscreen().catch(() => {}));
  await until(() => full(bo), 2000);
  await bo.keyboard.press('f');
  check('F leaves full screen', await until(async () => !(await full(bo)), 3000));
  await bo.keyboard.press('f');
  check('and F goes back', await until(() => full(bo), 3000));
  // A mouse click on a control gives the keys back to the movie.
  await bo.mouse.move(100, 100);
  await bo.getByRole('button', { name: 'Subtitles and their timing' }).click();
  await bo.getByRole('button', { name: 'Done', exact: true }).click();
  const v = (await sync(bo)).playing;
  await bo.keyboard.press(' ');
  check('after a click on a button, Space is still play and pause', await plays(ann, !v), [v, (await sync(ann)).playing]);
  // With the keyboard on a button, Space presses that button.
  await bo.getByRole('button', { name: 'Mute your voice (M)' }).focus();
  const state = (await sync(bo)).playing;
  await bo.keyboard.press(' ');
  await sleep(500);
  check('on a focused button Space presses it', (await bo.evaluate(() => window.popcornVoice.stats().muted)) && (await sync(bo)).playing === state);
  await bo.keyboard.press('m');
  // Both press at the same moment.
  await bo.evaluate(() => document.querySelector('.player').focus());
  await Promise.all([ann.keyboard.press('k'), bo.keyboard.press('k')]);
  await sleep(1500);
  const both = [await sync(ann), await sync(bo)];
  check('both pressing at once ends the same on both', both[0].playing === both[1].playing && both[0].ver === both[1].ver, both);

  // The mouse on the seek bar: a drag is one jump, where it is let go.
  await ann.mouse.move(400, 300);
  const bar = await ann.locator('.seek').boundingBox();
  await ann.mouse.move(bar.x + bar.width * 0.2, bar.y + bar.height / 2);
  const ver = (await sync(ann)).ver;
  await ann.mouse.down();
  await ann.mouse.move(bar.x + bar.width * 0.5, bar.y + bar.height / 2, { steps: 5 });
  check('nothing sent while dragging', (await sync(ann)).ver === ver);
  await ann.mouse.up();
  check('let go, both are there', await until(async () => Math.abs((await sync(bo)).pos - 300) < 8, 5000), (await sync(bo))?.pos);
  check('and the keys are the movie’s again', (await focus(ann)) === 'player', await focus(ann));

  // End ends the movie for both: the end screen (ending-check.mjs covers it), the focus on its way out.
  await ann.locator('.seek').focus();
  await ann.keyboard.press('End');
  check('End ends it, on the end screen for both', (await says(ann, 'Pick another movie', 6000)) && (await says(bo, 'Stay and talk', 6000)), await text(ann));
  check('the focus on the way on', (await focusIs(ann, 'Pick another movie')) === true, await focus(ann));
}

async function zones() {
  const names = ['Bartholomew-Maximilian Feather', 'Wilhelmina-Alexandra Longname'];
  // Bo's Chrome says no to the microphone.
  const noMic = () => {
    if (navigator.mediaDevices) navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('Permission denied', 'NotAllowedError'));
  };
  const { ann, bo } = await watching({ names, size: [3840, 1608], boInit: noMic });
  const says500 = (n) => `${n} ${'we really should have left before the frost came down over the orchard '.repeat(8)}`.slice(0, 490);
  const shape = (page, size) => page.evaluate((s) => {
    window.popcornStandIn.size = s;
    document.querySelector('.player__video > *').dispatchEvent(new Event('resize'));
  }, size);
  for (let i = 1; i <= 3; i++) {
    await ann.keyboard.press('t');
    await ann.locator('.layer-chat input').fill(says500(i));
    await ann.keyboard.press('Enter');
  }
  /** The box is open with a draft (it closes by itself after a while), and the messages show with it. */
  const writing = async (words = 'and typing a fourth one') => {
    if (!(await ann.locator('.layer-chat form').count())) await ann.keyboard.press('t');
    await ann.locator('.layer-chat input').fill(words);
  };
  await writing();
  await bo.keyboard.press('t');
  await bo.keyboard.type('me too');
  await says(ann, 'is typing', 4000);
  for (const [name, size] of [['2.39:1', [3840, 1608]], ['1.85:1', [3840, 2076]], ['16:9', [3840, 2160]]]) {
    await shape(ann, size);
    for (const [w, h] of [[1280, 720], [1440, 900]]) {
      await ann.evaluate(() => document.exitFullscreen().catch(() => {}));
      await ann.setViewportSize({ width: w, height: h });
      await ann.mouse.move(300 + (w % 7), 200);
      await writing(`and typing ${name} ${w}`);
      check('the two subtitle lines are there', (await ann.locator('.subtitle').innerText({ timeout: 2000 })).includes('lantern'));
      await clean(ann, `${name} in a ${w}x${h} window, three long messages and the box`);
      await ann.evaluate(() => document.querySelector('.player').requestFullscreen().catch(() => {}));
      await until(() => full(ann), 2000);
      await clean(ann, `${name} full screen at ${w}x${h}`);
    }
    // Paused by the other: the note with its long name, the controls, the box.
    await bo.evaluate(() => document.querySelector('.player').focus());
    await bo.keyboard.press(' ');
    await note(ann, 'paused');
    await clean(ann, `${name} with a long note`);
    await bo.keyboard.press(' ');
    await plays(ann, true);
  }
  await ann.evaluate(() => document.exitFullscreen().catch(() => {}));

  // A wide movie: the chat stays in the black bar, off the picture, whatever happens.
  await shape(ann, [3840, 1608]);
  await ann.keyboard.press('Escape');
  const place = async (name, lines) => {
    const p = { ...(await chatPlace(ann)), onSubtitles: await onSubtitles(ann) };
    check(`chat: ${name}`, p.lines >= lines && !p.onPicture.length && !p.cut.length && !p.offScreen.length && !p.onSubtitles.length, p);
  };
  const say = async (page, words) => {
    await page.keyboard.press('t');
    await page.locator('.layer-chat input').fill(words);
    await page.keyboard.press('Enter');
    await page.keyboard.press('Escape');
  };
  const controlsShow = (on) => until(async () => (await ann.locator('.player.has-controls').count()) === (on ? 1 : 0), 5000);
  const movie = () => ann.evaluate(() => JSON.stringify(document.querySelector('.player__video').getBoundingClientRect()));
  for (const [w, h] of [[1440, 900], [1536, 864], [1280, 720]]) {
    await ann.setViewportSize({ width: w, height: h });
    const before = await movie();
    await say(ann, 'was that the same house');
    await say(bo, 'no that one had the blue door');
    await says(ann, 'the blue door');
    await controlsShow(false);
    await place(`${w}x${h}, two short ones`, 2);
    // As in VLC: letters 1/16 of the height H of a 16:9 picture this wide, the last line H/10 above the
    // bottom; or just above the chat, when that is taller (the names are very long here).
    const sub = await ann.evaluate(() => {
      const el = document.querySelector('.subtitle');
      return { size: parseFloat(getComputedStyle(el).fontSize), under: innerHeight - el.getBoundingClientRect().bottom, font: getComputedStyle(el).fontFamily };
    });
    const H = (w * 9) / 16;
    const chat = h - Math.min(...(await chatPlace(ann)).tops);
    check(`the subtitles at ${w}x${h} are as VLC has them, the chat under them`, Math.abs(sub.size - H / 16) < 0.5 && Math.abs(sub.under - Math.max(H / 10, chat + 6)) < 1.5 && sub.font.startsWith('Arial'), { ...sub, H, chat });
    if (w === 1440) await shot(ann, 'D3-chat-bar');
    await ann.mouse.move(300 + Math.random() * 50, 200);
    await controlsShow(true);
    await place(`${w}x${h}, the newest beside the buttons while the controls show`, 1);
    if (w === 1440) await shot(ann, 'D3-chat-controls');
    await say(ann, says500(9));
    await controlsShow(false);
    await place(`${w}x${h}, a very long one`, 1);
    await ann.keyboard.press('t');
    await ann.keyboard.type('writing');
    await sleep(300);
    await place(`${w}x${h}, writing`, 1);
    if (w === 1440) await shot(ann, 'D4-chat-writing');
    await bo.evaluate(() => document.querySelector('.player').focus());
    await bo.keyboard.press(' ');
    await plays(ann, false);
    check('chat: paused, the controls stand beside the one writing', (await controlsShow(true)) && (await ann.locator('.player.chat-beside').count()) === 1);
    await place(`${w}x${h}, writing while paused`, 1);
    check('chat: the picture never moved', (await movie()) === before);
    await bo.keyboard.press(' ');
    await plays(ann, true);
    await ann.keyboard.press('ControlOrMeta+a');
    await ann.keyboard.press('Delete');
    await ann.keyboard.press('Escape');
  }
  await ann.setViewportSize({ width: 1280, height: 720 });

  // A 16:9 file with the black bars in the video: found by looking, and the chat stands in them.
  await shape(ann, [3840, 2160]);
  const paint = (from, to) => ann.evaluate(([a, b]) => {
    const c = (window.popcornStandIn.frame ??= Object.assign(document.createElement('canvas'), { width: 1920, height: 1080 }));
    const g = c.getContext('2d');
    g.fillStyle = '#000';
    g.fillRect(0, 0, 1920, 1080);
    g.fillStyle = '#5a4a3c';
    g.fillRect(0, a, 1920, b - a);
  }, [from, to]);
  const picture = () => ann.evaluate(() => ['--pic-top', '--pic-h'].map((k) => Math.round(parseFloat(document.querySelector('.player__stage').style.getPropertyValue(k)))));
  check('bars in the video: none known before a look', (await picture()).join() === '0,720', await picture());
  await paint(138, 942);
  check('bars in the video: found', await until(async () => (await picture()).join() === '92,536', 30_000), [await picture(), await ann.evaluate(() => window.popcornNight.bars())]);
  await say(ann, 'was that the same house');
  await controlsShow(false);
  await place('in the bar that is part of the video', 1);
  await paint(0, 1080);
  check('bars in the video: forgotten when the picture grows into them', await until(async () => (await picture()).join() === '0,720', 9000), await picture());
  await clean(ann, 'after the bars went');
  await ann.evaluate(() => delete window.popcornStandIn.frame);
  await shape(ann, [3840, 1608]);

  // The panel beside the picture.
  await ann.keyboard.press('s');
  await ann.keyboard.press('Escape');
  await ann.keyboard.press('h');
  await clean(ann, 'with the history panel open');
  await ann.keyboard.press('h');
  await ann.evaluate(() => document.querySelector('.player').focus());
  await ann.keyboard.press('?');
  for (const [name, size] of [['2.39:1', [3840, 1608]], ['16:9', [3840, 2160]]]) {
    await shape(ann, size);
    await clean(ann, `the shortcut list over ${name}`);
  }
  await ann.keyboard.press('Escape');
  await shape(ann, [3840, 1608]);

  // Small windows and a panel: every button on the picture's side, and nothing over the subtitles.
  const crowded = () => ann.evaluate(() => {
    const stage = document.querySelector('.player__stage').getBoundingClientRect();
    const bar = document.querySelector('.controls').getBoundingClientRect();
    const lines = document.querySelector('.subtitle').getBoundingClientRect();
    const out = [...document.querySelectorAll('.controls button')].map((b) => [b.getAttribute('aria-label') ?? b.textContent, b.getBoundingClientRect()])
      .filter(([, r]) => r.width > 0 && (r.left < stage.left || r.right > stage.right || r.bottom > stage.bottom)).map(([name]) => name);
    if (lines.bottom > bar.top) out.push(`subtitles ${Math.round(lines.bottom - bar.top)} px under the bar`);
    if (lines.top < 0) out.push('subtitles off the top');
    return out;
  });
  for (const [w, h, panel] of [[1280, 720, false], [1024, 640, false], [1024, 640, true], [640, 360, false]]) {
    await ann.setViewportSize({ width: w, height: h });
    if (panel) await ann.keyboard.press('h');
    await ann.evaluate(() => document.querySelector('.player').focus());
    for (const bar of ['controls', 'timing bar']) {
      if (bar === 'timing bar') await ann.locator('[data-timing="open"]').evaluate((b) => b.click());
      await ann.mouse.move(200 + (w % 9), 100);
      await sleep(400);
      const wrong = await crowded();
      check(`${bar} at ${w}x${h}${panel ? ' with a panel' : ''}: all in reach, clear of the subtitles`, wrong.length === 0, wrong);
      if (shots) await ann.screenshot({ path: path.join(shots, `small-${w}${panel ? '-panel' : ''}-${bar.replace(' ', '-')}.png`) });
      if (bar === 'timing bar') await ann.locator('[data-timing="back"]').evaluate((b) => b.click());
    }
    if (panel) await ann.keyboard.press('h');
  }
  await ann.setViewportSize({ width: 1280, height: 720 });

  // A microphone Chrome blocks (D12).
  await bo.evaluate(() => document.querySelector('.player').focus());
  if (await bo.locator('.layer-chat form').count()) await bo.locator('.layer-chat input').press('Escape');
  await bo.keyboard.press('m');
  check('M with the microphone blocked says how to fix it', await until(async () => (await bo.locator('.mic-popover').innerText()).includes('Chrome is blocking your microphone'), 5000));
  check('the focus on "Not now"', (await focusIs(bo, 'Not now')) === true, await focus(bo));
  check('with the steps for full screen or a window', (await bo.locator('.mic-popover').innerText()).includes((await full(bo)) ? 'Press F to leave full screen' : 'Click the icon at the left'));
  await clean(bo, 'the microphone help');
  await shot(bo, 'D12-mic-blocked');
  await bo.keyboard.press('Escape');
  check('Esc closes it, the focus back in the player', (await bo.locator('.mic-popover').count()) === 0 && (await focusIs(bo, 'player')) === true, await focus(bo));
  check('the button keeps its mark', (await bo.locator('.icon-btn.has-alert[aria-label^="Microphone blocked"]').count()) === 1);

  // Reduced motion: nothing slides, fades or spins.
  await ann.emulateMedia({ reducedMotion: 'reduce' });
  await ann.keyboard.press('t');
  await ann.locator('.layer-chat input').fill('still');
  await ann.keyboard.press('Enter');
  await ann.keyboard.press('Escape');
  await ann.keyboard.press('m');
  await ann.keyboard.press('m');
  await until(async () => (await ann.locator('.note').count()) === 1, 4000);
  const motion = await ann.evaluate(() => [...document.querySelectorAll('.note, .chat-line, .player__chrome, .controls, .seek__track')].map((e) => {
    const c = getComputedStyle(e);
    const still = (list) => list.split(',').every((d) => parseFloat(d) === 0);
    return (c.animationName === 'none' || still(c.animationDuration)) && (c.transitionProperty === 'none' || still(c.transitionDuration)) ? null : e.className;
  }).filter(Boolean));
  check('reduced motion: nothing slides or fades', motion.length === 0, motion);
  await ann.emulateMedia({ reducedMotion: 'no-preference' });

  // The viewer's player runs out of data: catching up, the reason after 10 s, then "Back in 2".
  await bo.keyboard.press('Escape');
  const starve = (on) => bo.evaluate((s) => {
    const v = document.querySelector('.player__video > *');
    if (s) v.dataset.starved = '1';
    else delete v.dataset.starved;
    v.dispatchEvent(new Event(s ? 'waiting' : 'canplay'));
  }, on);
  await starve(true);
  await sleep(150);
  check('nothing for the first 0.8 s', (await card(ann)) === '' && (await card(bo)) === '', await card(ann));
  check('then both are paused with the card', (await cardSays(ann, 'reaches Wilhelmina', 3000)) && (await cardSays(bo, 'reaches this laptop', 3000)), [await card(ann), await card(bo)]);
  check('with no way out yet', !(await card(ann)).includes('back to the lobby'));
  check('after 10 s it gives the reason and a way out', (await cardSays(ann, 'taking a while', 12_000)) && (await card(ann)).includes('back to the lobby'), await card(ann));
  for (const size of [[3840, 1608], [3840, 2160]]) {
    await shape(ann, size);
    await clean(ann, `the catching-up card over ${size[1] === 2160 ? '16:9' : '2.39:1'}`);
  }
  await shape(ann, [3840, 1608]);
  await shot(ann, 'D8-catching-up');
  await starve(false);
  check('then "Back in 2"', await cardSays(ann, 'Back in 2', 3000), await card(ann));
  await shot(ann, 'D9-back-in');
  check('and it plays on', (await moving(ann)) && (await moving(bo)) && (await until(async () => (await card(ann)) === '', 3000)));

  await starve(true);
  await cardSays(ann, 'Catching up', 4000);
  await starve(false);
  await cardSays(ann, 'Back in', 3000);
  await ann.getByRole('button', { name: 'Pause (Space)' }).click();
  await sleep(3000);
  check('the pause button during "Back in" keeps it paused, as the card says', !(await sync(ann)).playing && !(await sync(bo)).moving, [await sync(ann), await sync(bo)]);
  await ann.keyboard.press(' ');
  check('Space plays again', (await moving(ann)) && (await moving(bo)));
}

/** The way out, from either laptop, and when the movie can't play. */
async function exits() {
  const { ann, bo } = await watching();
  const way = (page) => page.getByRole('button', { name: 'Exit to the lobby' });
  const seen = (page) => page.evaluate(() => {
    const b = document.querySelector('.player-exit');
    if (!b || b.closest('.is-hidden')) return false;
    const r = b.getBoundingClientRect();
    return b.contains(document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2));
  });
  const inLobby = async () => (await is(ann, (s) => s.stage === 'lobby', 8000)) && (await is(bo, (s) => s.stage === 'lobby', 8000));
  const asked = (page) => page.locator('dialog[open]').count();
  await bo.evaluate(() => document.querySelector('.player').requestFullscreen().catch(() => {}));
  await until(async () => !(await seen(bo)), 6000);
  check('exit: out of the way while the movie plays', !(await seen(bo)));
  await bo.mouse.move(400, 300);
  check('exit: there with the controls', await until(() => seen(bo), 2000));
  await shot(bo, 'exit-button');
  await bo.evaluate(() => document.querySelector('.player').requestFullscreen().catch(() => {}));
  await bo.mouse.move(420, 310);
  await way(bo).click();
  check('exit: asks first, and the movie goes on', (await until(async () => (await asked(bo)) === 1, 2000)) && (await says(bo, 'It stops for Ann too')) && (await sync(ann)).playing);
  await shot(bo, 'exit-ask');
  await bo.keyboard.press('Enter');
  await until(async () => (await asked(bo)) === 0 && (await focusIs(bo, 'player')) === true, 3000);
  check('exit: Enter is "Keep watching"', (await asked(bo)) === 0 && (await night(bo)).stage === 'watching' && (await focusIs(bo, 'player')) === true && (await sync(bo)).playing, [await focus(bo), await asked(bo), await sync(bo)]);
  await bo.mouse.move(440, 320);
  await way(bo).click();
  await bo.getByRole('button', { name: 'Exit for both' }).click();
  check('exit: both are in the lobby, out of full screen, the movie still chosen', (await inLobby()) && !(await full(bo)) && !(await full(ann)) && (await night(ann)).movie !== null && (await focus(bo)) !== 'nowhere');

  // A player that fails: the way out is there by itself, and asks nothing.
  await bo.keyboard.press('r');
  await is(ann, (s) => s.start.allowed);
  await ann.getByRole('button', { name: 'Start the movie', exact: true }).click();
  await moving(bo);
  await bo.context().addInitScript(() => (window.popcornStandIn.noViewer = true));
  await bo.reload();
  await cardSays(bo, 'could not start here', 40_000);
  await sleep(4000);
  check('exit: there without touching the mouse when the movie fails', await seen(bo), await card(bo));
  await shot(bo, 'exit-error');
  await way(bo).click();
  check('exit: at once, nothing asked', await inLobby());
}

async function drops() {
  const { ann, bo, browser } = await watching();
  // A reload is shorter than any card.
  await ann.evaluate(() => {
    window.cards = [];
    new MutationObserver(() => {
      const t = document.querySelector('.state-card')?.textContent;
      if (t && !window.cards.includes(t)) window.cards.push(t);
    }).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await bo.reload();
  check('the viewer reloads straight back', (await is(bo, (s) => s.stage === 'watching', 40_000)) && (await moving(bo)) && (await moving(ann)));
  await sleep(1500);
  const cards = await ann.evaluate(() => window.cards);
  check('and the host saw no card for it, but "Back in"', cards.every((c) => c.startsWith('Back in')), cards);

  // Their player fails: a card, not silence.
  await bo.context().addInitScript(() => (window.popcornStandIn.noViewer = true));
  await bo.reload();
  check('the viewer whose player fails is told', await cardSays(bo, 'could not start here', 40_000), await card(bo));
  check('with a way out', (await card(bo)).includes('back to the lobby'));
  check('the host gets a card too', await cardSays(ann, 'not running on Bo’s laptop', 15_000), await card(ann));
  check('with a way out', (await card(ann)).includes('back to the lobby'), await card(ann));
  await shot(ann, 'friend-player');
  await ann.getByRole('button', { name: 'Back to the lobby' }).click();
  check('which takes both to the lobby, the focus not lost', (await is(ann, (s) => s.stage === 'lobby')) && (await is(bo, (s) => s.stage === 'lobby')) && (await focus(ann)) !== 'nowhere');

  // Back to watching, then the friend's laptop dies without a word.
  await bo.context().addInitScript(() => (window.popcornStandIn.noViewer = false));
  await bo.close();
  let friend = await bo.context().newPage();
  watchErrors(friend, 'Bo');
  await friend.goto(app);
  await friend.locator('.door__go').first().click(); // in through the door
  await is(friend, (s) => s.canPlay.you === true, 40_000);
  await friend.locator('.lobby').click({ position: { x: 5, y: 5 } });
  await friend.keyboard.press('r');
  await is(ann, (s) => s.start.allowed);
  await ann.getByRole('button', { name: 'Start the movie', exact: true }).click();
  if (!(await moving(ann)) || !(await moving(friend))) return check('watching again', false);
  await sleep(1500);
  const cdp = await friend.context().newCDPSession(friend);
  const died = Date.now();
  cdp.send('Page.crash').catch(() => {});
  check('a dead link pauses the movie', await plays(ann, true, 100) && (await moving(ann, false, 20_000)));
  check('the chip says so at once', await says(ann, 'Bo reconnecting', 20_000));
  check('the card after a few seconds', await cardSays(ann, 'Reconnecting to Bo', 20_000), await card(ann));
  check('with where it stopped', /paused at 0:00:\d\d for both/.test(await card(ann)), await card(ann));
  await clean(ann, 'the reconnecting card');
  await shot(ann, 'D13-reconnecting');
  await ann.keyboard.press('t');
  await ann.keyboard.type('are you');
  await sleep(22_000);
  check('the box closed by itself', (await ann.locator('.layer-chat form').count()) === 0);
  await ann.keyboard.press('t');
  await ann.keyboard.type(' there');
  check('and kept what was written', (await ann.locator('.layer-chat input').inputValue()) === 'are you there', await ann.locator('.layer-chat input').inputValue());
  let more = ''; // still typing when the card comes
  while (!(await cardSays(ann, 'Bo dropped out', 4000)) && Date.now() - died < 100_000) {
    await ann.keyboard.type('?');
    more += '?';
  }
  check('60 s on, "dropped out"', await cardSays(ann, 'Bo dropped out', 100), [await card(ann), Date.now() - died, more]);
  check('a card does not take the focus out of a half typed message', (await focus(ann)) === 'Message to Bo', await focus(ann));
  await ann.keyboard.press('Enter');
  check('which is kept for later', await says(ann, 'Not sent. It goes when you’re connected again.'));
  await ann.keyboard.press('Escape');
  await ann.keyboard.press('Tab');
  await ann.getByRole('button', { name: 'Wait for Bo' }).focus();
  await clean(ann, 'the dropped-out card');
  await shot(ann, 'D14-dropped-out');
  await ann.keyboard.press('Enter');
  check('Wait keeps the choice to go on alone', await cardSays(ann, 'Waiting for Bo'), await card(ann));
  check('and the focus is not lost', await until(async () => (await focus(ann)) !== 'nowhere', 2000));
  await ann.getByRole('button', { name: 'Keep watching alone' }).click();
  check('alone it plays on, with no card', (await moving(ann)) && (await until(async () => (await card(ann)) === '', 3000)) && (await says(ann, 'Bo left')));
  check('the focus is back in the player', (await focusIs(ann, 'player')) === true, await focus(ann));
  await friend.close().catch(() => {});
  friend = await friend.context().newPage();
  watchErrors(friend, 'Bo again');
  await friend.goto(app);
  await friend.locator('.door__go').first().click(); // in through the door
  check('the friend comes back to where the host is', (await is(friend, (s) => s.stage === 'watching', 40_000)) && (await moving(friend)) && (await until(async () => Math.abs((await sync(friend)).pos - (await sync(ann)).pos) < 1.5, 8000)));
  check('and the host is told', await note(ann, 'is back', 8000), await text(ann));

  // The host's reload: the file again, the other waits.
  await ann.reload();
  check('the host who reloads is asked for the file, the button focused', (await cardSays(ann, 'Choose it again', 40_000)) && (await focusIs(ann, 'Choose the file', 3000)) === true, [await card(ann), await focus(ann)]);
  check('the other is told', await cardSays(friend, 'needs to find the movie file again', 10_000), await card(friend));
  await clean(ann, 'the file card');
  await shot(ann, 'D18-file');
  // The one press opens the file window: Chrome gives a press to only one thing. Asking for full screen
  // in that press at all is the fault; who wins the race depends on the moment.
  await ann.evaluate(() => {
    window.asked = 0;
    const real = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function (...a) {
      window.asked++;
      return real.apply(this, a);
    };
  });
  for (const how of ['Enter', 'a click']) {
    const chooser = ann.waitForEvent('filechooser', { timeout: 3000 }).catch(() => null);
    if (how === 'Enter') await ann.keyboard.press('Enter');
    else await ann.getByRole('button', { name: 'Choose the file' }).click();
    check(`${how} on the button opens the file window, and not full screen`, (await chooser) !== null && !(await full(ann)) && (await ann.evaluate(() => window.asked)) === 0, [await full(ann), await ann.evaluate(() => window.asked)]);
  }
  await ann.locator('.movie-input').setInputFiles([films.one]);
  check('chosen again, both carry on', (await moving(ann)) && (await moving(friend)));
  check('the focus is in the player', (await focus(ann)) !== 'nowhere', await focus(ann));

  // The host is gone for good.
  await ann.close();
  check('the viewer is told the host left', await cardSays(friend, 'left, or their tab was closed', 20_000), await card(friend));
  await friend.getByRole('button', { name: 'Back to the lobby' }).click({ timeout: 2000 }).catch(() => {});
  check('and has a way out', await is(friend, (s) => s.stage === 'lobby', 4000), await card(friend));
}

/** A conversation over the movie: what stays, what goes by itself, and where it stands. */
async function chatting() {
  const { ann, bo } = await watching({ viewport: { width: 1440, height: 900 } });
  for (const page of [ann, bo]) await page.evaluate(() => document.exitFullscreen().catch(() => {}));
  const box = (page) => page.locator('.layer-chat input');
  const open = async (page) => (await box(page).count()) === 1;
  const showing = (page) => page.evaluate(() => [...document.querySelectorAll('.layer-chat .chat-line__text')].map((el) => el.textContent));
  const shows = (page, words, ms = 3000) => until(async () => (await showing(page)).includes(words), ms);
  const empty = (page, ms) => until(async () => (await showing(page)).length === 0 && !(await open(page)), ms);
  const place = (page) => page.evaluate(() => {
    const last = [...document.querySelectorAll('.layer-chat .chat-line, .layer-chat form')].map((el) => el.getBoundingClientRect()).filter((r) => r.width);
    return last.length ? [Math.round(last[0].left), Math.round(Math.max(...last.map((r) => r.bottom)))].join() : null;
  });
  const controlsAre = (page, on) => until(async () => (await controlsShown(page)) === on, 6000);
  const send = async (page, words) => {
    if (!(await open(page))) await page.keyboard.press('Enter');
    await box(page).fill(words);
    await page.keyboard.press('Enter');
  };

  // The other laptop's pointer rests in the corner where the chat is, as it does in full screen.
  await bo.mouse.move(1040, 873);
  await controlsAre(bo, false);
  await controlsAre(ann, false);
  await send(ann, 'hello there');
  check('a message shows on both', (await shows(bo, 'hello there')) && (await shows(ann, 'hello there')));
  await shot(bo, 'chat-1-message');
  check('the box goes by itself after sending', await until(async () => !(await open(ann)), 7000));
  check('the focus is back in the player', (await focusIs(ann, 'player')) === true, await focus(ann));
  check('the message goes too, on the laptop that sent it', await empty(ann, 8000), await showing(ann));
  check('and on the other, with the pointer resting on it', await empty(bo, 4000), await showing(bo));

  await bo.keyboard.press('t');
  check('a box opened and left alone goes', (await until(() => open(bo), 2000)) && (await until(async () => !(await open(bo)), 7000)));
  await bo.keyboard.press('t');
  await bo.keyboard.press('Enter');
  check('Enter with nothing written closes the box', await until(async () => !(await open(bo)), 1000));
  await bo.keyboard.press('t');
  await bo.keyboard.type('hm');
  await bo.keyboard.down('Backspace');
  for (let i = 0; i < 5; i++) await bo.keyboard.down('Backspace'); // held down
  await bo.keyboard.up('Backspace');
  await sleep(300);
  check('Backspace held down empties the box and leaves it open', (await open(bo)) && (await box(bo).inputValue()) === '');
  await bo.keyboard.press('Backspace');
  check('pressed again it closes the box, and the player has the focus', (await until(async () => !(await open(bo)), 1000)) && (await focusIs(bo, 'player')) === true, await focus(bo));

  // Opened again, the box brings back what was said.
  await ann.keyboard.press('t');
  check('opening the box shows the last messages', await shows(ann, 'hello there', 1500), await showing(ann));
  const playing = (await sync(ann)).playing;
  await ann.keyboard.press(' ');
  check('Space in the empty box still plays or pauses', (await plays(ann, !playing, 3000)) && (await plays(bo, !playing, 3000)));
  if (!playing) await ann.keyboard.press(' ');
  if (await open(ann)) await ann.keyboard.press('Escape');
  if (await open(bo)) await bo.keyboard.press('Escape');

  // Paused, the controls stay: the conversation reads the same, in the same place.
  if ((await sync(ann)).playing) await ann.keyboard.press('k');
  await plays(bo, false);
  await controlsAre(ann, true);
  await controlsAre(bo, true);
  await bo.mouse.move(600, 300);
  await send(ann, 'wait, who is that');
  await send(bo, 'her brother, from the first scene in the orchard');
  await bo.keyboard.type('the one with the');
  await shows(ann, 'her brother, from the first scene in the orchard');
  check('the other is writing', await says(ann, 'Bo is typing', 3000));
  await shot(ann, 'chat-2-paused');
  await shot(bo, 'chat-3-paused-writing');
  check('writing while paused, both messages can be read', await until(async () => (await chatPlace(bo)).lines >= 2, 2000), await chatPlace(bo));
  const still = await chatPlace(bo);
  check('whole, and off the picture', !still.cut.length && !still.onPicture.length && !still.offScreen.length, still);
  const paused = await place(bo);
  await bo.keyboard.type(' x');
  await bo.mouse.move(500, 250);
  await sleep(500);
  check('a move of the mouse does not move the chat', (await place(bo)) === paused, [paused, await place(bo)]);
  await ann.keyboard.press('Escape');
  await ann.evaluate(() => document.querySelector('.player').focus());
  await ann.keyboard.press('k');
  await plays(bo, true);
  await bo.keyboard.type(' y');
  await controlsAre(bo, false);
  await sleep(400);
  check('nor does playing on, or the controls going', (await place(bo)) === paused, [paused, await place(bo)]);
  await bo.mouse.move(520, 260);
  await controlsAre(bo, true);
  await sleep(400);
  check('nor do they when they come back', (await place(bo)) === paused, [paused, await place(bo)]);
  await shot(bo, 'chat-4-controls');
  await bo.mouse.click(520, 260);
  check('a click on the movie keeps what was written', (await open(bo)) && (await box(bo).inputValue()).startsWith('the one with the'));
  await bo.keyboard.press('t');
  await bo.keyboard.press('ControlOrMeta+a');
  await bo.keyboard.press('Delete');
  await bo.mouse.click(530, 270);
  check('and closes an empty box', await until(async () => !(await open(bo)), 1000));

  // The pointer on the controls: nothing moves under it.
  await empty(bo, 16_000);
  await bo.mouse.move(700, 300);
  await controlsAre(bo, true);
  const seek = () => bo.locator('.seek').boundingBox();
  const before = await seek();
  await bo.mouse.move(before.x + before.width / 2, before.y + before.height / 2);
  await send(ann, 'now');
  await shows(bo, 'now');
  await sleep(400);
  check('a message does not move the seek bar under the pointer', JSON.stringify(await seek()) === JSON.stringify(before), [before, await seek()]);
  check('and can be read', (await chatPlace(bo)).lines === 1 && (await chatPlace(bo)).onPicture.length === 0, await chatPlace(bo));
  await emojis(ann, bo);
}

/** ":so" and ":sob:" in the chat box: writing them, picking one, and where the line of them stands. */
async function emojis(ann, bo) {
  const box = ann.locator('.layer-chat input');
  const line = () => ann.evaluate(() => [...document.querySelectorAll('.layer-chat .emoji-line li')].map((li) => `${li.ariaSelected === 'true' ? '>' : ''}${li.ariaLabel}`).join(' '));
  const written = async (words) => (await box.inputValue()) === words;
  if (await box.count()) await ann.keyboard.press('Escape');
  if ((await sync(ann)).playing) await ann.keyboard.press('k');
  await plays(ann, false);
  await sleep(500);
  const at = (await sync(ann)).pos;
  if (!(await box.count())) await ann.keyboard.press('t');
  await box.fill('');
  await ann.keyboard.type('no way :s');
  check('one letter brings no emojis yet', (await line()) === '', await line());
  await ann.keyboard.type('o');
  check('from ":so" on there is a line of them', (await line()) === '>sob sos soccer loud_sound', await line());
  await ann.keyboard.press('ArrowRight');
  await ann.keyboard.press('ArrowDown');
  await ann.keyboard.press('ArrowLeft');
  check('the arrows move along it', (await line()) === 'sob >sos soccer loud_sound', await line());
  await ann.keyboard.press('ArrowLeft');
  await ann.keyboard.press('Tab');
  check('Tab picks one, and the box keeps the focus', (await written('no way 😭 ')) && (await line()) === '' && (await focusIs(ann, 'Message to Bo')) === true, await box.inputValue());
  await ann.keyboard.type(':skul');
  await ann.keyboard.press('Enter');
  check('Enter picks too, and does not send yet', await written('no way 😭 💀 '), await box.inputValue());
  await ann.keyboard.type(':fire:');
  check('a whole name turns into its emoji at once', await written('no way 😭 💀 🔥'), await box.inputValue());
  await ann.keyboard.press('Enter');
  check('the other gets the emojis', await until(() => bo.evaluate(() => [...document.querySelectorAll('.layer-chat .chat-line__text')].some((el) => el.textContent === 'no way 😭 💀 🔥')), 3000));
  await box.fill('one two');
  for (let i = 0; i < 3; i++) await ann.keyboard.press('ArrowLeft');
  await ann.keyboard.type(':joy:!');
  check('in the middle of a message the cursor stays there', await written('one 😂!two'), await box.inputValue());
  await box.fill('');
  await ann.keyboard.type('see :hear');
  await ann.keyboard.press('Escape');
  check('Esc sends the line away and keeps the box', (await line()) === '' && (await written('see :hear')));
  await ann.keyboard.type('t');
  check('it stays away for that one', (await line()) === '');
  await ann.keyboard.type(' :fi');
  check('and comes for the next', (await line()).startsWith('>fire'), await line());
  await ann.locator('.emoji-line li').nth(1).click();
  check('a click picks one', (await written('see :heart ✊ ')) && (await focusIs(ann, 'Message to Bo')) === true, await box.inputValue());
  check('none of it moved the movie', (await sync(ann)).pos === at && !(await sync(ann)).playing, [at, await sync(ann)]);

  // Esc in full screen: whatever is open first, and the full screen last. Pressed like this it never reaches
  // Chrome's own Esc, so whether the page asked to be given the key is looked at by itself.
  await ann.evaluate(() => { const k = navigator.keyboard; const lock = k.lock.bind(k); k.lock = (keys) => { window.askedFor = keys.join(); return lock(keys); }; });
  await ann.keyboard.press('Escape');
  await ann.evaluate(() => document.querySelector('.player').focus());
  await ann.keyboard.press('f');
  check('in full screen the page asks for the Esc key', (await until(() => full(ann), 3000)) && (await until(() => ann.evaluate(() => window.askedFor === 'Escape'), 1000)));
  await ann.keyboard.press('t');
  await box.fill('');
  await ann.keyboard.type(':fi');
  await ann.keyboard.press('Escape');
  await sleep(200);
  check('Esc: the emojis go, the box and the full screen stay', (await line()) === '' && (await box.count()) === 1 && (await full(ann)));
  await ann.keyboard.press('Escape');
  await sleep(200);
  check('then the box, still in full screen', (await box.count()) === 0 && (await full(ann)));
  await ann.keyboard.press('s');
  await ann.locator('.panel').waitFor();
  await ann.keyboard.press('Escape');
  await sleep(200);
  check('then a panel', (await ann.locator('.panel').count()) === 0 && (await full(ann)));
  await ann.keyboard.press('Escape');
  check('and with nothing open, the full screen', await until(async () => !(await full(ann)), 2000));

  // Wherever the chat may stand.
  const shape = (size) => ann.evaluate((s) => { window.popcornStandIn.size = s; document.querySelector('.player__video > *').dispatchEvent(new Event('resize')); }, size);
  await ann.keyboard.press('Escape');
  for (const words of ['wait, he is going back in', 'he left the lamp on']) { await ann.keyboard.press('t'); await box.fill(words); await ann.keyboard.press('Enter'); }
  for (const [name, size, w, h, pointer, onPicture] of [
    ['a black bar', [3840, 1608], 1440, 900, false, false], ['a lower one', [3840, 1608], 1280, 720, false, false], ['a thin one', [3840, 1608], 1536, 730, false, false],
    ['a black bar, the controls showing', [3840, 1608], 1440, 900, 'away', false], ['a thin one, the controls showing', [3840, 1608], 1536, 730, 'away', false],
    ['a black bar, the pointer on the controls', [3840, 1608], 1440, 900, 'on them', false], ['a narrow window', [3840, 1608], 1024, 640, false, null], ['no black bar', [3840, 2160], 1440, 810, false, true],
  ]) {
    await ann.setViewportSize({ width: w, height: h });
    await shape(size);
    const playing = pointer === false;
    if (await box.count()) await ann.keyboard.press('Escape');
    if ((await sync(ann)).playing !== playing) await ann.keyboard.press('k');
    await plays(ann, playing);
    if (pointer === false) await until(async () => !(await controlsShown(ann)), 6000);
    else {
      await ann.mouse.move(w / 2, h / 2);
      if (pointer === 'on them') { const r = await ann.locator('.controls__row').boundingBox(); await ann.mouse.move(r.x + 20, r.y + 20); }
      await until(() => controlsShown(ann));
    }
    await ann.keyboard.press('t');
    await box.fill('');
    await sleep(300);
    const form = () => ann.locator('.layer-chat form').boundingBox().then((r) => [r.x, r.y, r.width].map(Math.round).join());
    const before = await form();
    await box.fill('no way ');
    await ann.keyboard.type(':heart');
    await ann.keyboard.press('ArrowRight');
    await sleep(300);
    const p = await chatPlace(ann);
    const inside = await ann.evaluate(() => { const l = document.querySelector('.emoji-line').getBoundingClientRect(); return [...document.querySelectorAll('.emoji-line li')].filter((li) => li.getBoundingClientRect().right <= l.right + 0.5).length; });
    check(`the emojis with ${name}: whole, in their place, the box where it was`, inside === 5 && (onPicture === null || onPicture === p.onPicture.length > 0) && !p.cut.length && !p.offScreen.length && (await form()) === before, { inside, ...p, before, now: await form() });
    check(`and clear of the subtitles with ${name}`, (await onSubtitles(ann)).length === 0, await onSubtitles(ann));
    if (shots) await ann.screenshot({ path: path.join(shots, `emoji-${name.replace(/\W+/g, '-')}.png`) });
  }
}

/** Reading back in the corner: by wheel and by keys, wherever the chat may stand. */
async function scrolling() {
  const { ann, bo } = await watching({ viewport: { width: 1440, height: 900 } });
  const box = ann.locator('.layer-chat input');
  const now = ann.locator('.chat-now');
  const say = (page, words) => page.evaluate((w) => window.popcornChat.send(w), words);
  const reading = () => ann.evaluate(() => Boolean(document.querySelector('.layer-chat.is-reading')));
  /** What can be read now, the newest last. */
  const sight = () => ann.evaluate(() => {
    const lane = document.querySelector('.layer-chat .chat-lane').getBoundingClientRect();
    return [...document.querySelectorAll('.layer-chat .chat-line')].filter((el) => { const r = el.getBoundingClientRect(); return r.width && lane.height > 1 && r.left < lane.right - 1 && r.top > lane.top - 30; }).map((el) => (el.querySelector('.chat-line__text') ?? el).textContent.split(',')[0]).reverse();
  });
  const upTo = (words, ms = 1500) => until(async () => (await sight()).at(-1) === words, ms);
  const overBox = async () => { const r = await ann.locator('.layer-chat form').boundingBox(); await ann.mouse.move(r.x + 60, r.y + 12); };
  const turn = async (n) => { for (let i = 0; i < Math.abs(n); i++) await ann.mouse.wheel(0, n < 0 ? -100 : 100); };
  for (let i = 1; i <= 20; i++) await say(i % 2 ? ann : bo, i === 14 ? '14, she told him not to open the letter before the frost, and he did it all the same, so now the whole orchard knows' : `${i}, yes`);
  await until(() => ann.evaluate(() => window.popcornChat.messages().length === 20));

  await ann.mouse.move(1300, 870);
  await ann.mouse.wheel(0, -300);
  check('with the box closed the wheel does nothing', !(await box.count()) && !(await ann.evaluate(() => document.querySelector('.is-reading'))));
  const volume = (await sync(ann)).volume ?? (await ann.evaluate(() => document.querySelector('.volume__range')?.value));
  await ann.keyboard.press('t');
  await ann.keyboard.press('ArrowDown');
  check('down from the newest is nowhere', !(await reading()) && (await upTo('20')), await sight());
  await ann.keyboard.press('ArrowUp');
  check('the first key up opens five lines, one message back', (await reading()) && (await upTo('19')) && (await sight()).length === 5, await sight());
  await ann.keyboard.press('ArrowUp');
  await ann.keyboard.press('ArrowUp');
  check('one more for each', await upTo('17'), await sight());
  await ann.keyboard.press('ArrowDown');
  check('and down again', await upTo('18'), await sight());
  await ann.keyboard.type(':fi');
  await ann.keyboard.press('ArrowDown');
  check('with the emojis there the arrows are theirs', (await upTo('18')) && (await ann.locator('.emoji-line li').nth(1).getAttribute('aria-selected')) === 'true', await sight());
  await ann.keyboard.press('Escape');
  check('Esc: the emojis first', (await reading()) && !(await ann.locator('.emoji-line').count()));
  await ann.keyboard.press('Escape');
  check('then back to the newest, the box stays', !(await reading()) && (await box.count()) === 1 && (await upTo('20')) && (await box.inputValue()) === ':fi', await sight());
  await box.fill('');
  await ann.keyboard.press('ArrowUp');
  await sleep(6500);
  check('reading keeps the box open', (await reading()) && (await box.count()) === 1);
  await ann.keyboard.press('ArrowUp');
  await say(bo, '21, new');
  check('what comes meanwhile is counted, and moves nothing', (await until(async () => (await now.innerText().catch(() => '')).startsWith('1 new'), 3000)) && (await upTo('18')), [await sight()]);
  await ann.keyboard.type('found it');
  await ann.keyboard.press('Enter');
  check('sending goes to the newest', (await upTo('found it')) && !(await reading()), await sight());
  for (let i = 0; i < 40; i++) await ann.keyboard.press('ArrowUp');
  const top = await sight();
  check('it ends at the first message', top[0] === '1' && top.length === 5, top);
  await ann.keyboard.press('Escape');
  await ann.keyboard.press('Escape');
  check('the volume is as it was', String((await sync(ann)).volume ?? (await ann.evaluate(() => document.querySelector('.volume__range')?.value))) === String(volume));

  let extra = 22;
  const shape = (size) => ann.evaluate((s) => { window.popcornStandIn.size = s; document.querySelector('.player__video > *').dispatchEvent(new Event('resize')); }, size);
  for (const [name, size, w, h, controls] of [
    ['a black bar', [3840, 1608], 1440, 900, false], ['a lower one', [3840, 1608], 1280, 720, false], ['a thin one', [3840, 1608], 1536, 730, false], ['a high one', [3840, 1608], 1920, 1200, false],
    ['a black bar, the controls showing', [3840, 1608], 1440, 900, true], ['a thin one, the controls showing', [3840, 1608], 1536, 730, true],
    ['a narrow window', [3840, 1608], 1024, 640, false], ['a narrow window, the controls showing', [3840, 1608], 1024, 640, true], ['no black bar', [3840, 2160], 1440, 810, false], ['no black bar, the controls showing', [3840, 2160], 1440, 810, true],
  ]) {
    await ann.setViewportSize({ width: w, height: h });
    await shape(size);
    if (await box.count()) await ann.keyboard.press('Escape');
    if ((await sync(ann)).playing === controls) await ann.keyboard.press('k');
    await plays(ann, !controls);
    await ann.mouse.move(w / 2, h / 2);
    if (controls) await until(() => controlsShown(ann)); else await until(async () => !(await controlsShown(ann)), 6000);
    await ann.keyboard.press('t');
    await sleep(300);
    const form = () => ann.locator('.layer-chat form').boundingBox().then((r) => [r.x, r.y, r.width].map(Math.round).join());
    if (!controls) { await overBox(); await sleep(200); } // the pointer brings the controls up, as it does at home
    const before = await form();
    const first = await sight();
    await overBox();
    await turn(-1);
    const last = await ann.evaluate(() => window.popcornChat.messages().at(-1).text.split(',')[0]);
    const one = await sight();
    // The newest was in sight: one back. It was not: there it is.
    check(`one notch with ${name}`, (await reading()) && (first.includes(last) ? !one.includes(last) : one.at(-1) === last), { first, one });
    await turn(-3);
    await sleep(300);
    const p = await chatPlace(ann);
    const read = await sight();
    check(`reading back with ${name}: whole messages, the box where it was`, p.lines >= 3 && !p.cut.length && !p.offScreen.length && (await form()) === before, { ...p, before, now: await form() });
    check(`and clear of the subtitles with ${name}`, (await onSubtitles(ann)).length === 0, await onSubtitles(ann));
    await say(bo, `${extra++}, new`);
    await until(async () => (await now.count()) && /new/.test(await now.innerText()), 3000);
    await sleep(200);
    if (shots) await ann.screenshot({ path: path.join(shots, `back-${name.replace(/\W+/g, '-')}.png`) });
    check(`what is read stays with ${name}`, JSON.stringify(await sight()) === JSON.stringify(read), [read, await sight()]);
    if (controls) await turn(5); else await now.click();
    check(`and back at the newest with ${name}`, (await until(async () => !(await reading()), 1500)) && (await focusIs(ann, 'Message to Bo')) === true, await sight());
  }
}

/** Subtitles while the movie plays: adding, adding others, switching back, bad files, a drop. */
async function reacting() {
  const { ann, bo } = await watching({ viewport: { width: 1440, height: 900 } });
  const kernels = (page, from) => page.locator(`.kernel[data-from="${from}"]`);
  const box = (page) => page.evaluate(() => { const r = document.querySelector('.player__video > *').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round).join(); });
  for (const page of [ann, bo]) await until(async () => !(await controlsShown(page)), 8000);
  const before = [await box(ann), await box(bo)];
  await bo.keyboard.press('3');
  check('a key pops one here and on the other laptop', (await until(async () => (await kernels(bo, 'me').count()) === 1 && (await kernels(ann, 'them').count()) === 1, 2000)) && (await kernels(ann, 'them').innerText()) === '😱');
  check('without bringing up the controls', !(await controlsShown(bo)) && !(await controlsShown(ann)));
  check('and is said', await until(async () => (await ann.locator('.player').innerText()).includes('Bo: Scared'), 2000));
  await ann.keyboard.down('5');
  for (let i = 0; i < 20; i++) {
    await sleep(45);
    await ann.keyboard.down('5');
  }
  await ann.keyboard.up('5');
  const many = await kernels(bo, 'them').count();
  check('a held key gives a handful, on both', many >= 4 && many <= 12 && (await kernels(ann, 'me').count()) >= 4, many);
  await sleep(500);
  const places = (page) => page.evaluate(() => [...document.querySelectorAll('.kernel')].map((k) => { const r = k.getBoundingClientRect(); return [k.dataset.from, Math.round(r.left), Math.round(r.right)]; }));
  const apart = (list) => list.length > 0 && list.every(([from, left, right]) => (from === 'me' ? left >= 0 && right < 1440 / 3 : left > (1440 * 2) / 3 && right <= 1440));
  const [mine, theirs] = [await places(ann), await places(bo)];
  check('one’s own stay on the left, the other’s on the right', apart(mine) && mine.some(([f]) => f === 'me') && apart(theirs) && theirs.some(([f]) => f === 'them'), [mine, theirs]);
  check('under the subtitles and the controls', await bo.evaluate(() => Number(getComputedStyle(document.querySelector('.popcorn')).zIndex) < 10));
  check('the picture has not moved', before.join() === [await box(ann), await box(bo)].join(), before);
  await shot(bo, 'react-1-popcorn');
  check('and they are gone by themselves', await until(async () => (await ann.locator('.kernel').count()) + (await bo.locator('.kernel').count()) === 0, 5000));

  await ann.mouse.move(700, 500);
  await ann.getByRole('button', { name: 'React (1 to 6)' }).click();
  const six = ann.locator('.react__six button');
  check('the button has all six', (await six.count()) === 6);
  await clean(ann, 'the six');
  await six.nth(1).click();
  await six.nth(5).click();
  check('a click sends one', await until(async () => (await kernels(bo, 'them').count()) === 2, 2000), await kernels(bo, 'them').allInnerTexts());
  await shot(ann, 'react-2-six');
  await ann.keyboard.press(' ');
  check('Space is still the movie’s', await until(async () => !(await sync(bo))?.playing, 4000));
  await ann.keyboard.press(' ');
  await ann.mouse.click(700, 400);
  check('a click beside them closes them', await until(async () => (await six.count()) === 0, 1000));
  await ann.keyboard.press('t');
  await ann.keyboard.type('at 5');
  await bo.keyboard.press('2');
  await until(async () => (await kernels(ann, 'them').count()) > 0, 2000);
  await shot(ann, 'react-3-chat');
  const beside = await ann.evaluate(() => { const c = document.querySelector('.layer-chat form').getBoundingClientRect(); return [...document.querySelectorAll('.kernel[data-from="them"]')].map((k) => [Math.round(k.offsetLeft + k.offsetWidth), Math.round(c.left)]); });
  check('with the chat open the other’s come from beside it', beside.length > 0 && beside.every(([k, c]) => k <= c), beside);
  check('while writing, numbers are text', (await ann.locator('.layer-chat input').inputValue()) === 'at 5' && (await kernels(bo, 'them').count()) <= 2);
}

async function subtitles() {
  const { ann, bo } = await watching({ bare: true });
  const cues = (words) => `1\n00:00:00,000 --> 00:20:00,000\n${words}\n`;
  const srt = (name, words = name) => ({ name, mimeType: 'text/plain', buffer: Buffer.from(cues(words)) });
  const line = (p) => p.locator('.subtitle').innerText({ timeout: 200 }).catch(() => '');
  const shows = (p, words, ms = 8000) => until(async () => (await line(p)) === words, ms);
  const open = (p) => p.locator('[data-timing="open"]').evaluate((b) => b.click());
  const names = (p) => p.locator('.subs-file').allInnerTexts();
  const inUse = (p) => p.locator('.subs-file[aria-pressed="true"]').allInnerTexts();
  /** Presses the button that opens the file window, and answers it. */
  const add = async (p, files, { press = (b) => b.click(), meanwhile } = {}) => {
    const chooser = p.waitForEvent('filechooser');
    await press(p.locator('.subs-files__add'));
    const window_ = await chooser;
    await meanwhile?.();
    await window_.setFiles(files);
  };
  const drop = (p, files) => p.evaluate((list) => {
    const data = new DataTransfer();
    for (const [name, words] of list) data.items.add(new File([words], name));
    const at = (type) => document.querySelector('.player').dispatchEvent(new DragEvent(type, { dataTransfer: data, bubbles: true, cancelable: true }));
    at('dragover');
    return new Promise((done) => setTimeout(() => {
      const said = document.querySelector('.player .drop-over')?.textContent ?? '';
      at('drop');
      done(said);
    }, 200));
  }, files);

  check('no subtitles: nothing on the picture', (await line(ann)) === '');
  await ann.keyboard.press('c'); // off on this laptop
  await bo.keyboard.press('c');
  await ann.locator('[data-timing="open"]').focus();
  await ann.keyboard.press('Enter');
  check('without subtitles the bar offers to add some', (await ann.locator('.timing-row').innerText()).includes('No subtitles yet') && (await ann.locator('.subs-files__add').innerText()) === 'Add subtitles (.srt)');
  await shot(ann, 'S1-none');

  // Full screen: Chrome leaves it for the file window, then it comes back.
  await ann.evaluate(() => document.querySelector('.player').requestFullscreen().catch(() => {}));
  await until(() => full(ann), 3000);
  await ann.locator('.subs-files__add').focus();
  await add(ann, [srt('The.Quiet.Orchard.2019.en.srt', 'We should have left')], {
    press: () => ann.keyboard.press('Enter'),
    meanwhile: async () => {
      check('the movie goes on while a file is chosen', (await moving(ann, true, 1000)) && (await moving(bo, true, 1000)));
      await sleep(3500);
      check('and the bar stays', await controlsShown(ann));
      await ann.evaluate(() => document.exitFullscreen());
      await until(async () => !(await full(ann)), 2000);
    },
  });
  check('added during the movie: at once here, turned on', await shows(ann, 'We should have left'), await line(ann));
  check('full screen again', await until(() => full(ann), 3000));
  check('the focus still on the button', (await focusIs(ann, 'Add another (.srt)')) === true, await focus(ann));
  check('the other’s own switch stays off', (await is(bo, (s) => s.subs.file?.ready, 8000)) && (await line(bo)) === '');
  await bo.keyboard.press('c');
  check('and turned on there, the same line', await shows(bo, 'We should have left'));
  check('the other hears who added them', await until(async () => (await night(bo)).subs.file.from === 'peer', 2000));

  // Another one from the other laptop, while paused.
  await ann.keyboard.press(']');
  await is(bo, (s) => s.subs.offsetMs === 100, 4000);
  await bo.evaluate(() => window.popcornSync && document.querySelector('.player').focus());
  await bo.keyboard.press(' ');
  await plays(ann, false);
  await open(bo);
  await add(bo, [srt('The.Quiet.Orchard.2019.hi.srt', 'Hume nikal jaana tha')]);
  check('changed by the other, while paused: both see the new line at once', (await shows(bo, 'Hume nikal jaana tha')) && (await shows(ann, 'Hume nikal jaana tha')), [await line(ann), await line(bo)]);
  check('with a note', await note(ann, 'Bo changed subtitles: Hindi'), await ann.locator('.layer-notes').innerText());
  check('both list both, the one in use marked', (await until(async () => (await names(ann)).join() === 'Hindi,English', 3000)) && (await names(bo)).join() === 'Hindi,English' && (await inUse(ann)).join() === 'Hindi' && (await ann.locator('.subs-file[aria-pressed="true"] .icon').count()) === 1, [await names(ann), await names(bo)]);
  check('its timing starts at zero', (await night(ann)).subs.offsetMs === 0);
  await ann.locator('.subs-file', { hasText: 'English' }).click();
  check('one press goes back, for both, with the timing it had', (await shows(ann, 'We should have left')) && (await shows(bo, 'We should have left')) && (await is(bo, (s) => s.subs.offsetMs === 100, 3000)));

  // What cannot be used is said, and changes nothing.
  for (const [files, words, what] of [
    [[{ name: 'x.srt', mimeType: 'text/plain', buffer: Buffer.alloc(0) }], null, 'an empty file'],
    [[srt('x.vtt')], 'Only .srt files work as subtitles.', 'another kind'],
    [[{ name: 'x.srt', mimeType: 'text/plain', buffer: Buffer.alloc(6 * 1024 * 1024, 65) }], null, 'a file far too big'],
  ]) {
    await add(ann, files);
    const said = await until(async () => { const s = await ann.locator('.subs-files [role=alert]').innerText({ timeout: 200 }); return words ? s === words : s.length > 10; }, 4000);
    check(`${what}: said in the bar, and the ones in use stay`, said && (await line(ann)) === 'We should have left' && (await line(bo)) === 'We should have left', await ann.locator('.subs-files').innerText());
  }
  await shot(ann, 'S3-bad');
  await ann.locator('[data-timing="back"]').click();
  check('gone when the bar closes', (await night(ann)).subs.problem === null && (await ann.locator('.timing-row').count()) === 0);

  // Dropped on the movie.
  const said = await drop(ann, [['x.fr.srt', cues('Il fallait partir')], ['x.en.srt', cues('We had to leave')], ['x.txt', 'no']]);
  check('dragged over the movie it says what a drop does', said.toLowerCase() === 'drop subtitles to use them', said);
  check('several dropped: the one in the language of before', (await shows(ann, 'We had to leave')) && (await shows(bo, 'We had to leave')), await line(ann));
  await drop(ann, [['holiday.mkv', 'junk']]);
  check('a movie dropped on the movie: a line, and nothing changes', (await says(ann, 'Only .srt files work as subtitles.', 3000)) && (await line(ann)) === 'We had to leave' && (await ann.locator('.state-card').count()) === 0);
  check('and the line goes', await until(async () => !(await text(ann)).includes('only .srt files'), 10_000));

  // The bar with all of them, in windows of all sizes.
  await open(ann);
  await add(ann, [srt('The.Quiet.Orchard.2019.2160p.WEB-DL.Forced.Commentary.srt', 'Forced')]);
  await shows(ann, 'Forced');
  await add(ann, [srt('The.Quiet.Orchard.2019.2160p.WEB-DL.Directors.Notes.srt', 'We should have left before the frost came down over the whole orchard,\nand I kept the lantern lit for you')]);
  check('five at most', await until(async () => (await names(ann)).length === 5, 4000), await names(ann));
  await sleep(500);
  await shot(ann, 'S2-five');
  if (await full(ann)) await ann.evaluate(() => document.exitFullscreen());
  for (const [w, h] of [[1536, 680], [1100, 620], [1024, 640], [760, 480], [2560, 1080]]) {
    await ann.setViewportSize({ width: w, height: h });
    await sleep(500);
    const wrong = await ann.evaluate(() => {
      const bar = document.querySelector('.controls').getBoundingClientRect();
      const lines = document.querySelector('.subtitle').getBoundingClientRect();
      const out = [...document.querySelectorAll('.subs-files button, .timing-row button')].map((b) => [b.textContent || b.getAttribute('aria-label'), b.getBoundingClientRect()])
        .filter(([, r]) => r.width > 0 && (r.left < 0 || r.right > innerWidth || r.bottom > innerHeight || r.width < 30)).map(([n]) => n);
      if (lines.bottom > bar.top) out.push(`subtitles ${Math.round(lines.bottom - bar.top)} px under the bar`);
      const ups = [...document.querySelectorAll('.timing-row button')].map((b) => b.getBoundingClientRect()).map((r) => r.top + r.height / 2);
      if (innerWidth > 800 && Math.max(...ups) - Math.min(...ups) > 10) out.push('the row broke in two');
      return out;
    });
    check(`the whole bar in reach at ${w}x${h}, clear of the subtitles`, wrong.length === 0, wrong);
    if (shots) await ann.screenshot({ path: path.join(shots, `S2-five-${w}x${h}.png`) });
  }
  await ann.setViewportSize({ width: 1280, height: 720 });

  // Settings have the same list; removed there, they are still a press away.
  await ann.keyboard.press('Escape');
  await ann.keyboard.press('s');
  await ann.getByRole('tab', { name: 'Subtitles' }).click();
  check('Settings list them too', (await ann.locator('.panel .file-row').count()) === 5);
  await sleep(500);
  if (shots) await ann.screenshot({ path: path.join(shots, 'S4-settings.png') });
  await ann.locator('.panel').getByRole('button', { name: 'Remove' }).click();
  check('removed for both', (await shows(ann, '')) && (await shows(bo, '')));
  await ann.locator('.panel').getByRole('button', { name: /^Use .*\.hi\.srt$/ }).click();
  check('and one of the others used', (await shows(ann, 'Hume nikal jaana tha')) && (await shows(bo, 'Hume nikal jaana tha')));
}

async function main() {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use; stop that server or pick another E2E_PORT`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok, 30_000))) throw new Error('vite preview did not come up');
  const all = { keyboard, zones, exits, chatting, scrolling, reacting, drops, subtitles };
  // Seven pairs at once would be too many: the scrolling waits for the reactions.
  const parts = await Promise.allSettled((only ? [all[only]] : [keyboard, zones, exits, chatting, () => reacting().finally(scrolling), drops, subtitles]).map((f) => f()));
  for (const p of parts) if (p.status === 'rejected') check('a part ran to the end', false, p.reason?.message?.split('\n').slice(0, 4).join(' | '));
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
