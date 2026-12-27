// The movie night (?ui=1) in headless Chrome, two people with separate profiles: choosing a movie and
// what the lobby says about it, readiness, "Choose something yourself" both ways, both pressing Start, the
// failure cards, a slow link, nobody online, and reloads, in the lobby and while watching. No movie:
// the files are small synthetic MKVs, checked for real, and the players are stand-ins that only keep
// time (src/ui/night/standin.ts). Independent parts, each with its own Chrome and room, run side by
// side. Run after `npm run build`; needs playwright-core. About a minute.
// `node scripts/night-check.mjs bar` runs one part.
import { letIn } from './let-in.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildSyntheticMkv } from '../src/test/synthMkv.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4203);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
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

// Without regard to case: innerText is in capitals where the design shows capitals.
const text = (page) => page.locator('body').innerText().then((s) => s.replace(/\s+/g, ' ').toLowerCase());
const says = (page, words, ms) => until(async () => (await text(page)).includes(words.toLowerCase()), ms);
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const is = (page, test, ms) => until(async () => test(await night(page)), ms);
/** SHOTS=<folder>: a few pictures of the lobby. */
const pic = async (page, name) => {
  if (!process.env.SHOTS) return;
  await page.setViewportSize({ width: 1536, height: 680 });
  await page.waitForTimeout(500);
  await page.screenshot({ path: `${process.env.SHOTS}/night-${name}.png` });
};
const button = (page, name) => page.getByRole('button', { name, exact: true });
const enabled = (page, name) => button(page, name).isEnabled({ timeout: 500 });

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'night-check-'));
const file = (name, bytes) => {
  const p = path.join(dir, name);
  fs.writeFileSync(p, bytes);
  return p;
};
const mkv = buildSyntheticMkv(6);
const films = {
  one: file('The.Long.Road.2019.2160p.mkv', mkv),
  two: file('Second.Film.mkv', buildSyntheticMkv(7)),
  subs: file('The.Long.Road.2019.2160p.en.srt', '1\n00:00:01,000 --> 00:00:02,000\nHello\n'),
  disc: file('Holiday.iso', Buffer.from('a disc, which is not a video file')),
  broken: file('Half.Downloaded.mkv', mkv.subarray(0, 100)),
};

/** Headless Chrome may have no HEVC decoder, so what it says about 4K HDR is decided by the check. */
function videoSupport(playable) {
  const real = window.MediaSource?.isTypeSupported.bind(window.MediaSource);
  if (real) window.MediaSource.isTypeSupported = (type) => (/hvc1|hev1|mp4a/.test(type) ? playable : real(type));
  if (navigator.mediaCapabilities) navigator.mediaCapabilities.decodingInfo = async () => ({ supported: playable, smooth: playable, powerEfficient: playable });
}

async function chrome({ asks = false } = {}) {
  const browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: process.env.E2E_HEADLESS !== '0',
    args: ['--mute-audio', ...(asks ? [] : ['--use-fake-ui-for-media-stream']), '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  browsers.push(browser);
  return browser;
}

/** A browser profile of its own, with one page. speed: what its connection test reports, bytes a second. */
async function laptop(browser, who, { playable = true, speed = 10e6, duration = 600 } = {}) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 } });
  await context.addInitScript(letIn);
  await context.addInitScript(videoSupport, playable);
  await context.addInitScript((s) => (window.popcornStandIn = s), { speed, duration });
  const page = await context.newPage();
  // From the start: asked for only at the press, a slow machine opens the window before anyone listens.
  page.on('filechooser', () => {});
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  return page;
}

/** Ann makes a room, Bo joins it; both in the lobby and linked. */
async function room(annOptions, boOptions, chromeOptions) {
  const browser = await chrome(chromeOptions);
  const ann = await laptop(browser, 'Ann', annOptions);
  const bo = await laptop(browser, 'Bo', boOptions);
  await ann.goto(app);
  await ann.locator('[data-make]').first().click();
  await ann.locator('#setup-you').fill('Ann');
  await ann.keyboard.press('Tab');
  await ann.keyboard.type('Bo');
  await ann.keyboard.press('Enter');
  const link = await ann.locator('#invite-link').inputValue({ timeout: 20_000 });
  await bo.goto(link);
  await bo.locator('#invite-name').press('Enter', { timeout: 20_000 });
  // Ann may still be on the page with the link: it goes to the lobby when Bo arrives, or on a press.
  await until(async () => (await night(ann))?.synced, 40_000);
  if (!(await ann.locator('.lobby').count())) await ann.goto(app);
  if (!(await is(ann, (s) => s.synced, 40_000)) || !(await is(bo, (s) => s.synced, 40_000))) throw new Error('the two never linked');
  return { browser, ann, bo, link };
}

