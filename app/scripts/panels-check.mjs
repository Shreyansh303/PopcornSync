// Chat history and settings (?ui=1) in headless Chrome, two people with separate profiles, by keyboard:
// opening and closing with the focus, every setting kept over a reload and in use, a new name and
// subtitles seen by the other, delete for both (also while the other is away), the room key never shown
// or logged before "Show", and the history after "Make a new room" (also when the link goes to someone
// else). No movie and no real microphone or speakers: Chrome's fake devices, synthetic MKVs and
// stand-in players. Independent parts, each with its own Chrome and room, run side by side.
// Run after `npm run build`; needs playwright-core. About a minute. SHOTS=<folder> also writes pictures
// at 1440x900, 1280x720 and 200% zoom.
import { letIn } from './let-in.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { formatKey } from '../src/ui/key.ts';
import { buildSyntheticMkv } from '../src/test/synthMkv.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4207);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1`;
const shots = process.env.SHOTS;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let server;
const browsers = [];
const errors = [];
const keys = new Set();
/** Everything the pages sent or printed, to look for keys in. */
const outward = [];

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
const text = (page) => page.locator('body').innerText().then((s) => s.replace(/\s+/g, ' ').toLowerCase());
const says = (page, words, ms) => until(async () => (await text(page)).includes(words.toLowerCase()), ms);
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const is = (page, test, ms) => until(async () => test(await night(page)), ms);
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('popcornsync.room') ?? 'null'));
const panel = (page) => page.locator('aside.panel');
const panelTitle = (page) => page.evaluate(() => document.getElementById('panel-h')?.textContent ?? '');

/** What the focused control is called. */
const focused = (page) => page.evaluate(() => {
  const e = document.activeElement;
  return !e || e === document.body ? '' : (e.getAttribute('aria-label') || document.getElementById(e.getAttribute('aria-labelledby'))?.textContent || e.labels?.[0]?.textContent || e.textContent || '').trim();
});
/** Tab until the control with this name has the focus. */
async function tabTo(page, name) {
  const seen = [];
  for (let i = 0; i < 60; i++) {
    const at = await focused(page);
    if (at === name) return true;
    seen.push(at);
    await page.keyboard.press('Tab');
  }
  console.log(`     tabbed over: ${[...new Set(seen)].join(' | ')}`);
  return false;
}
async function press(page, name, key = 'Enter') {
  if (!(await tabTo(page, name))) throw new Error(`no "${name}" by keyboard`);
  await page.keyboard.press(key);
}
/** Opens Settings on a tab, by keyboard. */
async function settings(page, tab) {
  if ((await panelTitle(page)) !== 'Settings') await page.keyboard.press('s');
  const tabs = ['You and sound', 'Subtitles', 'Storage', 'Room and chat'];
  const now = await page.locator('[role=tab][aria-selected=true]').innerText();
  await press(page, (await page.locator('[role=tab][aria-selected=true]').textContent()).trim(), 'Shift');
  const steps = tabs.findIndex((t) => t.toLowerCase() === tab.toLowerCase()) - tabs.findIndex((t) => t.toLowerCase() === now.trim().toLowerCase());
  for (let i = 0; i < Math.abs(steps); i++) await page.keyboard.press(steps > 0 ? 'ArrowRight' : 'ArrowLeft');
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'panels-check-'));
const file = (name, bytes) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return p;
};
const film = file('The.Quiet.Orchard.2019.2160p.mkv', buildSyntheticMkv(6));
const srt = file('Evening.en.srt', '1\n00:00:01,000 --> 00:00:02,000\nHello\n');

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

