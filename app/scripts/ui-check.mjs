// The designed app (?ui=1) in real Chrome, two people with separate profiles: making a room, the invite
// link, joining, names, reloads, wrong and old keys, a second tab, a new room, keyboard only, and that
// the key shows up in no address, request, socket message or console line. No movie and no window (set
// E2E_HEADLESS=0 to watch). Independent parts, each with its own Chrome and rooms, run side by side.
// Run after `npm run build`; needs playwright-core. Takes under a minute.
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { formatKey, generateKey } from '../src/ui/key.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4195);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let server;
const browsers = [];
const errors = [];
const keys = new Set([]);
/** Everything the pages sent or printed, to look for keys in. */
const outward = [];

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

const heading = (page) => page.locator('h1').first().innerText().then((s) => s.replace(/\s+/g, ' ').trim().toLowerCase());
const shows = (page, title, ms) => until(async () => (await heading(page)).includes(title.toLowerCase()), ms);
// Without regard to case: innerText is in capitals where the design shows capitals.
const says = (page, text, ms) => until(async () => (await page.locator('body').innerText()).toLowerCase().includes(text.toLowerCase()), ms);
const status = (page, text, ms = 60_000) => until(async () => (await page.locator('.status').innerText()).trim() === text, ms);
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('popcornsync.room') ?? 'null'));
const focused = (page) => page.evaluate(() => (document.activeElement?.tagName === 'INPUT' ? `input#${document.activeElement.id}` : document.activeElement?.textContent ?? ''));
/** Tab until the control with this text has the focus. */
async function tabTo(page, text) {
  for (let i = 0; i < 20; i++) {
    if ((await focused(page)).trim() === text) return true;
    await page.keyboard.press('Tab');
  }
  return false;
}

/** Headless Chrome may have no HEVC decoder, so what it says about 4K HDR is decided by the check. */
function videoSupport(playable) {
  const real = window.MediaSource?.isTypeSupported.bind(window.MediaSource);
  if (real) window.MediaSource.isTypeSupported = (type) => (/hvc1|hev1|mp4a/.test(type) ? playable : real(type));
  if (navigator.mediaCapabilities) navigator.mediaCapabilities.decodingInfo = async () => ({ supported: playable, smooth: playable, powerEfficient: playable });
}

async function chrome() {
  const browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: process.env.E2E_HEADLESS !== '0',
    args: ['--mute-audio', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  browsers.push(browser);
  return browser;
}

/** A browser profile of its own. */
async function laptop(browser, who, { playable = true, ...options } = {}) {
  const context = await browser.newContext(options);
  await context.grantPermissions(['clipboard-read', 'clipboard-write'], { origin: new URL(base).origin }).catch(() => {});
  if (playable !== null) await context.addInitScript(videoSupport, playable);
  context.on('request', (r) => outward.push(`request ${r.url()} ${r.postData() ?? ''}`));
  context.on('page', (page) => {
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => outward.push(`${who} console ${m.text()}`));
    page.on('websocket', (ws) => {
      outward.push(`socket ${ws.url()}`);
      ws.on('framesent', (f) => outward.push(`frame ${String(f.payload)}`));
    });
  });
  return context;
}
async function open(context, url = app) {
  const page = await context.newPage();
  await page.goto(url);
  return page;
}
const address = (page) => page.evaluate(() => location.href);
const noKeyIn = (text) => [...keys].every((k) => !text.toUpperCase().includes(k) && !text.toUpperCase().includes(formatKey(k)));

