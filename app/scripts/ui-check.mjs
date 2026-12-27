// The designed app (?ui=1) in real Chrome, two people with separate profiles: making a room, the invite
// link, joining, names, reloads, wrong and old keys, a second tab, a new room, keyboard only, and that
// the key shows up in no address, request, socket message or console line. No movie and no window (set
// E2E_HEADLESS=0 to watch). Independent parts, each with its own Chrome and rooms, run side by side.
// Run after `npm run build`; needs playwright-core. Takes under a minute.
import { letIn } from './let-in.mjs';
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
const status = (page, text, ms = 60_000) => until(async () => (await page.locator('.pass__who').innerText()).trim() === text, ms);
const saved = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('popcornsync.room') ?? 'null'));
/** The keys of the rooms in this laptop's list, the last one used first. */
const listed = (page) => page.evaluate(() => JSON.parse(localStorage.getItem('popcornsync.rooms') ?? '{}').rooms?.map((r) => r.key) ?? []);
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const focused = (page) => page.evaluate(() => (document.activeElement?.tagName === 'INPUT' ? `input#${document.activeElement.id}` : document.activeElement?.textContent ?? ''));
/** Tab until the control with this text has the focus. */
async function tabTo(page, text) {
  for (let i = 0; i < 20; i++) {
    if ((await focused(page)).trim() === text) return true;
    await page.keyboard.press('Tab');
  }
  return false;
}

/**
 * What the laptop can play is decided by the check, whatever this Chrome can: true for everything, false for
 * nothing, 'ordinary' for H.264 but not HEVC, like many laptops.
 */
