// The door (?ui=1, src/net/door.ts) in headless Chrome, everyone with a profile of their own: asked once and
// known from then on, kept out and knocking again, another laptop during a movie, and the two ways in that a
// stranger with the room's link had before there was a door. The relays are a stand-in on this machine, the movie
// night-check's. And two people whose networks let nothing straight through, until they do (`blocked`).
// Run after `npm run build`; about a minute and a half. SHOTS=<folder> takes pictures.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { buildSyntheticMkv } from '../src/test/synthMkv.ts';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4226);
const base = `http://localhost:${port}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let server;
let browser;
const errors = [];
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${ok || detail === '' ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
};
async function until(fn, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn().catch(() => false)) return true;
    if (Date.now() > end) return false;
    await sleep(100);
  }
}
const text = (page) => page.locator('body').innerText().then((s) => s.replace(/\s+/g, ' ').toLowerCase());
const says = (page, words, ms) => until(async () => (await text(page)).includes(words.toLowerCase()), ms);
const linked = (page) => page.evaluate(() => window.popcornNight?.state()?.synced ?? false);
const both = (a, b, ms) => until(async () => (await linked(a)) && (await linked(b)), ms);
const button = (page, name) => page.getByRole('button', { name, exact: true });
const plate = (page) => page.locator('.plate').first().innerText({ timeout: 3000 });
const ticket = (page) => page.locator('dialog.knock');
const pic = (page, name) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `door-${name}.png`) }) : undefined);

/** Nostr relays, as far as the page needs them: what one says goes to all who asked about it. */
function relays() {
  const open = new Map();
  return (ws) => {
    const subs = open.get(ws.url()) ?? open.set(ws.url(), new Set()).get(ws.url());
    const later = (fn) => setTimeout(() => { try { fn(); } catch { /* gone */ } }, 30);
    const drop = (id) => { for (const s of subs) if (s.ws === ws && (id === undefined || s.id === id)) subs.delete(s); };
    ws.onMessage((data) => {
      const [type, a, b] = JSON.parse(data);
      if (type === 'CLOSE') drop(a);
      if (type === 'REQ') {
        drop(a);
        subs.add({ ws, id: a, topics: b['#x'] });
        later(() => ws.send(JSON.stringify(['EOSE', a])));
      }
      if (type === 'EVENT') {
        later(() => ws.send(JSON.stringify(['OK', a.id, true, ''])));
        const topic = a.tags.find((g) => g[0] === 'x')[1];
        for (const s of subs) if (s.topics.includes(topic)) later(() => s.ws.send(JSON.stringify(['EVENT', s.id, a])));
      }
    });
    ws.onClose(() => drop());
  };
}
function videoSupport() {
  const real = window.MediaSource?.isTypeSupported.bind(window.MediaSource);
  if (real) window.MediaSource.isTypeSupported = (type) => /hvc1|hev1|mp4a/.test(type) || real(type);
  if (navigator.mediaCapabilities) navigator.mediaCapabilities.decodingInfo = async () => ({ supported: true, smooth: true, powerEfficient: true });
  window.popcornStandIn = { speed: 10e6, duration: 600, size: [3840, 1608] };
}
function world() {
  const relay = relays();
  /** A new laptop: a browser profile of its own. */
  const laptop = async (who, init) => {
    const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: process.env.SHOTS ? 1.5 : 1 });
    await context.addInitScript(videoSupport);
    if (init) await context.addInitScript(init);
    await context.routeWebSocket(/^wss:/, relay);
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`${who} console: ${m.text()}`); });
    return page;
  };
  const make = async (page) => {
    await page.goto(`${base}?ui=1`);
    await page.locator('[data-make]').first().click();
    await page.locator('#setup-you').fill('Ann');
    await page.keyboard.press('Tab');
    await page.keyboard.type('Bo');
    await page.keyboard.press('Enter');
    await until(async () => (await page.locator('#invite-link').inputValue()).includes('d='));
    return page.locator('#invite-link').inputValue();
  };
  const join = async (page, link, name = 'Bo') => {
    await page.goto(link);
    await page.locator('#invite-name').fill(name, { timeout: 15_000 });
    await page.locator('#invite-name').press('Enter');
  };
  return { laptop, make, join };
}
const letIn = (page) => page.locator('[data-let-in]').click({ timeout: 15_000 });

async function asked(film) {
  const w = world();
  const [ann, bo] = await Promise.all([w.laptop('Ann'), w.laptop('Bo')]);
  const link = await w.make(ann);
  await w.join(bo, link);
  check('Ann is asked, also with the link still on her screen', await says(ann, 'Bo is at the door'));
  check('Bo waits outside', await says(bo, 'Ann has to let you in'));
  check('both see the same three figures', (await plate(ann)) === (await plate(bo)) && /^[1-9]\d\d$/.test(await plate(bo)), [await plate(ann), await plate(bo)]);
  check('nothing is pressed by a key typed at that moment', await ann.keyboard.press('Space').then(() => ann.keyboard.press('Enter')).then(() => sleep(300)).then(() => ticket(ann).isVisible()));
  check('the tab says so', (await ann.title()) === 'Bo is at the door');
  check('and they are not linked', !(await linked(ann)) && !(await linked(bo)));
  await pic(bo, 'outside');
  await button(ann, 'Keep it shut').click();
  check('no: the door stays shut', (await says(bo, 'The door stayed shut')) && !(await ticket(ann).isVisible()));
  await pic(bo, 'shut');
  await ann.getByRole('button', { name: /to the lobby/i }).click();
  check('Ann just waits on', await says(ann, 'Bo isn’t here yet'));
  await button(bo, 'Knock again').click();
  await ticket(ann).waitFor({ timeout: 15_000 });
  await sleep(400);
  await pic(ann, 'lobby');
  for (const [width, height] of [[1024, 560], [1536, 600], [700, 800]]) {
    await Promise.all([ann, bo].map((p) => p.setViewportSize({ width, height })));
    await sleep(200);
    const fits = await ann.evaluate(() => {
      const d = document.querySelector('dialog.knock');
      const r = d.getBoundingClientRect();
      return r.top >= 0 && r.bottom <= innerHeight && r.left >= 0 && r.right <= innerWidth && d.scrollHeight <= d.clientHeight + 1 && d.scrollWidth <= d.clientWidth + 1;
    });
    const outside = await bo.evaluate(() => document.documentElement.scrollHeight <= innerHeight && document.documentElement.scrollWidth <= innerWidth);
    check(`the ticket and the screen outside fit in ${width} x ${height}`, fits && outside, { fits, outside });
    await pic(bo, `outside-${width}`);
    await pic(ann, `lobby-${width}`);
  }
  await Promise.all([ann, bo].map((p) => p.setViewportSize({ width: 1280, height: 720 })));
  await letIn(ann);
  check('yes: they are in the room together', await both(ann, bo));
  check('and the tab has its name back', !(await ann.title()).includes('door'));

  await Promise.all([ann.reload(), bo.reload()]);
  check('after both reloaded nobody is asked', (await both(ann, bo)) && !(await ticket(ann).count()));
  await bo.close();
  await says(ann, 'Bo isn’t here yet', 20_000);
  const again = await bo.context().newPage();
  await again.goto(link);
  check('nor when Bo comes back another time', (await both(ann, again)) && !(await ticket(ann).count()));

  // A movie, and Bo's laptop is gone: they come back on another one.
  await ann.locator('.movie-input').setInputFiles([film]);
  await until(() => again.evaluate(() => window.popcornNight.state().movie !== null));
  await again.evaluate(() => window.popcornNight.setReady(true));
  await until(() => ann.evaluate(() => window.popcornNight.state().start.allowed));
  await ann.evaluate(() => window.popcornNight.start());
  await until(() => ann.evaluate(() => window.popcornNight.state().stage === 'watching'));
  await sleep(1500);
  await again.close();
  const other = await w.laptop('Bo');
  await sleep(5000); // their place is kept for a moment
  await w.join(other, link);
  const strip = ann.locator('.knock-strip');
  check('during a movie it is a strip', (await until(() => strip.isVisible(), 25_000)) && !(await ticket(ann).count()));
  await ann.mouse.move(400, 400);
  await sleep(400);
  await pic(ann, 'movie-controls');
  await ann.locator('.player-top__title').waitFor();
  await sleep(4500);
  await pic(ann, 'movie');
  const within = await ann.evaluate(() => {
    const [a, pic] = [document.querySelector('.knock-strip').getBoundingClientRect(), document.querySelector('.player__stage')];
    return { inPlayer: document.fullscreenElement ? document.fullscreenElement.contains(document.querySelector('.knock-strip')) : true, bottom: a.bottom, top: getComputedStyle(pic).getPropertyValue('--pic-top') };
  });
  check('that can be seen in full screen', within.inPlayer, within);
  await letIn(ann);
  check('and Bo is back in the movie', (await both(ann, other)) && (await until(() => other.evaluate(() => window.popcornNight.state().stage === 'watching'))));
}

/** With the link, and nothing else. */
async function stranger() {
  const w = world();
  const [ann, bo] = await Promise.all([w.laptop('Ann'), w.laptop('Bo')]);
  const link = await w.make(ann);
  await w.join(bo, link);
  await letIn(ann);
  await both(ann, bo);
  await ann.evaluate(() => window.popcornChat.send('a private thing'));
  await bo.close();
  await says(ann, 'Bo', 12_000);
  await sleep(5000);
  const cy = await w.laptop('stranger');
  await w.join(cy, link);
  check('a stranger who calls themself Bo is asked about', await until(() => ticket(ann).isVisible(), 25_000));
  await sleep(1500);
  check('and has seen and heard nothing', !(await linked(cy)) && !(await cy.evaluate(() => JSON.stringify(window.popcornChat?.messages() ?? []))).includes('private'));
  await cy.evaluate(() => window.popcornChat?.deleteAll());
  await sleep(500);
  check('and deletes nothing here', (await ann.evaluate(() => JSON.stringify(window.popcornChat.messages()))).includes('a private thing'));
  const back = await bo.context().newPage();
  await back.goto(link);
  check('Bo still walks in past them', await both(ann, back, 25_000));
  check('and the question is gone', await until(async () => !(await ticket(ann).count())));
}

/** A changed page that waits without a word, and then speaks with Bo's client id and Bo's own words. */
async function impostor() {
  const w = world();
  const [ann, bo] = await Promise.all([w.laptop('Ann'), w.laptop('Bo')]);
  const cy = await w.laptop('impostor', () => {
    window.met = [];
    const { send } = RTCDataChannel.prototype;
    const hook = (ch) => {
      if (window.met.some((x) => x.ch === ch)) return;
      const rec = { ch, heard: [] };
      window.met.push(rec);
      ch.addEventListener('message', (e) => {
        try {
          rec.heard.push(JSON.parse(e.data));
        } catch { /* not ours */ }
      });
    };
    window.speak = (ch, m) => send.call(ch, JSON.stringify({ v: 1, ...m }));
    // Its own door says one thing, the commit, so that the others show who they are; nothing after that.
    RTCDataChannel.prototype.send = function (d) {
      if (this.label !== 'popcornsync-control' || typeof d !== 'string') return send.call(this, d);
      hook(this);
      if (JSON.parse(d).k === 'commit') send.call(this, d);
    };
  });
  const link = await w.make(ann);
  await w.join(cy, link, 'Cy');
  await sleep(2500);
  await w.join(bo, link);
  await letIn(ann);
  check('someone silent in the room does not stop the two', await both(ann, bo, 25_000));
  const tried = await until(() => cy.evaluate(() => {
    const opens = window.met.map((x) => ({ x, open: x.heard.find((m) => m.k === 'open') }));
    const [a, b] = ['Ann', 'Bo'].map((n) => opens.find((o) => o.open?.name === n && o.x.ch.readyState === 'open'));
    if (!a || !b) return false;
    const { v: _v, ...asBo } = b.open;
    window.speak(a.x.ch, asBo);
    window.speak(a.x.ch, { t: 'door', k: 'yes' });
    for (const t of ['hello', 'hello-ack']) window.speak(a.x.ch, { t, client: b.open.client, name: 'Bo', role: 'viewer', sid: 12345 });
    return true;
  }), 10_000);
  check('(the impostor got to try)', tried);
  await sleep(2500);
  check('taking Bo’s place while they are there gets nowhere', (await linked(ann)) && (await linked(bo)) && !(await cy.evaluate(() => window.met.some((x) => x.heard.some((m) => m.t === 'hello-ack' || m.k === 'yes')))));
}

/** A network that lets nothing straight through: every address the other side sends leads nowhere. */
function noWay() {
  const Real = window.RTCPeerConnection;
  const away = (s) => (window.wayOpen ? s : s.replace(/(candidate:\S+ \d+ \w+ \d+ )\S+ \d+/g, '$1192.0.2.1 9'));
  window.RTCPeerConnection = class extends Real {
    setRemoteDescription(d) {
      return super.setRemoteDescription({ type: d.type, sdp: away(d.sdp) });
    }
    addIceCandidate(c) {
      return super.addIceCandidate(c?.candidate ? { candidate: away(c.candidate), sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment } : c);
    }
  };
}
async function blocked(film) {
  const w = world();
  const [ann, bo] = await Promise.all([w.laptop('Ann', noWay), w.laptop('Bo', noWay)]);
  const link = await w.make(ann);
  await ann.getByRole('button', { name: /to the lobby/i }).click();
  await ann.locator('.movie-input').setInputFiles([film]);
  await w.join(bo, link);
  const story = async () => (await Promise.all([ann, bo].map((p) => p.evaluate(() => (window.popcornNight?.netLog?.() ?? [])
    .filter((e) => /near|status|attempt|retrying|signaling-error|relays$/.test(e.type)).map((e) => `${(e.at / 1000).toFixed(1)} ${e.type} ${e.data?.state ?? e.data?.phase ?? e.data?.open ?? ''}`).join(', '))))).join(' || ');
  const there = await Promise.all([says(ann, 'Connecting to Bo', 10_000), says(bo, 'Ann is online. Your laptops are finding a way', 10_000)]);
  check('no way through: at once both hear that the other one is there', there.every(Boolean), [there, there.every(Boolean) ? '' : await story()]);
  await pic(bo, 'linking');
  const began = Date.now();
  const told = await Promise.all([ann, bo].map((p) => says(p, 'Your laptops can’t reach each other', 50_000)));
  check('and what to do within 45 s', told.every(Boolean) && Date.now() - began < 45_000, [told, Math.round((Date.now() - began) / 1000), told.every(Boolean) ? '' : await story()]);
  await pic(ann, 'noroute');
  await pic(bo, 'noroute-bo');
  let gone = 0;
  const look = async () => { if (!(await text(ann)).includes('can’t reach each other')) gone++; };
  for (let i = 0; i < 15; i++) await look().then(() => sleep(1000));
  check('which stays while they try again', gone === 0, [gone, gone ? await story() : '']);
  await button(ann, 'Try again').click();
  check('Try again keeps the movie chosen before', (await says(ann, 'The Long Road', 3000)) && !(await text(ann)).includes('can’t reach each other'));
  check('and tries', await says(ann, 'Connecting to Bo', 15_000));
  await Promise.all([ann, bo].map((p) => p.evaluate(() => { window.wayOpen = true; })));
  check('with a way through they find each other by themselves', (await says(ann, 'Bo is at the door', 75_000)) && (await letIn(ann).then(() => both(ann, bo))));
  check('and the movie is there for both', await says(bo, 'The Long Road', 10_000));
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'door-check-'));
const started = Date.now();
try {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use; stop that server or pick another E2E_PORT`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok, 30_000))) throw new Error('vite preview did not come up');
  browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome', headless: process.env.E2E_HEADLESS !== '0',
    args: ['--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  const film = path.join(dir, 'The.Long.Road.2019.2160p.mkv');
  fs.writeFileSync(film, buildSyntheticMkv(6));
  const all = { asked: () => asked(film), stranger, impostor, blocked: () => blocked(film) };
  const parts = await Promise.allSettled((process.argv[2] ? [all[process.argv[2]]] : Object.values(all)).map((part) => part()));
  for (const p of parts) if (p.status === 'rejected') check('a part ran to the end', false, p.reason?.message?.split('\n').slice(0, 3).join(' | '));
  check('no page errors', errors.length === 0, errors);
} catch (e) {
  check('the check ran', false, e.message);
} finally {
  await browser?.close().catch(() => {});
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
console.log(`\n${failed ? `FAIL: ${failed} check(s)` : 'PASS'} in ${Math.round((Date.now() - started) / 1000)} s`);
process.exit(failed ? 1 : 0);