async function laptop(browser, who, options = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, ...options });
  await context.addInitScript(letIn);
  await context.grantPermissions(['clipboard-read', 'clipboard-write', 'microphone'], { origin: new URL(base).origin }).catch(() => {});
  await context.addInitScript(videoSupport);
  await context.addInitScript(() => (window.popcornStandIn = { speed: 10e6 }));
  context.on('request', (r) => outward.push(`request ${r.url()} ${r.postData() ?? ''}`));
  context.on('page', (page) => {
    // From the start: asked for only at the press, a slow machine opens the window before anyone listens.
    page.on('filechooser', () => {});
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => {
      outward.push(`${who} console ${m.text()}`);
      // A public relay that refuses (rate limit, outage) is not the panels' fault: the others carry the room.
      if (m.type() === 'error' && !m.location()?.url?.endsWith('favicon.ico') && !/^WebSocket connection to 'wss:/.test(m.text())) errors.push(`${who} console: ${m.text()}`);
    });
    page.on('websocket', (ws) => {
      outward.push(`socket ${ws.url()}`);
      ws.on('framesent', (f) => outward.push(`frame ${String(f.payload)}`));
    });
  });
  return context.newPage();
}

/** Ann makes a room by keyboard, Bo joins it; both in the lobby and linked. */
async function room(options) {
  const browser = await chrome();
  const ann = await laptop(browser, 'Ann', options);
  const bo = await laptop(browser, 'Bo', options);
  await ann.goto(app);
  await ann.locator('[data-make]').first().click();
  await ann.locator('#setup-you').waitFor();
  await ann.keyboard.type('Ann');
  await ann.keyboard.press('Tab');
  await ann.keyboard.type('Bo');
  await ann.keyboard.press('Enter');
  const link = await ann.locator('#invite-link').inputValue({ timeout: 20_000 });
  keys.add((await saved(ann)).key);
  await bo.goto(link);
  await bo.locator('#invite-name').waitFor({ timeout: 20_000 });
  await bo.keyboard.press('Enter');
  await until(async () => (await night(ann))?.synced, 40_000);
  if (!(await ann.locator('.lobby').count())) await press(ann, 'To the lobby');
  if (!(await is(ann, (s) => s.synced, 40_000)) || !(await is(bo, (s) => s.synced, 40_000))) throw new Error('the two never linked');
  return { browser, ann, bo, link };
}

/** Sends from the history panel, which it opens if need be. */
async function say(page, words) {
  if ((await panelTitle(page)) !== 'Chat') await page.keyboard.press('h');
  await page.keyboard.press('t');
  await page.keyboard.type(words);
  await page.keyboard.press('Enter');
  await page.keyboard.press('Escape'); // leaves the field
}
const messages = (page) => page.evaluate(() => window.popcornChat.messages().map((m) => m.text));
const has = (page, list, ms) => until(async () => JSON.stringify(await messages(page)) === JSON.stringify(list), ms);

/** Nothing under the panel: the screen ends where it starts. */
const pushed = (page) => page.evaluate(() => {
  const a = document.querySelector('aside.panel').getBoundingClientRect();
  const s = document.querySelector('.screen').getBoundingClientRect();
  return s.right <= a.left + 1 && Math.round(a.right) === innerWidth;
});