const choose = (page, ...files) => page.locator('.movie-input').setInputFiles(files);
const bothSay = async (name, a, b, words, ms) => {
  const [onA, onB] = [await says(a, words, ms), await says(b, words, ms)];
  check(name, onA && onB, { words, onA, onB, subs: [(await night(a))?.subs, (await night(b))?.subs] });
};

async function readiness() {
  const { ann, bo } = await room();
  check('the maker is asked to choose a movie', (await button(ann, 'Choose a movie').isVisible()) && (await says(ann, 'Finds the subtitles for you')));
  check('the other sees who is choosing', await says(bo, 'Ann is choosing'));
  check('Start is off, and says what it waits for', !(await enabled(ann, 'Start the movie')) && (await says(ann, 'Waiting for a movie.')));
  await choose(ann, films.one, films.subs);
  await bothSay('the movie is on both, by its title', ann, bo, 'The Long Road');
  await bothSay('with its length and picture', ann, bo, '4K HDR');
  await bothSay('and the subtitles', ann, bo, 'English');
  check('no file name on the other laptop', !(await text(bo)).includes('2160p'));
  check('nothing is said against it', !(await text(ann)).includes('won’t play'));
  check('and waits for Bo', await says(ann, 'Waiting for Bo to say they’re ready.'));
  await bo.keyboard.press('r');
  check('R makes the viewer ready, and Start unlocks on both', (await is(ann, (s) => s.start.allowed)) && (await is(bo, (s) => s.start.allowed)));
  check('Start has the focus', await until(() => bo.evaluate(() => document.activeElement?.textContent === 'Start the movie')));
  await bo.keyboard.press('r');
  check('R again takes it back', await is(ann, (s) => !s.start.allowed));
  await button(bo, 'I’m ready').click();
  await is(ann, (s) => s.start.allowed);
  await choose(ann, films.two);
  await bothSay('a change of movie reaches both', ann, bo, 'Second Film');
  check('and clears readiness', (await is(ann, (s) => !s.ready.them && !s.start.allowed)) && (await is(bo, (s) => !s.ready.you)));

  await bo.keyboard.press('r');
  await is(ann, (s) => s.start.allowed);
  await bo.reload();
  check('after the viewer reloads the movie is still chosen', await says(bo, 'Second Film', 40_000));
  check('and they are asked again whether they are ready', (await is(bo, (s) => s.synced && !s.ready.you)) && (await is(ann, (s) => !s.ready.them && !s.start.allowed)));
  await ann.reload();
  check('after the host reloads there is no movie, on both', (await is(ann, (s) => s.synced && !s.movie && s.role === 'host', 40_000)) && (await is(bo, (s) => s.synced && !s.movie)));
  await ann.keyboard.press('t');
  await ann.keyboard.type('hello from the lobby');
  await ann.keyboard.press('Enter');
  check('T opens the chat box and the message arrives', await says(bo, 'hello from the lobby'));
  // Mute, by the button and by M; the other laptop knows.
  await ann.keyboard.press('Escape');
  const heard = (muted) => until(() => bo.evaluate((m) => window.popcornVoice.stats().peer.muted === m, muted), 5000);
  check('the lobby has a mute button once the microphone is on', await until(() => button(ann, 'Mute (M)').isVisible(), 15_000), (await night(ann))?.mic);
  await button(ann, 'Mute (M)').click();
  check('it mutes, and the other laptop knows', (await heard(true)) && (await button(ann, 'Muted. Unmute (M)').isVisible()));
  await ann.evaluate(() => document.activeElement?.blur());
  await ann.keyboard.press('m');
  check('M unmutes', (await until(() => button(ann, 'Mute (M)').isVisible(), 3000)) && (await heard(false)));
  const deaf = (on) => until(() => bo.evaluate((d) => window.popcornVoice.stats().peer.deaf === d, on), 5000);
  await button(ann, 'Deafen: both voices off, the movie stays on (D)').click();
  check('deafened in the lobby: both sides say so', (await deaf(true)) && (await button(ann, 'Deafened. Undeafen: voices back on (D)').isVisible()) && (await says(bo, 'Ann is deafened', 3000)));
  await pic(ann, 'deafened');
  await pic(bo, 'other-deafened');
  await ann.evaluate(() => document.activeElement?.blur());
  await ann.keyboard.press('d');
  check('D ends it', (await deaf(false)) && (await heard(false)) && !(await text(bo)).includes('deafened'));
  await ann.keyboard.press('t');
  await ann.keyboard.type('mmm');
  check('M in the chat box is a letter', (await until(() => button(ann, 'Mute (M)').isVisible(), 1000)) && (await ann.locator('.lobby-chat input').inputValue()) === 'mmm');
}