/** Ann makes a room by keyboard; returns her page and the invite link. */
async function makeRoom(context, me, them, note) {
  const page = await open(context);
  check(`${me}: nothing saved and no link shows "A room for two"`, await shows(page, 'a room for two'));
  check(`${me}: the name field has the focus`, (await focused(page)) === 'input#setup-you', await focused(page));
  await page.keyboard.press('Enter');
  check(`${me}: an empty name is refused`, await says(page, 'Type a name for your friend to see.', 2000));
  await page.keyboard.type(me);
  await page.keyboard.press('Tab');
  await page.keyboard.type(them);
  await page.keyboard.press('Tab');
  await page.keyboard.type(note);
  await page.keyboard.press('Enter');
  check(`${me}: the room is made`, await shows(page, `send ${them} the link`));
  const link = await page.locator('#invite-link').inputValue();
  const key = (await saved(page)).key;
  keys.add(key);
  check(`${me}: the link holds the key after the #, the name and the note`, link === `${base}?ui=1#k=${key}&n=${encodeURIComponent(me)}&t=${encodeURIComponent(them)}${note ? `&m=${encodeURIComponent(note)}` : ''}`, link.replaceAll(key, '<key>'));
  check(`${me}: the key is shown in 7 groups`, (await page.locator('.key--shown').innerText()) === formatKey(key));
  return { page, link, key };
}

