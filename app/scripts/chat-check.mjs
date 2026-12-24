// Chat in real Chrome, two people with separate profiles: keys, pop-ups, history in IndexedDB over a
// reload, a second tab, swapped roles, full screen and delete for both. No movie and no window (set
// E2E_HEADLESS=0 to watch). Two independent parts, each with its own Chrome and room, run side by side.
// Run after `npm run build`; needs playwright-core. Takes about a minute.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4186);
const base = `http://localhost:${port}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
let failed = 0;
let server;
const browsers = [];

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
const texts = (page) => page.evaluate(() => window.popcornChat?.messages().map((m) => m.text) ?? null);
const linked = (page) => page.evaluate(() => window.popcornChat?.stats().linked === true);
const has = (page, text) => until(async () => (await texts(page))?.includes(text));
const panel = (page) => page.locator('.chat-panel');
const muted = (page) => page.evaluate(() => window.popcornVoice?.stats().muted ?? null);

/** Two people, each with a browser profile of their own, in a room of their own. */
async function people() {
  const room = `chat-${crypto.randomBytes(6).toString('hex')}`;
  const pass = crypto.randomBytes(12).toString('hex');
  const browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: process.env.E2E_HEADLESS !== '0',
    args: ['--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  browsers.push(browser);
  const [annsLaptop, bosLaptop] = await Promise.all([browser.newContext(), browser.newContext()]);
  const join = (page, name, role) => joinRoom(page, room, pass, name, role);
  const open = async (context, name, role) => {
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    await page.goto(`${base}?dev=1`);
    await join(page, name, role);
    return page;
  };
  const [ann, bo] = await Promise.all([open(annsLaptop, 'Ann', 'host'), open(bosLaptop, 'Bo', 'viewer')]);
  await met(ann, bo);
  return { ann, bo, annsLaptop, open, join };
}
async function joinRoom(page, room, pass, name, role) {
  const p = page.locator('section.stream-dev');
  await p.getByLabel('Room').fill(room);
  await p.getByLabel('Passphrase').fill(pass);
  await p.getByLabel('Name').fill(name);
  await p.getByLabel('Role').selectOption(role);
  await p.getByRole('button', { name: 'Join' }).click();
}
const met = async (a, b) => check('connected', await until(async () => (await linked(a)) && (await linked(b)), 60_000));

async function stop() {
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  server?.kill();
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void stop().then(() => process.exit(130)));

async function main() {
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok, 30_000))) throw new Error('vite preview did not come up');
  await Promise.all([screen(), history()]);
  check('no page errors', errors.length === 0, errors);
}

/** Keys, pop-ups, full screen, delete for both. */
async function screen() {
  const { ann, bo, join } = await people();

  // Keys, plain text, focus.
  await bo.bringToFront();
  const wasMuted = await muted(bo);
  await bo.keyboard.press('t');
  await bo.keyboard.type('<b>kmh</b> t', { delay: 20 });
  await bo.keyboard.press('Enter');
  check('T opens the box, Enter sends, the other side gets it', await has(ann, '<b>kmh</b> t'), await texts(ann));
  check('typing did not trigger shortcuts', (await muted(bo)) === wasMuted && (await panel(bo).locator('.chat-history').count()) === 0);
  const popup = ann.locator('.chat-popup .chat-text', { hasText: '<b>kmh</b> t' });
  check('it pops up over there, as plain text', (await until(async () => (await popup.count()) === 1)) && (await ann.locator('.chat-popup b').count()) === 0);
  await bo.keyboard.type('by button');
  await panel(bo).getByRole('button', { name: 'Send' }).click();
  await bo.keyboard.type('mh still in the box');
  check('after clicking Send, typing stays in the box', (await panel(bo).locator('.chat-box input').inputValue()) === 'mh still in the box');
  await bo.keyboard.press('Escape');
  check('Esc closes the box', (await bo.locator('.chat-box').count()) === 0);
  await has(ann, 'by button');

  // Full screen: the lane goes into the full-screen element.
  await ann.bringToFront();
  if (await ann.locator('.stage').count()) {
    await ann.keyboard.press('f');
    const full = await until(() => ann.evaluate(() => Boolean(document.fullscreenElement)), 3000);
    await bo.evaluate(() => window.popcornChat.send('in full screen'));
    check('pop-ups show in full screen', full && (await until(() => ann.evaluate(() => Boolean(document.fullscreenElement?.querySelector('.chat-popup'))))), { full });
    await ann.keyboard.press('t');
    check('so does the box, with the focus in it', await until(() => ann.evaluate(() => document.activeElement?.matches('.chat-box input') && document.fullscreenElement.contains(document.activeElement))));
    await ann.keyboard.press('Escape');
    await ann.evaluate(() => document.fullscreenElement && document.exitFullscreen());
  } else console.log('skip full screen: no stage on the page');

  // Delete for both, with its confirm step.
  await ann.bringToFront();
  await ann.keyboard.press('h');
  const dialog = panel(ann).getByRole('alertdialog');
  const ask = () => panel(ann).getByRole('button', { name: 'Delete chat history', exact: true }).click();
  const last = (await ann.locator('.stage').count()) ? 'in full screen' : null;
  if (last) await until(async () => (await texts(ann)).some((x) => x.includes(last))); // the list has just opened
  const all = await texts(ann);
  await ask();
  const focus = () => ann.evaluate(() => document.activeElement?.textContent?.slice(0, 40));
  check('the confirm step starts on "Keep them"', await until(async () => (await focus()) === 'Keep them', 3000), await focus());
  await ann.keyboard.press('Space');
  const kept = await until(async () => (await dialog.count()) === 0, 3000);
  check('Space there keeps them', kept && (await texts(ann)).length === all.length, { kept, focus: await focus(), before: all.length, now: (await texts(ann)).length });
  await ask();
  await ann.keyboard.press('Tab');
  await ann.keyboard.press('Enter');
  check('delete empties both sides', await until(async () => (await texts(ann)).length === 0 && (await texts(bo)).length === 0), [await texts(ann), await texts(bo)]);
  await bo.reload();
  await join(bo, 'Bo', 'host');
  await met(ann, bo);
  await sleep(2500);
  check('and it stays deleted after a reload', (await texts(ann)).length === 0 && (await texts(bo)).length === 0);
  const names = await bo.evaluate(async () => (await indexedDB.databases()).map((d) => d.name));
  check('the database name hides the room and passphrase', names.length === 1 && /^popcornsync-chat-[0-9a-f]{32}$/.test(names[0]), names);
}

/** Reload, a second tab, swapped roles. */
async function history() {
  const { ann: first, bo, annsLaptop, open, join } = await people();
  let ann = first;
  await bo.evaluate(() => window.popcornChat.send('one'));
  await ann.evaluate(() => window.popcornChat.send('two'));
  await has(ann, 'one');
  await has(bo, 'two');

  // A reload reads the history back from IndexedDB; a second tab waits its turn.
  const before = await texts(ann);
  await ann.reload();
  await join(ann, 'Ann', 'host');
  check('history survives a reload', await until(async () => JSON.stringify(await texts(ann)) === JSON.stringify(before)), await texts(ann));
  const ann2 = await open(annsLaptop, 'Ann', 'host');
  const use = ann2.getByRole('button', { name: 'Use this tab' });
  await use.waitFor({ timeout: 10_000 });
  check('a second tab has no chat while the first has the room', (await panel(ann2).count()) === 0);
  await use.click();
  check('taking the room over brings the history along', await until(async () => JSON.stringify(await texts(ann2)) === JSON.stringify(before)), await texts(ann2));
  check('and the first tab stops chatting', await until(async () => (await panel(ann).count()) === 0));
  await ann.close();
  ann = ann2;
  await met(ann, bo);
  await bo.evaluate(() => window.popcornChat.send('after the hand-over'));
  check('chat works after the hand-over', await has(ann, 'after the hand-over'));

  // Swapped roles keep the history.
  const all = await texts(ann);
  await Promise.all([ann, bo].map((p) => p.locator('section.stream-dev').getByRole('button', { name: 'Leave' }).click()));
  await sleep(500);
  await Promise.all([join(ann, 'Ann', 'viewer'), join(bo, 'Bo', 'host')]);
  await met(ann, bo);
  check('the history stays when they swap roles', JSON.stringify(await texts(ann)) === JSON.stringify(all) && JSON.stringify(await texts(bo)) === JSON.stringify(all));
}

const limit = setTimeout(() => {
  console.log('FAIL timed out');
  void stop().then(() => process.exit(1));
}, 180_000);
const t0 = Date.now();
await main().catch((e) => {
  failed++;
  console.log(`FAIL ${e.message}`);
});
clearTimeout(limit);
await stop();
console.log(`${failed ? 'FAIL' : 'PASS'}: chat in Chrome, ${Math.round((Date.now() - t0) / 1000)} s`);
process.exit(failed ? 1 : 0);