/** The bar over the lobby: the question for the microphone, a blocked one, both voices off, messages not seen. */
async function bar() {
  const long = 'Maximiliane';
  const { ann, bo } = await room({}, {}, { asks: true });
  const shot = async (name) => {
    if (!process.env.SHOTS) return;
    for (const [w, h] of [[1536, 730], [1100, 730]]) {
      await ann.setViewportSize({ width: w, height: h });
      await sleep(200);
      await ann.screenshot({ path: `${process.env.SHOTS}/bar-${name}-${w}.png` });
    }
  };
  /** Nothing sticks out sideways, the ticket is in the middle, and nothing in the bar lies over anything else. */
  const fits = (page) => page.evaluate(() => {
    const at = (q) => document.querySelector(q).getBoundingClientRect();
    const [bar, left, pass, right] = ['.topbar', '.topbar__left', '.pass', '.topbar__right'].map(at);
    const text = document.querySelector('.pass__text');
    const oneRow = pass.top < left.bottom;
    return { room: Math.round(bar.width), wide: document.documentElement.scrollWidth - innerWidth, off: Math.round((pass.left + pass.right) / 2 - (bar.left + bar.right) / 2), apart: !oneRow || (left.right <= pass.left + 1 && pass.right <= right.left + 1), scrolls: (() => { const m = document.querySelector('.screen__main'); return m.scrollHeight - m.clientHeight; })(), cut: text.scrollWidth - text.clientWidth, out: Math.max(...[...document.querySelectorAll('.pass, .pass *')].map((x) => Math.round(x.getBoundingClientRect().right - pass.right))) };
  });
  const good = (f) => f.wide <= 0 && f.apart && f.cut <= 0 && f.out <= 0;
  const sizes = async (what, all) => {
    for (const [w, h] of all) {
      await ann.setViewportSize({ width: w, height: h });
      await sleep(150);
      const f = await fits(ann);
      check(`${what}: all in place at ${w}x${h}`, good(f) && Math.abs(f.off) <= (f.room > 1100 ? 1 : 60) && (w < 1100 || f.scrolls <= 0), f);
    }
  };
  check('the microphone is asked for once, on a line', (await says(ann, 'Chrome will ask to use your microphone')) && (await button(ann, 'Turn on the microphone').count()) === 1 && (await button(ann, 'Turn on the microphone (M)').isVisible()));
  check('not asked yet does not look muted', (await ann.locator('.voice.is-off').count()) === 0);
  await sizes('with the question', [[1536, 730], [1280, 720], [1100, 730], [700, 800]]);
  await shot('ask');
  // Without someone to answer, Chrome says no.
  await button(ann, 'Turn on the microphone').click();
  check('blocked: marked on the button, and what to do on the line', (await until(() => button(ann, 'Blocked. Try the microphone again (M)').isVisible(), 8000)) && (await says(ann, 'then turn Microphone on')) && (await ann.locator('.voice__mark').count()) === 1, (await night(ann))?.mic);
  await shot('blocked');
  await button(ann, 'Not now').click();
  check('Not now takes the line away, the mark stays', !(await says(ann, 'Chrome is blocking', 300)) && (await ann.locator('.voice__mark').count()) === 1);
  await ann.evaluate(() => document.activeElement?.blur());
  await ann.keyboard.press('m');
  check('trying again brings the line back', await says(ann, 'Chrome is blocking', 5000));
  await ann.keyboard.press('d');
  check('deafened says so in the name', await until(() => button(ann, 'Deafened. Undeafen: voices back on (D)').isVisible(), 3000));
  await shot('deafened');
  await ann.keyboard.press('d');

  const send = async (words) => {
    await bo.keyboard.press('t');
    await bo.keyboard.type(words);
    await bo.keyboard.press('Enter');
    await bo.keyboard.press('Escape');
  };
  await bo.evaluate(() => document.activeElement?.blur());
  await send('one');
  check('a message not seen is counted', await until(() => button(ann, 'Chat, 1 new message (T)').isVisible(), 8000));
  await send('two');
  check('and the next one', (await until(() => button(ann, 'Chat, 2 new messages (T)').isVisible(), 8000)) && (await ann.locator('.count').innerText()) === '2');
  check('not one’s own', (await bo.locator('.count').count()) === 0);
  await shot('unread');
  await button(ann, 'Chat history (H)').click();
  check('opening the history clears the number', await until(async () => (await ann.locator('.count').count()) === 0, 2000));
  await sizes('with the history open', [[1536, 730], [1280, 720], [1024, 640]]);
  await ann.keyboard.press('Escape');
  await send('three');
  await until(async () => (await ann.locator('.count').count()) === 1, 8000);
  await button(ann, 'Chat, 1 new message (T)').click();
  check('and so does opening the chat', await until(async () => (await ann.locator('.count').count()) === 0, 2000));
  await ann.keyboard.press('Escape');
  await sizes('linked', [[1536, 730], [1100, 730], [700, 800]]);
  // The longest line, and a long name.
  await ann.evaluate((n) => (document.querySelector('.pass__text').textContent = `Reconnecting to ${n}`), long);
  await sizes('with a long name', [[1536, 730], [1280, 720], [1100, 730], [700, 800]]);
}