/** The main road: invite, join, names, reload, second tab, new room. */
async function together() {
  const browser = await chrome();
  const [annsLaptop, bosLaptop] = [await laptop(browser, 'Ann'), await laptop(browser, 'Bo')];
  const note = '<b>Popcorn</b> & “Friday”?';
  const { page: ann, link, key } = await makeRoom(annsLaptop, 'Ann', 'Bo', note);
  check('Copy link has the focus, and Enter copies', (await focused(ann)).includes('Copy link') && (await (async () => {
    await ann.keyboard.press('Enter');
    return says(ann, 'Copied', 2000);
  })()) && (await ann.evaluate(() => navigator.clipboard.readText())) === link);
  check('"Copied" goes back after 2 s', await says(ann, 'Copy link', 4000));
  check('To the lobby, by keyboard', (await tabTo(ann, 'To the lobby')) && (await ann.keyboard.press('Enter').then(() => status(ann, 'Bo isn’t here yet'))));
  check('the focus goes to the lobby’s heading', await ann.evaluate(() => document.activeElement?.id === 'lobby-h'));
  check('the lobby copies the invite link too', await (async () => {
    await ann.evaluate(() => navigator.clipboard.writeText(''));
    await ann.getByRole('button', { name: 'Copy invite link' }).press('Enter');
    return until(async () => (await ann.evaluate(() => navigator.clipboard.readText())) === link, 3000);
  })());

  const bo = await open(bosLaptop, link);
  check('the link shows the invite', await shows(bo, 'Ann saved you a seat'));
  check('it does not claim to know whether Ann is here', await says(bo, 'If Ann isn’t here yet, come in anyway.', 2000));
  check('his name is filled in and selected', (await bo.locator('#invite-name').inputValue()) === 'Bo' && (await bo.evaluate(() => String(getSelection()))) === 'Bo');
  check('the note is plain text', (await says(bo, `Ann wrote: “${note}”`, 2000)) && (await bo.locator('.ticket__stub b').count()) === 0);
  await sleep(2500);
  check('looking at the invite does not show up over there', await status(ann, 'Bo isn’t here yet', 500));
  check('before Join nothing is saved', (await saved(bo)) === null);
  await bo.keyboard.press('Backspace');
  await bo.keyboard.press('Enter');
  check('Join needs a name', await says(bo, 'Type a name for Ann to see.', 2000));
  await bo.keyboard.type('Robert');
  await bo.keyboard.press('Enter');
  check('after Join the key is out of the address bar', await until(async () => (await address(bo)) === app, 3000), await address(bo).then((u) => u.replaceAll(key, '<key>')));
  check('both are connected, by each other’s names', (await status(bo, 'Connected to Ann')) && (await status(ann, 'Connected to Robert')));
  check('the other’s name is remembered', await until(async () => (await saved(ann)).them === 'Robert', 3000));

  await Promise.all([ann.reload(), bo.reload()]);
  check('a reload comes back to the lobby, still together', (await status(bo, 'Connected to Ann')) && (await status(ann, 'Connected to Robert')));
  await bo.close();
  check('Ann sees Robert go', await status(ann, 'Robert isn’t here yet'));
  const bo2 = await open(bosLaptop);
  check('opening the site without the link is enough', await status(bo2, 'Connected to Ann'));
  await bo2.goto(link);
  check('the link to the saved room goes to the lobby', (await status(bo2, 'Connected to Ann')) && (await address(bo2)) === app);

  const second = await open(bosLaptop);
  check('a second tab says the app is open elsewhere', await shows(second, 'open in another tab'));
  check('"Use this tab" has the focus', (await focused(second)).includes('Use this tab'));
  await second.getByRole('button', { name: 'Use this tab' }).dblclick();
  check('the second tab takes over, even on a double click', await status(second, 'Connected to Ann'));
  check('the first one now says so', await shows(bo2, 'open in another tab'));
  await bo2.keyboard.press('Enter');
  check('and can take it back', (await status(bo2, 'Connected to Ann')) && (await shows(second, 'open in another tab')));
  await second.close();

  // A new room.
  await ann.bringToFront();
  check('both together again before the new room', (await status(ann, 'Connected to Robert')) && (await status(bo2, 'Connected to Ann')));
  // It is in Settings, on the last tab.
  await ann.keyboard.press('s');
  await ann.keyboard.press('Tab');
  await ann.keyboard.press('End');
  check('"Make a new room" by keyboard', (await tabTo(ann, 'Make a new room')) && (await ann.keyboard.press('Enter').then(() => ann.getByRole('alertdialog').isVisible())));
  check('the dialog starts on the safe choice', (await focused(ann)) === 'Keep this room', await focused(ann));
  await ann.keyboard.press('Tab');
  await ann.keyboard.press('Tab');
  await ann.keyboard.press('Tab');
  const inside = await ann.evaluate(() => Boolean(document.activeElement?.closest('dialog')) || document.activeElement === document.body);
  check('focus does not leave the dialog for the page behind', inside, await focused(ann));
  await ann.keyboard.press('Escape');
  check('Esc keeps the room, and the focus returns', (await ann.getByRole('alertdialog').count()) === 0 && (await saved(ann)).key === key && (await focused(ann)) === 'Make a new room', await focused(ann));
  await ann.keyboard.press('Enter');
  await ann.keyboard.press('Enter');
  check('Enter on the safe choice keeps it too', (await saved(ann)).key === key && (await ann.getByRole('alertdialog').count()) === 0);
  await ann.keyboard.press('Enter');
  const field = (id) => ann.locator(`#new-${id}`);
  check('it asks for the names and the note, as they are now', (await field('you').inputValue()) === 'Ann' && (await field('them').inputValue()) === 'Robert');
  await field('you').fill('  ');
  await field('you').press('Enter');
  check('not without a name', (await ann.locator('#new-empty').count()) === 1 && (await saved(ann)).key === key && (await ann.evaluate(() => document.activeElement?.id)) === 'new-you');
  await field('you').fill('Annie');
  await field('note').fill('Saturday then');
  await field('note').press('Enter');
  check('a new room shows its new link', await shows(ann, 'send Robert the link'));
  const newKey = (await saved(ann)).key;
  keys.add(newKey);
  const newLink = await ann.locator('#invite-link').inputValue();
  check('with a different key, the new name and the new note', newKey !== key && newLink.includes(newKey) && (await saved(ann)).them === 'Robert' && (await saved(ann)).me === 'Annie' && (await saved(ann)).note === 'Saturday then', newLink.slice(newLink.indexOf('&')));
  check('the friend who was connected finds nobody there', await status(bo2, 'Ann isn’t online'), await bo2.locator('body').innerText().then((t) => t.slice(0, 120)));

  // Bo opens the new link in the tab that shows the old room: only the hash changes.
  await bo2.evaluate((hash) => (location.hash = hash), newLink.slice(newLink.indexOf('#')));
  check('another room’s link shows the invite in an open tab', await shows(bo2, 'Annie saved you a seat'));
  check('the saved room is kept until Join', (await saved(bo2)).key === key && (await bo2.locator('#invite-name').inputValue()) === 'Robert');
  check('it says that joining replaces the room', await says(bo2, 'You already have a room with Ann. Joining this one replaces it', 2000));
  await bo2.getByRole('button', { name: 'Keep my room' }).press('Enter');
  check('Keep my room keeps the old room', (await status(bo2, 'Ann isn’t online')) && (await saved(bo2)).key === key);
  await bo2.goto(newLink);
  await shows(bo2, 'Annie saved you a seat');
  await bo2.keyboard.press('Enter');
  check('after Join both are in the new room', (await status(bo2, 'Connected to Annie')) && (await ann.getByRole('button', { name: 'To the lobby' }).press('Enter').then(() => status(ann, 'Connected to Robert'))));
  // macOS has a wider marquee font than Windows, so the letters are measured. Here the ticket is made narrower.
  await bo2.addStyleTag({ content: '.person { width: 118px !important; }' });
  const onTicket = () => bo2.evaluate(() => {
    const name = document.querySelector('.person--a .person__name');
    const line = document.createRange();
    line.selectNodeContents(name);
    return { px: parseFloat(getComputedStyle(name).fontSize), lines: new Set([...line.getClientRects()].map((r) => Math.round(r.top))).size };
  });
  check('a name too wide for its ticket gets smaller letters, on one line', await until(async () => ((n) => n.px < 44 && n.px >= 26 && n.lines === 1)(await onTicket()), 3000), await onTicket());
  check('and it replaced the saved one', (await saved(bo2)).key === newKey);

  // The invited one makes a room: the other's note is not theirs to send.
  await bo2.getByRole('button', { name: 'Settings (S)' }).click();
  await bo2.getByRole('tab', { name: 'Room and chat' }).click();
  await bo2.getByRole('button', { name: 'Make a new room' }).click();
  await bo2.getByRole('alertdialog').getByRole('button', { name: 'Make a new room' }).click();
  await shows(bo2, 'send Annie the link');
  keys.add((await saved(bo2)).key);
  const bosLink = await bo2.locator('#invite-link').inputValue();
  check('a new room by the invited one has their name and no note', bosLink.endsWith('&n=Robert&t=Annie'), bosLink.slice(bosLink.indexOf('&')));
  check('the address bars hold no key', noKeyIn(await address(ann)) && noKeyIn(await address(bo2)));
}