function videoSupport(playable) {
  const can = (type) => (playable === 'ordinary' ? !/hvc1|hev1/.test(type) : playable);
  const real = window.MediaSource?.isTypeSupported.bind(window.MediaSource);
  if (real) window.MediaSource.isTypeSupported = (type) => (/avc1|hvc1|hev1|mp4a/.test(type) ? can(type) : real(type));
  if (navigator.mediaCapabilities) {
    navigator.mediaCapabilities.decodingInfo = async (asked) => {
      const yes = can(asked.video?.contentType ?? '');
      return { supported: yes, smooth: yes, powerEfficient: yes };
    };
  }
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
  await context.addInitScript(letIn);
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
  check(`${me}: nothing saved and no link shows the front page`, await shows(page, 'movie night from two homes'));
  check(`${me}: "Make a room", by keyboard, leads to the form`, (await tabTo(page, 'Make a room')) && (await page.keyboard.press('Enter').then(() => shows(page, 'a room for two'))));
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
  check(`${me}: the link holds the key after the #, the name and the note`, link.replace(/&d=[\w-]{22}(?=&)/, '') === `${base}?ui=1#k=${key}&n=${encodeURIComponent(me)}&t=${encodeURIComponent(them)}${note ? `&m=${encodeURIComponent(note)}` : ''}`, link.replaceAll(key, '<key>'));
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
  check('his name is filled in and selected', (await bo.locator('#invite-name').inputValue()) === 'Bo' && (await bo.evaluate(() => String(getSelection()))) === 'Bo');
  check('the note is plain text', (await says(bo, `“${note}”`, 2000)) && (await bo.locator('.ticket__stub b').count()) === 0);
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
  check('the site without the link starts with the rooms', (await shows(bo2, 'your rooms')) && (await bo2.locator('.door').count()) === 2);
  check('every door is shut and dark at first', (await bo2.locator('.door[data-on], .door[data-opening]').count()) === 0);
  for (let i = 0; i < 3 && !(await bo2.evaluate(() => document.activeElement?.classList.contains('door__go'))); i++) await bo2.keyboard.press('Tab');
  check('the keyboard lights a door, still shut', (await until(async () => (await bo2.locator('.door[data-on]').count()) === 1, 3000)) && (await bo2.locator('.door[data-on]').getAttribute('data-room')) === key && (await bo2.locator('.door[data-opening]').count()) === 0);
  await sleep(1500);
  check('looking at the rooms does not show up over there', await status(ann, 'Robert isn’t here yet', 500));
  await bo2.keyboard.press('Enter');
  check('Enter swings it open', await until(async () => (await bo2.locator('.door[data-opening]').count()) === 1, 500));
  check('and goes in', await status(bo2, 'Connected to Ann'));
  await bo2.goto(link);
  check('the link to the saved room goes to the lobby', (await status(bo2, 'Connected to Ann')) && (await address(bo2)) === app);

  const second = await open(bosLaptop, link);
  check('a second tab says the app is open elsewhere', await shows(second, 'open in another tab'));
  check('"Use this tab" has the focus', (await focused(second)).includes('Use this tab'));
  await second.getByRole('button', { name: 'Use this tab' }).dblclick();
  check('the second tab takes over, even on a double click', await status(second, 'Connected to Ann'));
  check('the first one now says so', await shows(bo2, 'open in another tab'));
  await bo2.keyboard.press('Enter');
  check('and can take it back', (await status(bo2, 'Connected to Ann')) && (await shows(second, 'open in another tab')));
  await second.close();

  // A new link for the same room, in the place of the old one. It is in Settings, on the last tab.
  await ann.bringToFront();
  check('both together again before the new link', (await status(ann, 'Connected to Robert')) && (await status(bo2, 'Connected to Ann')));
  await ann.keyboard.press('s');
  await ann.keyboard.press('Tab');
  await ann.keyboard.press('End');
  check('"Get a new link" by keyboard', (await tabTo(ann, 'Get a new link')) && (await ann.keyboard.press('Enter').then(() => ann.getByRole('alertdialog').isVisible())));
  check('the dialog starts on the safe choice', (await focused(ann)) === 'Keep this link', await focused(ann));
  await ann.keyboard.press('Tab');
  await ann.keyboard.press('Tab');
  await ann.keyboard.press('Tab');
  const inside = await ann.evaluate(() => Boolean(document.activeElement?.closest('dialog')) || document.activeElement === document.body);
  check('focus does not leave the dialog for the page behind', inside, await focused(ann));
  await ann.keyboard.press('Escape');
  check('Esc keeps the link, and the focus returns', (await ann.getByRole('alertdialog').count()) === 0 && (await saved(ann)).key === key && (await focused(ann)) === 'Get a new link', await focused(ann));
  await ann.keyboard.press('Enter');
  await ann.keyboard.press('Enter');
  check('Enter on the safe choice keeps it too', (await saved(ann)).key === key && (await ann.getByRole('alertdialog').count()) === 0);
  await ann.keyboard.press('Enter');
  await ann.getByRole('alertdialog').getByRole('button', { name: 'Get a new link' }).press('Enter');
  check('a new link is shown', await shows(ann, 'send Robert the link'));
  const newKey = (await saved(ann)).key;
  keys.add(newKey);
  const newLink = await ann.locator('#invite-link').inputValue();
  check('with a different key, and the names and the note as they were', newKey !== key && newLink.includes(newKey) && !newLink.includes(key) && newLink.endsWith(`&n=Ann&t=Robert&m=${encodeURIComponent(note)}`) && (await saved(ann)).them === 'Robert', newLink.slice(newLink.indexOf('&')));
  check('the old room is gone from the list', same(await listed(ann), [newKey]));
  check('the friend who was connected finds nobody there', await status(bo2, 'Ann isn’t online'), await bo2.locator('body').innerText().then((t) => t.slice(0, 120)));

  // Bo opens the new link in the tab that shows the old room: only the hash changes.
  await bo2.evaluate((hash) => (location.hash = hash), newLink.slice(newLink.indexOf('#')));
  check('the new link shows the invite in an open tab', await shows(bo2, 'Ann saved you a seat'));
  check('the saved room is kept until Join', (await saved(bo2)).key === key && (await bo2.locator('#invite-name').inputValue()) === 'Robert');
  check('it says that this is a new link to the same room', await says(bo2, 'This is the new link to your room with Ann', 2000));
  await bo2.getByRole('button', { name: 'Not now' }).press('Enter');
  check('Not now keeps the old room', (await status(bo2, 'Ann isn’t online')) && (await saved(bo2)).key === key);
  await bo2.goto(newLink);
  await shows(bo2, 'Ann saved you a seat');
  await bo2.keyboard.press('Enter');
  check('after Join both are in the new room', (await status(bo2, 'Connected to Ann')) && (await ann.getByRole('button', { name: 'To the lobby' }).press('Enter').then(() => status(ann, 'Connected to Robert'))));
  check('and it replaced the saved one', (await saved(bo2)).key === newKey && same(await listed(bo2), [newKey]), (await listed(bo2)).length);

  check('the address bars hold no key', noKeyIn(await address(ann)) && noKeyIn(await address(bo2)));
}