async function yourself() {
  const { ann, bo } = await room();
  await choose(ann, films.one);
  await says(bo, 'The Long Road');
  const chooser = bo.waitForEvent('filechooser');
  await button(bo, 'Choose something yourself').click();
  check('the same choices come up, the focus on the first', (await until(() => bo.evaluate(() => document.activeElement?.getAttribute('aria-label') === 'Choose a movie'))) && (await button(bo, 'Keep The Long Road').count()) === 1);
  await bo.keyboard.press('Escape');
  check('Esc keeps the movie, the focus where it was', await until(() => bo.evaluate(() => document.activeElement?.textContent === 'Choose something yourself')));
  await button(bo, 'Choose something yourself').click();
  await button(bo, 'Choose a movie').click();
  const picker = await chooser;
  await sleep(500);
  check('the chosen movie stays while the other person is still picking', await ann.evaluate(() => window.popcornNight.state().role === 'host' && window.popcornNight.state().movie !== null));
  await picker.setFiles([films.two]);
  await bothSay('the joiner’s own movie replaces it', ann, bo, 'Second Film');
  check('the joiner hosts tonight', (await is(bo, (s) => s.role === 'host')) && (await is(ann, (s) => s.role === 'viewer')));
  // Subtitles for both from the lobby, by the one without the movie.
  const srt = ann.waitForEvent('filechooser');
  await button(ann, 'No subtitles').click();
  await (await srt).setFiles([{ name: 'Second.Film.hi.srt', mimeType: 'text/plain', buffer: Buffer.from('1\n00:00:01,000 --> 00:00:03,000\nHume nikal jaana tha\n') }]);
  await bothSay('"No subtitles" adds some, for both, from either laptop', ann, bo, 'Hindi');
  await ann.evaluate(() => document.activeElement?.blur());
  await ann.keyboard.press('r');
  check('the maker says ready as the viewer', await is(bo, (s) => s.start.allowed));
  // A file dropped on the page.
  await bo.evaluate((bytes) => {
    const transfer = new DataTransfer();
    transfer.items.add(new File([new Uint8Array(bytes)], 'Dropped.Film.mkv'));
    for (const type of ['dragover', 'drop']) document.body.dispatchEvent(new DragEvent(type, { dataTransfer: transfer, bubbles: true, cancelable: true }));
  }, [...mkv]);
  await bothSay('a dropped file is chosen', ann, bo, 'Dropped Film');
  const back = ann.waitForEvent('filechooser');
  await button(ann, 'Choose something yourself').click();
  await button(ann, 'Choose a movie').click();
  await (await back).setFiles([films.one]);
  await bothSay('and the maker can take it back', ann, bo, 'The Long Road');
  check('the maker hosts again, and nobody is ready', (await is(ann, (s) => s.role === 'host')) && (await is(bo, (s) => s.role === 'viewer' && !s.ready.you)));
  await bo.keyboard.press('r');
  await is(ann, (s) => s.start.allowed);
  await ann.evaluate(() => document.activeElement?.blur());
  await ann.keyboard.press('Enter');
  check('Enter starts the movie wherever the focus is', await is(bo, (s) => s.stage !== 'lobby'));
}