/** Keys that are wrong, links with odd contents, and storage that is blocked. */
async function links() {
  const browser = await chrome();
  const context = await laptop(browser, 'Cy');
  const key = generateKey();
  const other = generateKey();
  keys.add(key).add(other);

  const page = await open(context, `${app}#k=${key.slice(0, -1)}&n=Ann`);
  check('a cut-off link asks for the key', await shows(page, 'this link needs its key'));
  check('and says what is wrong with it', await says(page, 'That key is one character short. It should be 7 groups of 4.', 2000));
  const field = page.locator('#key-input');
  const tryKey = async (value, message) => {
    await field.fill(value);
    await field.press('Enter');
    check(`key error: ${message.slice(0, 34)}`, await says(page, message, 2000));
  };
  await tryKey('', 'Paste the room key here.');
  await tryKey(key.slice(0, -4), 'That key is 4 characters short.');
  await tryKey(`${key}Z`, 'That key has one character too many.');
  await tryKey(`${key}ZZ`, 'That key has 2 characters too many.');
  await tryKey(`${key.slice(0, 5)}${key[5] === 'A' ? 'B' : 'A'}${key.slice(6)}`, 'One of these characters is wrong. Check it against the link, or ask Ann');
  await field.fill(`  ${formatKey(key).toLowerCase().replace(/-/g, ' ')} `);
  await field.press('Enter');
  check('the right key, however typed, opens the invite', await shows(page, 'Ann saved you a seat'));

  await page.goto(`${app}#n=%E0%A4%A&m=%`);
  check('broken encoding and no key still shows the key screen', await shows(page, 'this link needs its key'));
  await page.goto(`${app}#k=${key}&n=%3Cimg%20src%3Dx%20onerror%3Dalert(1)%3E%00&m=${'y'.repeat(9000)}`);
  check('a hostile name is shown as text', (await shows(page, '<img src=x onerror=alert(1)> saved')) && (await page.locator('.ticket img').count()) === 0);
  await page.goto(`${app}#k=${key}`);
  check('a link with no name says someone saved a seat', await shows(page, 'someone saved you a seat'));
  check('with no room saved there is nothing to keep', (await page.getByRole('button', { name: 'Keep my room' }).count()) === 0);
  await page.keyboard.type('Cy');
  await page.keyboard.press('Enter');
  check('joining alone waits', await status(page, 'Your friend isn’t online'));

  await page.evaluate((hash) => (location.hash = hash), `#k=${other}&n=Dee`);
  check('a second room’s link shows its invite', await shows(page, 'Dee saved you a seat'));
  await page.goto(app);
  check('and without Join the first room stays', (await status(page, 'Your friend isn’t online')) && (await saved(page)).key === key);

  await page.evaluate(() => localStorage.setItem('popcornsync.room', '{"v":1,"key":"nope"}'));
  await page.reload();
  check('a broken saved record counts as none', await shows(page, 'a room for two'));

  // Blocked storage.
  const blocked = await laptop(browser, 'Eve');
  await blocked.addInitScript(() => {
    Object.defineProperty(window, 'localStorage', { get: () => { throw new DOMException('blocked', 'SecurityError'); } });
  });
  const eve = await open(blocked, `${app}#k=${key}&n=Ann`);
  await shows(eve, 'Ann saved you a seat');
  await eve.keyboard.type('Eve');
  await eve.keyboard.press('Enter');
  check('with storage blocked the app still works, and says so', (await status(eve, 'Ann isn’t online')) && (await says(eve, 'won’t let PopcornSync save anything', 2000)));
  check('and keeps the link in the address bar for a reload', (await address(eve)).includes(`#k=${key}`));
}