async function keyboard() {
  const { ann, bo } = await room();
  for (const p of [ann, bo]) check('the headphones tip is on both lobbies', await says(p, 'Best with headphones on', 3000));
  check('the lobby bar has no "new room" any more', (await ann.getByRole('button', { name: 'Make a new room' }).count()) === 0);
  await press(ann, 'Chat history (H)');
  check('a button opens its panel, and the focus goes in', (await panelTitle(ann)) === 'Chat' && (await focused(ann)) === 'Close chat history (Esc)', await focused(ann));
  check('the panel pushes the lobby aside', await until(() => pushed(ann), 3000));
  check('an empty history says how to start', await says(ann, 'No messages yet', 3000));
  await ann.keyboard.press('Escape');
  check('Esc closes it, and the focus returns to the button', (await panel(ann).count()) === 0 && (await focused(ann)) === 'Chat history (H)', await focused(ann));
  await ann.keyboard.press('s');
  check('S opens settings', (await panelTitle(ann)) === 'Settings' && (await focused(ann)) === 'Close settings (Esc)', await focused(ann));
  await ann.keyboard.press('h');
  check('H switches to the history', (await panelTitle(ann)) === 'Chat');
  await ann.keyboard.press('h');
  check('H again closes, back to where it was opened from', (await panel(ann).count()) === 0 && (await focused(ann)) === 'Chat history (H)', await focused(ann));
  await ann.keyboard.press('h');
  await ann.keyboard.press('t');
  check('T goes to the history’s box', (await focused(ann)) === 'Message to Bo', await focused(ann));
  await ann.keyboard.type('hs');
  check('letters typed there are letters', (await panelTitle(ann)) === 'Chat' && (await ann.locator('[data-history-input]').inputValue()) === 'hs');
  await ann.keyboard.type(' :fir');
  check('the history’s box has emojis by name too', (await ann.locator('.panel .emoji-line li').count()) > 1);
  if (shots) await ann.screenshot({ path: path.join(shots, 'emojis-history.png') });
  await ann.keyboard.press('Escape');
  check('Esc takes them away first', (await ann.locator('.emoji-line').count()) === 0 && (await focused(ann)) === 'Message to Bo', await focused(ann));
  await ann.keyboard.press('Escape');
  check('Esc leaves the field first', (await panelTitle(ann)) === 'Chat' && (await focused(ann)) === 'Close chat history (Esc)', await focused(ann));
  await ann.keyboard.press('Escape');
  check('and then closes', (await panel(ann).count()) === 0);
  // The lobby's chat box and a panel: Esc takes the box first.
  await ann.keyboard.press('t');
  await ann.keyboard.press('Tab');
  await ann.keyboard.press('Tab');
  await ann.evaluate(() => document.activeElement.blur());
  await ann.keyboard.press('s');
  await ann.keyboard.press('Escape');
  check('Esc closes the chat box before the panel', (await ann.locator('.lobby-chat form').count()) === 0 && (await panelTitle(ann)) === 'Settings');
  await ann.keyboard.press('Escape');
  check('the next one closes the panel', (await panel(ann).count()) === 0);
}