/** What each page knows, for a check that failed. */
const seen = (...pages) => Promise.all(pages.map((p) => p.evaluate(() => {
  const { linked, synced, stage, canPlay, playerError, needPress } = window.popcornNight?.state() ?? {};
  const sync = window.popcornSync?.stats();
  return JSON.stringify({ linked, synced, stage, canPlay, playerError, needPress, phase: sync?.phase, moving: sync?.moving, at: sync?.positionSec, room: (window.popcornSync?.netLog?.() ?? []).slice(-12) });
})));

async function playing() {
  const { ann, bo } = await room();
  const chooser = ann.waitForEvent('filechooser');
  await button(ann, 'Choose a movie').click();
  await (await chooser).setFiles([films.one]);
  await is(bo, (s) => s.canPlay.you === true && s.movie);
  await bo.keyboard.press('r');
  await is(ann, (s) => s.start.allowed);
  await is(bo, (s) => s.start.allowed);
  await Promise.all([ann, bo].map((p) => p.evaluate(() => {
    window.stages = [];
    const note = () => {
      const s = window.popcornNight?.state().stage;
      if (s && s !== window.stages.at(-1)) window.stages.push(s);
      window.counted ||= /starting in \d/i.test(document.body.innerText);
    };
    note();
    setInterval(note, 50);
  })));
  // Both press at the same moment.
  await Promise.all([ann.keyboard.press('Enter'), bo.keyboard.press('Enter')]);
  // Noted in the pages: two pages in one hidden Chrome that both ask for the Esc key (fullscreen.ts) hold it up for a second.
  check('both count down', (await until(() => ann.evaluate(() => window.counted))) && (await until(() => bo.evaluate(() => window.counted))));
  check('both reach the movie', (await is(ann, (s) => s.stage === 'watching')) && (await is(bo, (s) => s.stage === 'watching')));
  const moving = (p) => until(() => p.evaluate(() => window.popcornSync?.stats().moving === true), 30_000);
  check('and it plays on both', (await moving(ann)) && (await moving(bo)));
  await sleep(1500);
  const stages = await Promise.all([ann, bo].map((p) => p.evaluate(() => window.stages.join())));
  check('one countdown each', stages.every((s) => s === 'lobby,countdown,watching'), stages);
  check('the picture is in the one full-screen container', (await ann.locator('.player .player__video > *').count()) === 1);

  const full = (p) => p.evaluate(() => Boolean(document.fullscreenElement && document.querySelector('.player')));
  const fulls = [await full(ann), await full(bo)];
  check('both are full screen, nobody had to press again', fulls.every(Boolean), fulls);
  for (const p of [ann, bo]) {
    if (await full(p)) continue;
    await p.keyboard.press('f');
    check('the other goes full screen on the next key', await until(() => full(p), 3000), await p.evaluate(() => [document.querySelector('.player__lines')?.textContent, document.fullscreenEnabled, navigator.userActivation.isActive]));
  }

  await sleep(6000);
  await bo.reload();
  check('the viewer reloads straight back into the movie', (await is(bo, (s) => s.stage === 'watching', 40_000)) && (await moving(bo)), await seen(ann, bo));
  await sleep(2500);
  await ann.reload();
  check('the host who reloads is asked for the file', await says(ann, 'Choose it again and you’ll both carry on from', 40_000));
  check('and the viewer is told', await says(bo, 'Ann needs to find the movie file again. Paused at'));
  const resume = (await night(ann)).needFile?.resumeSec ?? 0;
  check('at the spot they were', resume > 5, resume);
  await choose(ann, films.two);
  check('another file is refused', await says(ann, 'That’s a different file.'));
  check('the button to choose has the focus', await ann.evaluate(() => document.activeElement?.textContent === 'Choose the file'), await ann.evaluate(() => document.activeElement?.outerHTML.slice(0, 80)));
  await choose(ann, films.one);
  check('the right one carries on', (await moving(ann)) && (await moving(bo)));
  const at = await ann.evaluate(() => window.popcornSync.stats().positionSec);
  check('from there, not from the beginning', at > resume - 3, { at, resume });
  await ann.reload();
  await says(bo, 'Ann needs to find the movie file again', 40_000);
  await button(bo, 'Back to the lobby').click();
  check('without the file, either can take both back to the lobby', (await is(ann, (s) => s.stage === 'lobby')) && (await is(bo, (s) => s.stage === 'lobby')));
}