/** Safari, a laptop that can't play the video, and ten minutes alone. */
async function troubles() {
  const browser = await chrome();
  const key = generateKey();
  const fresh = generateKey();
  keys.add(key).add(fresh);
  const link = `${app}#k=${key}&n=Ann`;

  const safari = await laptop(browser, 'Sam', { userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Safari/605.1.15' });
  const s = await open(safari, link);
  check('Safari is told to use Chrome', await shows(s, 'open this in chrome'));
  check('and is given the whole link', (await s.locator('#invite-link').inputValue()) === link);

  const phone = await laptop(browser, 'Pia', { viewport: { width: 390, height: 780 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1' });
  const p = await open(phone, link);
  check('a phone is told to use a laptop', await shows(p, 'open this on your laptop'));
  check('and is given the whole link', (await p.locator('#invite-link').inputValue()) === link);
  check('and nothing is cut off on its screen', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), await p.evaluate(() => document.documentElement.scrollWidth));
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/phone.png` });

  const slow = await laptop(browser, 'Flo', { playable: false });
  const f = await open(slow, link);
  check('a laptop that can’t play 4K HDR is told before joining', await shows(f, 'can’t play the movies yet'));
  check('with what was checked', await says(f, '4K HDR video', 2000));
  await f.keyboard.press('Enter');
  check('"Check again" says it still can’t', await says(f, 'Still can’t play it.', 3000));
  check('Join anyway leads to the invite', (await tabTo(f, 'Join anyway')) && (await f.keyboard.press('Enter').then(() => shows(f, 'Ann saved you a seat'))));
  await f.keyboard.type('Flo');
  await f.keyboard.press('Enter');
  check('and the lobby repeats the warning', await says(f, 'The movie won’t play on this laptop.', 10_000));

  const waiting = await laptop(browser, 'Gus');
  const g = await waiting.newPage();
  await g.clock.install();
  await g.goto(link);
  await shows(g, 'Ann saved you a seat');
  await g.keyboard.type('Gus');
  await g.keyboard.press('Enter');
  await status(g, 'Ann isn’t online');
  await g.clock.fastForward('09:00');
  check('no old-link hint before 10 minutes', !(await says(g, 'old room', 1500)));
  await g.clock.fastForward('03:00');
  check('after 10 minutes alone, the old-link hint', await says(g, 'The link may be from an old room.', 10_000));
  check('with how long it has been', await says(g, 'Waiting for 12 minutes.', 3000));
  await g.getByRole('button', { name: 'Paste a new link' }).press('Enter');
  check('the field for a new link has the focus', (await focused(g)) === 'input#old-link', await focused(g));
  await g.keyboard.type(link);
  await g.keyboard.press('Enter');
  check('the same link is recognised', await says(g, 'the room you’re already in', 2000));
  await g.locator('#old-link').fill(`${app}#k=${fresh}&n=Ann`);
  await g.locator('#old-link').press('Enter');
  check('a new link shows its invite', await shows(g, 'Ann saved you a seat'));
  await g.keyboard.press('Enter');
  check('and Join replaces the old room', await until(async () => (await saved(g)).key === fresh, 3000));

  // Reduced motion and small windows: nothing moves, nothing is cut off sideways.
  const small = await laptop(browser, 'Hal', { viewport: { width: 720, height: 450 }, deviceScaleFactor: 2, reducedMotion: 'reduce' });
  const h = await open(small, `${app}#k=${key}&n=${'W'.repeat(40)}`);
  await shows(h, 'saved you a seat');
  const wide = () => h.evaluate(() => [...document.querySelectorAll('body *')].filter((e) => !e.closest('.sr-only') && e.getBoundingClientRect().right > innerWidth + 1).map((e) => e.className || e.tagName).slice(0, 3));
  check('at 200% zoom a long name is not cut off', (await wide()).length === 0, await wide());
  const slow2 = await h.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--dur-slow').trim());
  check('reduced motion makes every duration 0', /^0m?s$/.test(slow2), slow2);
}

/** Two tabs that both make a room: this laptop keeps one, and no tab shows a link to the other. */
async function twoTabs() {
  const browser = await chrome();
  const context = await laptop(browser, 'Ida');
  const [one, two] = [await open(context), await open(context)];
  for (const [page, who] of [[one, 'Jo'], [two, 'Kim']]) {
    await page.bringToFront();
    await page.locator('#setup-you').fill('Ida');
    await page.locator('#setup-them').fill(who);
    await page.locator('#setup-them').press('Enter');
    if (page === one) await shows(one, 'send Jo the link');
    if (page === one) {
      keys.add((await saved(one)).key);
      check('a tab that was still asking goes to the room just made', await shows(two, 'open in another tab'));
      await two.evaluate(() => localStorage.removeItem('popcornsync.room'));
      await two.reload();
      await shows(two, 'a room for two');
    }
  }
  await shows(two, 'send Kim the link');
  keys.add((await saved(two)).key);
  check('the first tab lets go of a room that is no longer kept', await shows(one, 'open in another tab'));
}

/** The plain address shows the designed app; ?dev=1 the dev panels, as they were. */
async function panels() {
  const browser = await chrome();
  const plain = await open(await laptop(browser, 'plain'), base);
  check('the plain address shows the designed app', await until(async () => (await plain.locator('#setup-you').count()) === 1));
  const page = await open(await laptop(browser, 'dev'), `${base}?dev=1`);
  check('?dev=1 shows the dev panels', await until(async () => (await page.locator('section.stream-dev').count()) === 1));
  check('without the designed stylesheet', (await page.evaluate(() => getComputedStyle(document.documentElement).getPropertyValue('--color-burgundy'))) === '');
}

async function stop() {
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  server?.kill();
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void stop().then(() => process.exit(130)));

async function main() {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use; stop that server or pick another E2E_PORT`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok, 30_000))) throw new Error('vite preview did not come up');
  const parts = await Promise.allSettled([together(), links(), troubles(), twoTabs(), panels()]);
  for (const p of parts) if (p.status === 'rejected') check('a part ran to the end', false, p.reason?.message?.split('\n').slice(0, 3).join(' | '));
  const leaks = outward.filter((line) => !noKeyIn(line));
  check(`no key in any request, socket message or console line (${outward.length} looked at)`, outward.length > 0 && leaks.length === 0, leaks.slice(0, 3).map((l) => l.slice(0, 60)));
  check('no page errors', errors.length === 0, errors);
}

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