/** Each made a room, and each opens the other's link: they end up in one of the two. */
async function crossing() {
  const browser = await chrome();
  const [annsLaptop, bosLaptop] = [await laptop(browser, 'Ann'), await laptop(browser, 'Bo')];
  const [a, b] = await Promise.all([makeRoom(annsLaptop, 'Ann', 'Bo', ''), makeRoom(bosLaptop, 'Bo', 'Ann', '')]);
  const [ann, bo] = await Promise.all([open(annsLaptop, b.link), open(bosLaptop, a.link)]);
  await Promise.all([a.page.close(), b.page.close()]);
  await Promise.all([ann, bo].map(async (p) => { await shows(p, 'saved you a seat'); await p.keyboard.press('Enter'); }));
  check('crossed: each waits in the other’s room', (await until(async () => (await saved(ann)).key === b.key && (await saved(bo)).key === a.key, 5000)));
  const t0 = Date.now();
  check('and they still find each other', (await status(ann, 'Connected to Bo', 45_000)) && (await status(bo, 'Connected to Ann', 45_000)), `${Date.now() - t0} ms`);
  const key = [a.key, b.key].sort()[0];
  check('in one of the two rooms, with the other in the list', (await saved(ann)).key === key && (await saved(bo)).key === key && (await listed(ann)).length === 2 && (await listed(bo)).length === 2);
  const [stays, moved, name] = key === b.key ? [ann, bo, 'Ann'] : [bo, ann, 'Bo'];
  check('the one who was moved is told', (await says(moved, `${name} was waiting in this room, so you’re in it now too.`, 3000)) && !(await stays.locator('body').innerText()).includes('was waiting in this room'));
  if (process.env.SHOTS) await moved.screenshot({ path: path.join(process.env.SHOTS, 'moved.png') });
  await sleep(12_000);
  check('and they stay together', (await status(ann, 'Connected to Bo', 500)) && (await status(bo, 'Connected to Ann', 500)) && !(await moved.locator('body').innerText()).includes('was waiting in this room'));
}