/** A movie left in the middle: both go on from there, after a trip to the lobby and on another evening. */
async function unfinished() {
  const film = { duration: 7200 };
  const { ann, bo } = await room(film, film);
  const at = (p) => p.evaluate(() => window.popcornSync.stats().positionSec);
  const moving = (p) => until(() => p.evaluate(() => window.popcornSync?.stats().moving === true), 30_000);
  const ready = async () => {
    await is(bo, (s) => s.movie && s.canPlay.you === true);
    await bo.keyboard.press('r');
    return (await is(ann, (s) => s.start.allowed)) && (await is(bo, (s) => s.start.allowed));
  };
  const near = (sec, spot) => sec > spot - 3 && sec < spot + 15;
  const leave = async (p) => {
    await p.mouse.move(400, 400);
    await p.locator('.player-exit').click();
    await button(p, 'Exit for both').click();
    return (await is(ann, (s) => s.stage === 'lobby')) && (await is(bo, (s) => s.stage === 'lobby'));
  };
  await choose(ann, films.one);
  await ready();
  check('a movie not seen before just starts', !(await text(ann)).includes('carry on from'));
  await button(ann, 'Start the movie').click();
  check('it plays on both', (await moving(ann)) && (await moving(bo)));
  await bo.mouse.move(400, 400);
  const bar = await bo.locator('[role=slider], input[type=range]').first().boundingBox();
  await bo.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
  check('after a jump to the middle', (await until(async () => (await at(ann)) > 3000 && (await at(bo)) > 3000, 15_000)) && (await moving(ann)) && (await moving(bo)));
  check('the viewer exits for both', await leave(bo));
  const spot = (await night(ann)).resume;
  check('both know where it was left', spot > 3000 && (await night(bo)).resume === spot, [spot, (await night(bo)).resume]);
  check('the button says where from, and the viewer before they are ready', (await says(ann, 'Carry on from', 5000)) && (await says(bo, 'You stopped at', 5000)));
  await pic(ann, 'resume');
  await pic(bo, 'resume-viewer');
  await ready();
  await button(bo, /^Carry on from/).click();
  check('either of them carries on, and both are there', (await moving(ann)) && (await moving(bo)) && near(await at(ann), spot) && near(await at(bo), spot), [spot, await at(ann), await at(bo)]);
  await leave(ann);
  await ready();
  await button(ann, 'From the beginning').click();
  check('or it starts over', (await moving(ann)) && (await moving(bo)) && (await at(ann)) < 30 && (await at(bo)) < 30, [await at(ann), await at(bo)]);
  await sleep(1000);
  await leave(ann);
  check('the first minute is no spot to keep: the last one stays or none', ((s) => s === undefined || s === null || s > 3000)((await night(ann)).resume), (await night(ann)).resume);

  // Another evening: the movie is far in when both laptops close the page, and the other one has the file.
  await ready();
  await ann.keyboard.press('Enter');
  await moving(bo);
  await bo.mouse.move(400, 400);
  const again = await bo.locator('[role=slider], input[type=range]').first().boundingBox();
  await bo.mouse.click(again.x + again.width / 4, again.y + again.height / 2);
  await until(async () => (await at(ann)) > 1500 && (await at(bo)) > 1500, 15_000);
  await sleep(6500);
  const left = await at(ann);
  // A new tab each, that is: this one would go on with the movie, as after a reload.
  for (const p of [ann, bo]) await p.addInitScript(() => { if (!location.host) return; if (!sessionStorage.getItem('another-evening')) sessionStorage.removeItem('popcornsync.night'); sessionStorage.setItem('another-evening', '1'); });
  await Promise.all([ann.goto('about:blank'), bo.goto('about:blank')]);
  await Promise.all([ann.goto(app), bo.goto(app)]);
  check('the next time the lobby says what was left', await says(ann, 'Last time: The Long Road, up to', 40_000));
  await is(bo, (s) => s.synced, 40_000);
  await is(ann, (s) => s.synced, 40_000);
  await choose(ann, films.two);
  await bothSay('another movie', ann, bo, 'Second Film');
  check('has no spot', !(await night(ann)).resume);
  await choose(bo, films.one);
  check('the same file does, on either laptop', (await is(ann, (s) => s.resume > 1500)) && Math.abs((await night(bo)).resume - left) < 10, [left, (await night(bo)).resume]);
}