async function kept() {
  const { ann, bo } = await room();
  await ann.locator('.movie-input').setInputFiles([film]);
  await is(bo, (s) => s.movie && s.canPlay.you === true);
  await settings(ann, 'You and sound');
  check('the microphone is on, with a level', await until(async () => Number(await ann.locator('.meter').getAttribute('data-level')) > 0));
  // Reached with Tab, chosen without the arrows: on a Mac those open the list instead of changing it.
  await tabTo(ann, 'Microphone');
  await ann.locator('#set-mic').selectOption({ index: 2 });
  const mic = await ann.locator('#set-mic').inputValue();
  check('another microphone can be chosen and is in use', Boolean(mic) && (await until(() => ann.evaluate((id) => window.popcornVoice.stats().micDevice === id, mic))), mic);
  await tabTo(ann, 'Sound comes out of');
  await ann.locator('#set-out').selectOption({ index: 2 });
  const out = await ann.locator('#set-out').inputValue();
  check('an output can be chosen', Boolean(out) && (await until(() => ann.evaluate((id) => window.popcornVoice.stats().output.sink === id, out))), out);
  await tabTo(ann, 'Movie volume');
  for (let i = 0; i < 6; i++) await ann.keyboard.press('ArrowLeft');
  await tabTo(ann, 'Bo’s voice');
  for (let i = 0; i < 4; i++) await ann.keyboard.press('ArrowLeft');
  check('both volumes are set', await until(() => ann.evaluate(() => { const v = window.popcornVoice.stats().volumes; return v.movie === 0.7 && v.voice === 0.8; })), await ann.evaluate(() => window.popcornVoice.stats().volumes));

  await settings(ann, 'Subtitles');
  const chooser = ann.waitForEvent('filechooser');
  await press(ann, 'Add a subtitles file (.srt)');
  await (await chooser).setFiles([srt]);
  check('a subtitles file is added', await says(ann, 'Evening.en.srt'));
  await press(ann, 'Show subtitles later, ]');
  await ann.keyboard.press('Enter');
  await settings(bo, 'Subtitles');
  check('the other has the file and the timing', (await says(bo, 'Evening.en.srt')) && (await says(bo, '+0.2 s')));
  await press(bo, 'Show subtitles earlier, [');
  check('and can change the timing for both', await says(ann, '+0.1 s'));
  await press(ann, 'Bigger subtitles, just for you');
  check('the size goes up a step', await says(ann, '110%', 3000));
  await press(ann, 'Dark box behind subtitles', 'Space');
  await settings(ann, 'Storage');
  await tabTo(ann, 'Space for the movie while streaming');
  await ann.locator('#set-space').selectOption('2');
  check('disk use is said', await says(ann, 'PopcornSync is using', 5000));

  await settings(ann, 'You and sound');
  await tabTo(ann, 'Your name');
  await ann.keyboard.press('ControlOrMeta+a');
  await ann.keyboard.type('Annie');
  check('a new name that costs something says so first', await says(ann, 'you’ll need to choose the movie again', 3000));
  await ann.keyboard.press('Enter');
  check('the other sees the new name', await says(bo, 'Annie', 40_000));
  check('the panel stays open over it', (await panelTitle(ann)) === 'Settings');
  await is(ann, (s) => s.synced, 40_000);

  await ann.reload();
  await is(ann, (s) => s?.synced, 40_000);
  await settings(ann, 'You and sound');
  check('after a reload: name', (await ann.locator('#set-name').inputValue()) === 'Annie');
  check('after a reload: microphone, chosen and in use', (await until(async () => (await ann.locator('#set-mic').inputValue()) === mic)) && (await until(() => ann.evaluate((id) => window.popcornVoice.stats().micDevice === id, mic))));
  check('after a reload: output, chosen and in use', (await until(async () => (await ann.locator('#set-out').inputValue()) === out)) && (await ann.evaluate((id) => window.popcornVoice.stats().output.sink === id, out)));
  check('after a reload: volumes', (await ann.locator('#set-movie-volume').inputValue()) === '70' && (await ann.locator('#set-voice-volume').inputValue()) === '80');
  await settings(ann, 'Subtitles');
  check('after a reload: size and dark box', (await says(ann, '110%', 3000)) && (await ann.getByRole('switch').getAttribute('aria-checked')) === 'true');
  check('after a reload: the shared timing comes back from the other', await says(ann, '+0.1 s'));
  await press(ann, 'Remove');
  check('removed for both', (await says(bo, 'Add a subtitles file')) && (await says(ann, 'Add a subtitles file')));
  await settings(ann, 'Storage');
  check('after a reload: space', (await ann.locator('#set-space').inputValue()) === '2');

  // The volume reaches the movie itself.
  await ann.keyboard.press('Escape');
  await ann.locator('.movie-input').setInputFiles([film]);
  await is(bo, (s) => s.movie && s.canPlay.you === true && s.synced, 40_000);
  await bo.keyboard.press('Escape');
  await bo.keyboard.press('Escape');
  await bo.keyboard.press('r');
  await is(ann, (s) => s.start.allowed);
  await ann.evaluate(() => document.activeElement?.blur());
  await ann.keyboard.press('Enter');
  check('the movie gets the volume chosen', await until(() => ann.evaluate(() => document.querySelector('.player__video > *')?.volume === 0.7), 30_000));
}

async function chat() {
  const { ann, bo } = await room();
  await ann.locator('.movie-input').setInputFiles([film]);
  await is(bo, (s) => s.movie);
  await say(ann, 'popcorn ready');
  await say(bo, 'headphones on');
  check('messages reach both histories', (await has(ann, ['popcorn ready', 'headphones on'])) && (await has(bo, ['popcorn ready', 'headphones on'])));
  const day = `${new Intl.DateTimeFormat('en-GB', { weekday: 'long' }).format()} ${new Date().getDate()} ${new Intl.DateTimeFormat('en-GB', { month: 'long' }).format()}, The Quiet Orchard`;
  check('under a heading with weekday, date and movie', await says(ann, day, 3000), await ann.locator('.msg-day').allInnerTexts());

  await settings(bo, 'Room and chat');
  check('the count is said', await says(bo, '2 messages', 3000));
  await press(bo, 'Delete chat history');
  check('asks first, on the safe choice', (await focused(bo)) === 'Keep them' && (await says(bo, 'Delete all 2 messages?', 2000)), await focused(bo));
  await bo.keyboard.press('Escape');
  check('Esc keeps them, with the panel still open', (await bo.getByRole('alertdialog').count()) === 0 && (await panelTitle(bo)) === 'Settings' && (await messages(bo)).length === 2);
  await press(bo, 'Delete chat history');
  await press(bo, 'Delete for both');
  check('deleted on both', (await has(bo, [])) && (await has(ann, [])));
  check('the other is told', await says(ann, 'Bo deleted the chat history', 5000));

  await say(ann, 'one more');
  await has(bo, ['one more']);
  const context = bo.context();
  await bo.close();
  await settings(ann, 'Room and chat');
  await press(ann, 'Delete chat history');
  await press(ann, 'Delete for both');
  check('deleted here while the other is away', await has(ann, []));
  const back = await context.newPage();
  await back.goto(app);
  await back.locator('.door__go').first().click(); // in through the door
  await is(back, (s) => s?.synced, 40_000);
  await sleep(1000);
  check('and there when they come back', (await has(back, [])) && (await has(ann, [])), await messages(back));
}