/** Several rooms: the list in the lobby, the first screen with its doors, links into rooms, removing. */
async function several() {
  const browser = await chrome();
  const [annsLaptop, bosLaptop] = [await laptop(browser, 'Ann'), await laptop(browser, 'Bo')];
  const { page: ann, link: newLink, key: newKey } = await makeRoom(annsLaptop, 'Ann', 'Robert', '');
  await ann.getByRole('button', { name: 'To the lobby' }).press('Enter');
  const bo2 = await open(bosLaptop, newLink);
  await shows(bo2, 'Ann saved you a seat');
  await bo2.keyboard.press('Enter');
  check('Ann and Robert are together', (await status(bo2, 'Connected to Ann')) && (await status(ann, 'Connected to Robert')));

  // Another room beside this one, from the list.
  const chats = (page) => page.evaluate(async () => (await indexedDB.databases()).filter((d) => d.name.startsWith('popcornsync-chat-')).length);
  const row = (page, name) => page.locator('.room').filter({ hasText: new RegExp(name, 'i') });
  await ann.getByRole('button', { name: 'Rooms', exact: true }).press('Enter');
  check('the list says which room you are in', await until(async () => (await ann.locator('.room').count()) === 1 && (await row(ann, 'Robert').innerText()).includes('You’re in this one'), 3000));
  await ann.getByRole('button', { name: 'Make a new room' }).press('Enter');
  const field = (id) => ann.locator(`#new-${id}`);
  check('it asks who it is for, with your own name filled in', (await field('you').inputValue()) === 'Ann' && (await field('them').inputValue()) === '' && (await field('note').inputValue()) === '');
  await field('you').fill('  ');
  await field('you').press('Enter');
  check('not without a name', (await ann.locator('#new-empty').count()) === 1 && (await saved(ann)).key === newKey && (await ann.evaluate(() => document.activeElement?.id)) === 'new-you');
  await field('you').fill('Annie');
  await field('them').fill('Cyrus');
  await field('note').fill('Saturday then');
  await field('note').press('Enter');
  check('another room shows its link', await shows(ann, 'send Cyrus the link'));
  const thirdKey = (await saved(ann)).key;
  keys.add(thirdKey);
  const thirdLink = await ann.locator('#invite-link').inputValue();
  check('made with what was typed, and nothing of the first room', thirdLink.replace(/&d=[\w-]{22}(?=&)/, '').endsWith(`#k=${thirdKey}&n=Annie&t=Cyrus&m=Saturday%20then`), thirdLink.slice(thirdLink.indexOf('&')));
  check('the first room stays in the list', same(await listed(ann), [thirdKey, newKey]));
  await ann.getByRole('button', { name: 'To the lobby' }).press('Enter');
  await status(ann, 'Cyrus isn’t here yet');
  await ann.getByRole('button', { name: 'Rooms', exact: true }).press('Enter');
  await ann.evaluate(() => navigator.clipboard.writeText(''));
  await ann.getByRole('button', { name: 'Copy the link to the room with Robert' }).press('Enter');
  check('the other room’s link is copied from the list', await until(async () => (await ann.evaluate(() => navigator.clipboard.readText())) === newLink, 3000));
  await ann.getByRole('button', { name: 'Open the room with Robert' }).press('Enter');
  check('one press goes back into the other room', (await status(ann, 'Connected to Robert')) && (await status(bo2, 'Connected to Ann')) && (await saved(ann)).key === newKey);
  check('and the panel is closed', (await ann.locator('aside.panel').count()) === 0);

  // A link into a room of this laptop, and one into a room it doesn't have.
  await ann.goto(thirdLink);
  check('a link to a room in the list opens at once', (await status(ann, 'Cyrus isn’t here yet')) && (await address(ann)) === app && (await saved(ann)).role === 'maker');
  await bo2.evaluate((hash) => (location.hash = hash), thirdLink.slice(thirdLink.indexOf('#')));
  check('another room’s link shows its invite', (await shows(bo2, 'Annie saved you a seat')) && (await says(bo2, 'Your room with Ann stays in your list of rooms.', 2000)));
  await bo2.locator('#invite-name').fill('Robert');
  await bo2.keyboard.press('Enter');
  check('both are in that one', (await status(bo2, 'Connected to Annie')) && (await status(ann, 'Connected to Robert')));
  check('and the first room stays in both lists', same(await listed(bo2), [thirdKey, newKey]) && same(await listed(ann), [thirdKey, newKey]));

  // Removing one.
  await until(async () => (await chats(ann)) === 2, 5000);
  const before = await chats(ann);
  await ann.getByRole('button', { name: 'Rooms', exact: true }).press('Enter');
  check('the room you are in cannot be removed', (await ann.getByRole('button', { name: /^Remove the room/ }).count()) === 1);
  await ann.getByRole('button', { name: /^Remove the room/ }).press('Enter');
  check('removing asks first, on the safe choice', (await focused(ann)) === 'Keep it', await focused(ann));
  await ann.keyboard.press('Enter');
  check('which keeps it', (await listed(ann)).length === 2);
  await ann.getByRole('button', { name: /^Remove the room/ }).press('Enter');
  await ann.getByRole('button', { name: 'Remove it' }).press('Enter');
  check('then it is gone, with its chat history', (await until(async () => (await ann.locator('.room').count()) === 1 && (await chats(ann)) === before - 1, 5000)) && same(await listed(ann), [thirdKey]), { before, after: await chats(ann) });
  await ann.reload();
  check('and stays gone', (await status(ann, 'Connected to Robert')) && same(await listed(ann), [thirdKey]));

  // The first screen, with two rooms in the list.
  const hall = await open(bosLaptop);
  await shows(hall, 'your rooms');
  const lit = () => hall.evaluate(() => document.querySelector('.door[data-on]')?.dataset.room ?? null);
  check('both rooms are there, the last one used first', same(await hall.locator('.door').evaluateAll((all) => all.map((d) => d.dataset.room)), [thirdKey, newKey, 'new']) && (await lit()) === null);
  await hall.mouse.move(5, 5);
  await hall.getByRole('button', { name: 'Go into the room with Ann', exact: true }).hover();
  check('the door pointed at lights up, only that one', (await until(async () => (await lit()) === newKey, 2000)) && (await hall.locator('.door[data-on]').count()) === 1);
  await hall.mouse.move(5, 5);
  check('and goes dark again', await until(async () => (await lit()) === null, 2000));
  await hall.getByRole('button', { name: 'Join with a link' }).click();
  await hall.locator('#home-link').fill('nonsense');
  await hall.keyboard.press('Enter');
  check('a wrong link is refused', (await until(async () => (await hall.locator('#home-link-error').count()) === 1, 2000)) && (await hall.locator('#home-link').count()) === 1);
  await hall.keyboard.press('Escape');
  await hall.getByRole('button', { name: 'Make a new room' }).click();
  check('the last door asks who the room is for', (await hall.locator('#new-you').inputValue()) === 'Robert' && (await hall.locator('#new-them').inputValue()) === '');
  await hall.keyboard.press('Escape');
  check('Esc closes it, and the focus returns', (await hall.getByRole('alertdialog').count()) === 0 && (await hall.evaluate(() => document.activeElement?.getAttribute('aria-label'))) === 'Make a new room');
  await hall.getByRole('button', { name: 'Go into the room with Ann', exact: true }).focus();
  await hall.getByRole('button', { name: 'Remove the room with Ann', exact: true }).press('Enter');
  await hall.getByRole('button', { name: 'Remove it' }).press('Enter');
  check('a room can be removed here too, and the focus stays on a door', (await until(async () => same(await listed(hall), [thirdKey]) && (await hall.locator('.door').count()) === 2, 3000)) && (await until(() => hall.evaluate(() => document.activeElement?.classList.contains('door__go')), 2000)));
  check('the other tab stays in its room', await status(bo2, 'Connected to Annie', 2000));
  await hall.close();
  // macOS has a wider marquee font than Windows, so the letters are measured. Here the ticket is made narrower.
  await bo2.evaluate((css) => { const s = new CSSStyleSheet(); s.replaceSync(css); document.adoptedStyleSheets.push(s); }, '.long { grid-template-columns: 118px 1fr 250px !important; }');
  const onTicket = () => bo2.evaluate(() => {
    const name = document.querySelector('.long__end--a .long__name');
    const line = document.createRange();
    line.selectNodeContents(name);
    return { px: parseFloat(getComputedStyle(name).fontSize), lines: new Set([...line.getClientRects()].map((r) => Math.round(r.top))).size };
  });
  check('a name too wide for its ticket gets smaller letters, on one line', await until(async () => ((n) => n.px < 40 && n.px >= 20 && n.lines === 1)(await onTicket()), 3000), await onTicket());

  // The invited one gets a new link: the other's note is not theirs to send.
  await bo2.getByRole('button', { name: 'Settings (S)' }).click();
  await bo2.getByRole('tab', { name: 'Room and chat' }).click();
  await bo2.getByRole('button', { name: 'Get a new link' }).click();
  await bo2.getByRole('alertdialog').getByRole('button', { name: 'Get a new link' }).click();
  await shows(bo2, 'send Annie the link');
  keys.add((await saved(bo2)).key);
  const bosLink = await bo2.locator('#invite-link').inputValue();
  check('a new link by the invited one has their name and no note', bosLink.endsWith('&n=Robert&t=Annie'), bosLink.slice(bosLink.indexOf('&')));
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
  check('with no room saved there is nothing to go back to', (await page.getByRole('button', { name: 'Not now' }).count()) === 0);
  await page.keyboard.type('Cy');
  await page.keyboard.press('Enter');
  check('joining alone waits', await status(page, 'Your friend isn’t online'));

  await page.evaluate((hash) => (location.hash = hash), `#k=${other}&n=Dee`);
  check('a second room’s link shows its invite', await shows(page, 'Dee saved you a seat'));
  await page.goto(app);
  check('and without Join the first room stays', (await status(page, 'Your friend isn’t online')) && (await saved(page)).key === key);

  await page.evaluate(() => localStorage.setItem('popcornsync.room', '{"v":1,"key":"nope"}'));
  await page.reload();
  check('with a broken saved record the list still has the room', (await shows(page, 'your rooms')) && (await page.locator('.door').count()) === 2);
  await page.locator('.door__go').first().focus();
  await page.getByRole('button', { name: /^Remove the room/ }).click();
  await page.getByRole('button', { name: 'Remove it' }).click();
  check('with the last room removed it starts anew', await shows(page, 'movie night from two homes'));
  await page.evaluate(() => localStorage.setItem('popcornsync.rooms', '{"v":1,"rooms":[{"key":"nope"}]}'));
  await page.reload();
  check('a broken list counts as none', await shows(page, 'movie night from two homes'));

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
  const s2 = await open(safari);
  check('without an invite Safari gets the front page', await shows(s2, 'movie night from two homes'));
  await s2.locator('[data-make]').first().click();
  check('and is told to use Chrome once a room is wanted, with nothing about an invite', (await shows(s2, 'open this in chrome')) && !(await says(s2, 'your invite', 300)));
  await s2.goBack();
  check('Back leads to the front page', await shows(s2, 'movie night from two homes'));

  const phone = await laptop(browser, 'Pia', { viewport: { width: 390, height: 780 }, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1' });
  const p = await open(phone, link);
  check('a phone is told to use a laptop', await shows(p, 'open this on your laptop'));
  check('and is given the whole link', (await p.locator('#invite-link').inputValue()) === link);
  check('and nothing is cut off on its screen', await p.evaluate(() => document.documentElement.scrollWidth <= innerWidth), await p.evaluate(() => document.documentElement.scrollWidth));
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/phone.png` });

  const p2 = await open(phone);
  check('without an invite a phone gets the front page', await shows(p2, 'movie night from two homes'));
  check('with no way to make a room there', (await p2.locator('[data-make]').count()) === 0);
  if (process.env.SHOTS) await p2.screenshot({ path: `${process.env.SHOTS}/phone-plain.png` });

  const ordinary = await laptop(browser, 'Fay', { playable: 'ordinary' });
  check('a laptop that plays ordinary movies but no 4K HDR gets the invite', await shows(await open(ordinary, link), 'Ann saved you a seat'));
  await ordinary.close();

  const slow = await laptop(browser, 'Flo', { playable: false });
  const f = await open(slow, link);
  check('a laptop that can’t play any movie is told before joining', await shows(f, 'can’t play the movies yet'));
  check('with what was checked', await says(f, 'Movie files', 2000));
  await f.keyboard.press('Enter');
  check('"Check again" says it still can’t', await says(f, 'Still can’t play it.', 3000));
  check('Join anyway leads to the invite', (await tabTo(f, 'Join anyway')) && (await f.keyboard.press('Enter').then(() => shows(f, 'Ann saved you a seat'))));
  await f.keyboard.type('Flo');
  await f.keyboard.press('Enter');
  check('and the lobby repeats the warning', await says(f, 'The movie won’t play on this laptop.', 10_000));

  // Two guests of one room link with each other, and then nobody is alone.
  await slow.close();
  const waiting = await laptop(browser, 'Gus');
  const g = await waiting.newPage();
  await g.clock.install();
  await g.goto(link);
  await shows(g, 'Ann saved you a seat');
  await g.keyboard.type('Gus');
  await g.keyboard.press('Enter');
  check('alone in the room', await status(g, 'Ann isn’t online'));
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
    await page.locator('[data-make]').first().click();
    await page.locator('#setup-you').fill('Ida');
    await page.locator('#setup-them').fill(who);
    await page.locator('#setup-them').press('Enter');
    if (page === one) await shows(one, 'send Jo the link');
    if (page === one) {
      keys.add((await saved(one)).key);
      check('a tab that was still asking shows the room just made', (await shows(two, 'your rooms')) && (await two.getByRole('button', { name: 'Go into the room with Jo' }).count()) === 1);
      await two.evaluate(() => localStorage.clear());
      await two.reload();
      await shows(two, 'movie night from two homes');
    }
  }
  await shows(two, 'send Kim the link');
  keys.add((await saved(two)).key);
  check('the first tab lets go of a room that is no longer kept', await shows(one, 'open in another tab'));
}

/** The front page: its door opens, both halves of the room run as one, on a laptop and on a phone, and its ways out. */
async function front() {
  const browser = await chrome();
  const page = await open(await laptop(browser, 'Lea'));
  await shows(page, 'movie night from two homes');
  const roomPicture = (p) => p.evaluate(() => document.querySelector('.fp-inside > canvas, .ph-room canvas').toDataURL());
  const moves = async (p) => { const a = await roomPicture(p); await sleep(400); return a !== await roomPicture(p); };
  const isOpen = (p) => p.locator('.fp-inside[data-open], .ph-door[data-open]').count();
  check('the front page’s door opens by itself', await until(async () => (await isOpen(page)) === 1, 3000));
  check('the film runs behind it', await until(() => moves(page), 5000));
  const plays = page.locator('.fp-plate [data-play]');
  // The words stay for 1.8 s, which a slow runner can miss: so they are written down as they come.
  await page.evaluate(() => {
    const seen = (window.toldThere = ['', '']);
    const look = () => document.querySelectorAll('.fp-plate').forEach((plate, i) => { seen[i] ||= plate.querySelector('em')?.textContent ?? ''; });
    new MutationObserver(look).observe(document.body, { subtree: true, childList: true, characterData: true });
  });
  await plays.nth(1).press('Enter');
  await until(async () => (await page.evaluate(() => window.toldThere)).some(Boolean), 3000);
  const told = await page.evaluate(() => window.toldThere);
  check('a pause on one side pauses both, and says who it was', same(told, ['', 'Alex paused']) && same(await plays.allInnerTexts(), ['Play on both', 'Play on both']) && !(await moves(page)), told);
  const before = await roomPicture(page);
  await page.locator('.fp-plate [data-pop]').first().click();
  check('popcorn flies, also while it is paused', await until(async () => (await roomPicture(page)) !== before, 1500));
  check('and is cleared away', await until(async () => (await roomPicture(page)) === before, 6000));
  await page.locator('.fp-inside > canvas').click({ position: { x: 200, y: 300 } });
  check('a click on the picture goes on', await until(() => moves(page), 3000));
  await page.evaluate(() => scrollTo(0, document.documentElement.scrollHeight));
  await sleep(300);
  check('out of sight it stands still', !(await moves(page)));

  await page.evaluate(() => scrollTo(0, 0));
  await page.locator('[data-make]').first().click();
  check('the form has the focus in the name field', await until(async () => (await focused(page)) === 'input#setup-you', 3000), await focused(page));
  await page.reload();
  check('a reload stays at the form', await shows(page, 'a room for two'));
  await page.goBack();
  check('Back leads to the front page', await shows(page, 'movie night from two homes'));
  await page.getByRole('button', { name: 'Join with a link' }).click();
  const key = generateKey();
  keys.add(key);
  await page.keyboard.type(formatKey(key));
  await page.keyboard.press('Enter');
  check('a pasted key opens its invite', await shows(page, 'someone saved you a seat'));

  const calm = await open(await laptop(browser, 'Mo', { reducedMotion: 'reduce' }));
  await shows(calm, 'movie night from two homes');
  check('with reduced motion the door is open and the film waits for a press', (await isOpen(calm)) === 1 && !(await moves(calm)) && (await calm.getByRole('button', { name: 'Play on both' }).count()) === 2);

  const [legal] = await Promise.all([calm.context().waitForEvent('page'), calm.getByRole('link', { name: 'Privacy' }).click()]);
  check('the privacy page opens beside it', await until(async () => (await legal.locator('h1').innerText()).toLowerCase() === 'privacy', 5000));
  await legal.goto(`${base}credits.html`);
  const [all] = await Promise.all([legal.waitForResponse((r) => r.url().endsWith('licences.txt')), legal.getByRole('link', { name: 'All licences' }).click()]);
  const words = await all.text();
  check('the credits lead to every licence', all.ok() && ['react 1', 'trystero 0', 'FFmpeg', 'x264', 'GNU AFFERO GENERAL PUBLIC LICENSE', 'GNU LESSER GENERAL PUBLIC LICENSE', 'GNU GENERAL PUBLIC LICENSE'].every((w) => words.includes(w)), words.slice(0, 200));
  await legal.goto(`${base}privacy.html`);
  check('and leads back', await legal.locator('.home a').click().then(() => shows(legal, 'movie night from two homes')));
  const card = await calm.evaluate(() => Object.fromEntries([...document.querySelectorAll('meta[property^="og:"]')].map((m) => [m.getAttribute('property'), m.content])));
  const picture = await fetch(`${base}${new URL(card['og:image']).pathname.slice(1)}`);
  check('the picture for shared links is there', picture.headers.get('content-type') === 'image/png' && (await picture.arrayBuffer()).byteLength > 20_000, card);

  const iphone = { viewport: { width: 390, height: 664 }, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 19_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/19.0 Mobile/15E148 Safari/604.1' };
  const pocket = await laptop(browser, 'Pia', iphone);
  await pocket.addInitScript(() => { navigator.share = async (what) => { window.shared = what; }; });
  const p = await open(pocket);
  await shows(p, 'movie night from two homes');
  const inSight = await p.evaluate(() => [...document.querySelectorAll('.ph-half, .ph-floor [data-send]')].map((e) => { const b = e.getBoundingClientRect(); return b.top >= 0 && b.bottom <= innerHeight && b.left >= 0 && b.right <= innerWidth; }));
  check('a phone shows the room behind the door and the button without scrolling', same(inSight, [true, true, true]), inSight);
  check('the door opens by itself', await until(async () => (await isOpen(p)) === 1, 3000));
  check('the film runs in the room', await moves(p));
  await p.locator('.ph-half button').nth(1).tap();
  const chips = await p.locator('.ph-chip').allInnerTexts();
  check('a tap on their half pauses it, and says who it was', same(chips, ['Alex paused']) && !(await moves(p)), chips);
  await p.locator('.ph-half button').first().tap();
  check('a tap on the other half goes on', await until(() => moves(p), 3000));
  check('the headline stays in its two lines in a wider font', await p.evaluate(async () => {
    const h = document.querySelector('h1');
    h.style.fontFamily = 'Arial Black, Arial';
    dispatchEvent(new Event('resize'));
    return h.children.length === 2 && [...h.children].every((l) => l.offsetWidth <= h.clientWidth);
  }));
  await p.locator('[data-send]').first().tap();
  check('"Share the link" shares the plain address', (await p.evaluate(() => window.shared?.url)) === base);
  if (process.env.SHOTS) await p.screenshot({ path: `${process.env.SHOTS}/front-phone.png` });

  const inApp = await laptop(browser, 'Rae', iphone);
  await inApp.addInitScript(() => { Object.defineProperty(Navigator.prototype, 'share', { value: undefined }); });
  const q = await open(inApp);
  await q.locator('[data-send]').first().tap();
  check('without a share menu it copies the address, and says so', (await says(q, 'Link copied.', 2000)) && (await q.evaluate(() => navigator.clipboard.readText())) === base);
  await q.evaluate(() => { navigator.clipboard.writeText = async () => { throw new Error('no'); }; });
  await q.locator('[data-send]').first().tap();
  check('and with no clipboard either it shows the address', await says(q, base, 2000));
}

/** The plain address shows the designed app; ?dev=1 the dev panels, as they were. */
async function panels() {
  const browser = await chrome();
  const plain = await open(await laptop(browser, 'plain'), base);
  check('the plain address shows the designed app', await until(async () => (await plain.locator('.fp-inside').count()) === 1));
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
  const all = { together, several, links, troubles, twoTabs, panels, crossing, front };
  const only = process.argv.slice(2);
  const parts = await Promise.allSettled(Object.entries(all).filter(([n]) => !only.length || only.includes(n)).map(([, f]) => f()));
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