async function failures() {
  const { ann, bo } = await room({}, { speed: 1e6 });
  await choose(ann, films.disc);
  check('a file that is no video gets the format card', (await says(ann, 'This file won’t play')) && (await says(ann, 'isn’t a kind of video PopcornSync can play')));
  check('the other just sees them choosing', await says(bo, 'Ann is choosing'));
  await choose(ann, films.broken);
  check('a half file cannot be read', await says(ann, 'This file can’t be read.'));
  await choose(ann, films.one, films.two);
  check('two movies: it asks which, also after a failed file', await says(ann, 'Which movie?'));
  await button(ann, 'None of these').click();
  check('and none of them is an answer, with the focus kept', (await says(ann, 'Not chosen yet')) && (await until(() => ann.evaluate(() => document.activeElement?.id === 'lobby-h'))));
  await choose(ann, films.one);
  check('a slow link is shown with both numbers', (await says(ann, 'Your link to Bo: about 8 Mbps')) && (await says(ann, 'This movie needs about 20 Mbps')));
  await button(ann, 'Stream anyway').click();
  check('"Stream anyway" brings the lobby back', await says(ann, 'Start the movie'));

  // The other laptop cannot play it.
  await bo.context().addInitScript(videoSupport, false);
  await bo.reload();
  check('the host is told the other laptop cannot play it', await says(ann, 'Won’t play on Bo’s laptop', 40_000));
  check('with what to do about it', (await says(ann, 'It plays here, but Bo’s laptop can’t play')) && !(await enabled(ann, 'Start the movie')));

  // Nobody there, and then no network.
  await ann.close();
  // About 10 s after her page's goodbye. A busy machine can lose that; then the place is kept for a minute after the drop is noticed.
  check('the joiner alone sees that Ann isn’t online', (await says(bo, 'Ann isn’t online', 90_000)) && (await says(bo, 'You’ll connect by yourselves')));
  await bo.context().setOffline(true);
  await bo.evaluate(() => window.dispatchEvent(new Event('offline')));
  check('with no network it says so', await says(bo, 'This laptop is offline'));
  await bo.context().setOffline(false);
  check('and reconnects by itself', await says(bo, 'Ann isn’t online'));
}

async function main() {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use; stop that server or pick another E2E_PORT`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok, 30_000))) throw new Error('vite preview did not come up');
  const all = { readiness, yourself, playing, failures, unfinished, bar };
  const parts = await Promise.allSettled((process.argv[2] ? [all[process.argv[2]]] : Object.values(all)).map((part) => part()));
  for (const p of parts) if (p.status === 'rejected') check('a part ran to the end', false, p.reason?.message?.split('\n').slice(0, 3).join(' | '));
  check('no page errors', errors.length === 0, errors);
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