const databases = (page) => page.evaluate(async () => (await indexedDB.databases()).map((d) => d.name).filter((n) => n.startsWith('popcornsync-chat-')));

async function rooms() {
  const { browser, ann, bo, link } = await room();
  await say(ann, 'from the first room');
  await say(bo, 'me too');
  const both = ['from the first room', 'me too'];
  await has(ann, both);
  await has(bo, both);
  const [oldAnn, oldBo] = [await databases(ann), await databases(bo)];

  await settings(ann, 'Room and chat');
  const key = (await saved(ann)).key;
  const written = async (k) => {
    const html = (await ann.content()).toUpperCase();
    return html.includes(k) || html.includes(formatKey(k));
  };
  check('the key is not on the page before "Show"', !(await written(key)));
  await press(ann, 'Copy invite link');
  check('the invite link is copied without being shown', (await until(async () => (await ann.evaluate(() => navigator.clipboard.readText())) === link, 3000)) && !(await written(key)));
  await press(ann, 'Show the room key');
  check('"Show" shows the key', await says(ann, formatKey(key), 2000));
  await ann.keyboard.press('Enter');
  check('"Hide" hides it', !(await written(key)));

  await press(ann, 'Get a new link');
  check('asks first, on the safe choice', (await focused(ann)) === 'Keep this link', await focused(ann));
  await press(ann, 'Get a new link');
  await ann.locator('#invite-link').waitFor();
  const next = await ann.locator('#invite-link').inputValue();
  const newKey = (await saved(ann)).key;
  keys.add(newKey);
  check('the new link has a new key and not the old one', newKey !== key && next.includes(newKey) && !next.includes(key));
  await bo.evaluate((hash) => (location.hash = hash), next.slice(next.indexOf('#')));
  await bo.locator('#invite-name').waitFor();
  await bo.keyboard.press('Enter');
  await is(bo, (s) => s?.synced, 40_000);
  await press(ann, 'To the lobby');
  await is(ann, (s) => s?.synced, 40_000);
  check('the history is in the new room on both', (await has(ann, both)) && (await has(bo, both)), [await messages(ann), await messages(bo)]);
  check('moved, not copied', await until(async () => !(await databases(ann)).includes(oldAnn[0]) && !(await databases(bo)).includes(oldBo[0])), [oldAnn, await databases(ann)]);
  await say(bo, 'in the new room');
  check('and carries on', await has(ann, [...both, 'in the new room']));

  // Another new link, and it goes to someone who never had a room with Ann.
  await settings(ann, 'Room and chat');
  await press(ann, 'Get a new link');
  await press(ann, 'Get a new link');
  await ann.locator('#invite-link').waitFor();
  const third = await ann.locator('#invite-link').inputValue();
  keys.add((await saved(ann)).key);
  await bo.close();
  const cy = await laptop(browser, 'Cy');
  await cy.goto(third);
  await cy.locator('#invite-name').waitFor();
  await cy.keyboard.press('ControlOrMeta+a');
  await cy.keyboard.type('Cy');
  await cy.keyboard.press('Enter');
  await is(cy, (s) => s?.synced, 40_000);
  await press(ann, 'To the lobby');
  await is(ann, (s) => s?.synced, 40_000);
  await say(cy, 'hello, who is this');
  await has(ann, ['hello, who is this']);
  await sleep(1500);
  check('someone else gets none of the history', await has(cy, ['hello, who is this']), await messages(cy));
  check('and it is not shown mixed in with theirs', await has(ann, ['hello, who is this']), await messages(ann));
  await ann.keyboard.press('h');
  check('which is said', await says(ann, 'Messages from your earlier room are kept here', 3000));
}

async function pictures() {
  for (const [label, options] of [['1440', { viewport: { width: 1440, height: 900 } }], ['1280', { viewport: { width: 1280, height: 720 } }], ['zoom200', { viewport: { width: 720, height: 450 }, deviceScaleFactor: 2 }]]) {
    const { ann, bo, browser } = await room(options);
    const shot = async (name) => {
      await sleep(600); // the panel slides in
      await ann.screenshot({ path: path.join(shots, `${name}-${label}.png`) });
    };
    const close = async () => {
      if (await panel(ann).count()) await panel(ann).locator('.panel__close').click();
    };
    await ann.locator('.movie-input').setInputFiles([film, srt]);
    await is(bo, (s) => s.movie);
    await shot('lobby');
    if (label !== 'zoom200') {
      const box = await ann.getByRole('button', { name: 'Start the movie' }).boundingBox();
      check(`${label}: "Start the movie" is on screen`, box !== null && box.y + box.height <= options.viewport.height, box);
    }
    await ann.keyboard.press('h');
    await shot('E2');
    for (const [p, words] of [[bo, 'popcorn ready, start whenever'], [ann, 'headphones on, go'], [bo, 'wait who’s the man with the ladder'], [ann, 'her uncle. keep watching'], [bo, 'ok you were right. is that the same orchard from the start?']]) await say(p, words);
    await sleep(1000);
    await shot('E1');
    await close();
    await ann.keyboard.press('s');
    for (const [name, tab] of [['E3', 'You and sound'], ['E4', 'Subtitles'], ['E5', 'Storage'], ['E6', 'Room and chat']]) {
      await ann.getByRole('tab', { name: tab }).click();
      await shot(name);
      // The rest of a tab that doesn't fit.
      if (await ann.evaluate(() => { const b = document.getElementById('tabpanel'); if (b.scrollHeight <= b.clientHeight + 1) return false; b.scrollTop = b.scrollHeight; return true; })) await shot(`${name}-end`);
    }
    await ann.getByRole('button', { name: 'Make a new room' }).click();
    await shot('E7');
    await ann.keyboard.press('Escape');
    await ann.getByRole('button', { name: 'Delete chat history' }).click();
    await shot('E8');
    check(`${label}: nothing is cut off sideways`, await ann.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
    await browser.close();
  }
  // The mockups, for the comparison.
  const browser = await chrome();
  const page = await (await browser.newContext({ viewport: { width: 1600, height: 1000 } })).newPage();
  await page.goto(new URL('../../docs/design/mockups/panels.html', import.meta.url).href);
  await page.locator('#toggle-size').click();
  for (let i = 1; i <= 8; i++) await page.locator(`#E${i} .frame`).screenshot({ path: path.join(shots, `E${i}-mockup.png`) });
}

async function main() {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use; stop that server or pick another E2E_PORT`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok, 30_000))) throw new Error('vite preview did not come up');
  if (shots) fs.mkdirSync(shots, { recursive: true });
  const parts = await Promise.allSettled(shots ? [pictures()] : [keyboard(), kept(), chat(), rooms()]);
  for (const p of parts) if (p.status === 'rejected') check('a part ran to the end', false, p.reason?.message?.split('\n').slice(0, 3).join(' | '));
  const leaks = outward.filter((line) => [...keys].some((k) => line.toUpperCase().includes(k) || line.toUpperCase().includes(formatKey(k))));
  check(`no key in any request, socket message or console line (${outward.length} looked at)`, outward.length > 0 && leaks.length === 0, leaks.slice(0, 3).map((l) => l.slice(0, 60)));
  check('no page or console errors', errors.length === 0, errors);
}

async function stop() {
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void stop().then(() => process.exit(130)));

const started = Date.now();
try {
  await main();
} catch (e) {
  check('the check ran', false, e.message);
} finally {
  await stop();
}
console.log(`\n${failed ? `FAIL: ${failed} check(s)` : 'PASS'} in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed ? 1 : 0);
