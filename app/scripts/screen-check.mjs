// Sharing a screen (?ui=1) in headless Chrome, two people with separate profiles: a tab with a moving
// picture and sound goes from one to the other. Four independent parts, each with its own Chrome and room,
// side by side. Chrome's own window to choose a tab is answered by a switch. Run after `npm run build`;
// needs playwright-core. Under a minute. SHOTS=<dir> saves pictures of the screens.
//
//   node scripts/screen-check.mjs [showing|controls|ending|failing]     only that part
//   node scripts/screen-check.mjs numbers [720|1080|1440] [30|60]       what arrives, measured for 20 s
//   LINE=5g node scripts/screen-check.mjs numbers                       the same over a pretend line (net-emu.mjs)
import { letIn } from './let-in.mjs';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { EMU_CHROME_ARGS, LINES, startLine } from './net-emu.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4216);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let server;
const browsers = [];
let line = null;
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
const text = (page) => page.locator('body').innerText().then((s) => s.replace(/\s+/g, ' ').toLowerCase());
const says = (page, words, ms) => until(async () => (await text(page)).includes(words.toLowerCase()), ms);
const state = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const screen = (page) => page.evaluate(() => window.popcornNight?.screen() ?? null);
const is = (page, test, ms) => until(async () => test((await state(page))?.screen, await state(page)), ms);
const button = (page, name) => page.getByRole('button', { name, exact: true });
const shot = (page, name) => (process.env.SHOTS ? page.screenshot({ path: path.join(process.env.SHOTS, `${name}.png`) }) : undefined);

/** The page that is shared: pictures that move, letters, the time as squares, and a sound. */
const source = (w, h) => `<title>SHARED TAB</title><body style="margin:0;background:#000;overflow:hidden"><canvas id=c width=${w} height=${h} style="width:100vw;height:100vh"></canvas><script>
const x=c.getContext('2d');let n=0;const im=[];for(let i=0;i<40;i++)im.push([Math.random()*${w},Math.random()*${h},40+Math.random()*180,'hsl('+Math.random()*360+' 70% 50%)',Math.random()*8-4,Math.random()*8-4]);
window.drawn=0;function f(){const g=x.createLinearGradient(n%${w},0,${w},${h});g.addColorStop(0,'#224');g.addColorStop(1,'#a52');x.fillStyle=g;x.fillRect(0,0,${w},${h});for(const q of im){q[0]=(q[0]+q[4]+${w})%${w};q[1]=(q[1]+q[5]+${h})%${h};x.fillStyle=q[3];x.beginPath();x.arc(q[0],q[1],q[2],0,7);x.fill()}
x.fillStyle='#fff';x.font='28px Arial';for(let i=0;i<14;i++)x.fillText('The quick brown fox jumps over the lazy dog '+(n+i),40,80+i*48);
const ts=Math.floor((performance.timeOrigin+performance.now())%1048576);for(let i=0;i<20;i++){x.fillStyle=(ts>>i)&1?'#fff':'#000';x.fillRect(i*32,0,32,32)}n++;drawn++;requestAnimationFrame(f)}f();
const a=new AudioContext(),o=a.createOscillator();o.connect(a.destination);o.start();</script>`;

async function chrome() {
  const browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: process.env.E2E_HEADLESS !== '0',
    args: ['--mute-audio', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', ...(line ? EMU_CHROME_ARGS.filter((x) => !x.startsWith('--use-fake-ui')) : // that one would share Chrome's own test picture instead of the tab
        ['--disable-features=WebRtcHideLocalIpsWithMdns']), '--enable-gpu',
      '--auto-select-tab-capture-source-by-title=SHARED TAB'],
  });
  browsers.push(browser);
  return browser;
}

/** Ann makes a room, Bo joins; both in the lobby and linked, and there is a tab to share. */
async function room({ w = 1280, h = 720, tone = false } = {}) {
  const browser = await chrome();
  const laptop = async (who) => {
    const page = await (await browser.newContext({ viewport: { width: 1440, height: 900 }, permissions: ['microphone'] })).newPage();
    await page.addInitScript(letIn);
    if (line) await line.attach(page, who === 'Ann' ? 'a' : 'b');
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && !/^WebSocket connection to 'wss:/.test(m.text()) && !m.location().url.endsWith('favicon.ico') && errors.push(`${who}: ${m.text()} ${m.location().url}`));
    return page;
  };
  const [ann, bo] = [await laptop('Ann'), await laptop('Bo')];
  // Muted Chrome (nothing here is to be heard) also captures silence: a tone on the left takes its place.
  if (tone) await ann.addInitScript(() => {
    const real = navigator.mediaDevices.getDisplayMedia.bind(navigator.mediaDevices);
    navigator.mediaDevices.getDisplayMedia = async (o) => {
      const stream = await real(o);
      window.soundWasShared = stream.getAudioTracks().length;
      const a = new AudioContext();
      const [osc, left, out] = [a.createOscillator(), a.createStereoPanner(), a.createMediaStreamDestination()];
      left.pan.value = -1;
      osc.connect(left).connect(out);
      osc.start();
      for (const t of stream.getAudioTracks()) stream.removeTrack(t);
      stream.addTrack(out.stream.getAudioTracks()[0]);
      return stream;
    };
  });
  const tab = await (await browser.newContext({ viewport: { width: w, height: h } })).newPage();
  await tab.route('**/shared-tab', (r) => r.fulfill({ contentType: 'text/html', body: source(w, h) }));
  await tab.goto(`${base}shared-tab`);
  await ann.goto(app);
  await ann.locator('[data-make]').first().click();
  await ann.locator('#setup-you').fill('Ann');
  await ann.keyboard.press('Tab');
  await ann.keyboard.type('Bo');
  await ann.keyboard.press('Enter');
  const link = await ann.locator('#invite-link').inputValue({ timeout: 20_000 });
  await bo.goto(link);
  await bo.locator('#invite-name').press('Enter', { timeout: 20_000 });
  const synced = (page) => until(async () => (await state(page))?.synced, 40_000);
  await synced(ann);
  if (!(await ann.locator('.lobby').count())) await ann.goto(app);
  if (!(await synced(ann)) || !(await synced(bo))) throw new Error('the two never linked');
  return { browser, ann, bo, tab };
}

/** The viewer has the choices behind one button. */
async function askToShare(page) {
  const own = button(page, 'Choose something yourself');
  await own.or(button(page, 'Share your screen')).first().waitFor();
  if (await own.count()) await own.click();
  await button(page, 'Share your screen').click();
}

async function share(page, lines) {
  await askToShare(page);
  if (lines) for (const word of lines) await page.locator('dialog label', { hasText: word }).click();
  await button(page, 'Choose what to share').click();
}
const watching = (page, ms) => is(page, (s) => s?.role === 'watching' && s.live, ms);
/** The picture on the watching side is there and moves. */
const moves = (page) => page.evaluate(async () => {
  const v = document.querySelector('.player__video video');
  if (!v || !v.videoWidth) return false;
  const from = v.getVideoPlaybackQuality().totalVideoFrames;
  await new Promise((r) => setTimeout(r, 700));
  return v.getVideoPlaybackQuality().totalVideoFrames - from > 5;
});
/** How loud the shared sound is on the left and on the right, as it arrives. */
const loudness = (page) => page.evaluate(async () => {
  const stream = document.querySelector('.player__video video').srcObject;
  if (!stream.getAudioTracks().length) return null;
  const a = new AudioContext();
  const split = a.createChannelSplitter(2);
  a.createMediaStreamSource(stream).connect(split);
  const ears = [0, 1].map((i) => {
    const n = a.createAnalyser();
    split.connect(n, i);
    return n;
  });
  await new Promise((r) => setTimeout(r, 600));
  const out = ears.map((n) => {
    const d = new Float32Array(n.fftSize);
    n.getFloatTimeDomainData(d);
    return Math.sqrt(d.reduce((s, x) => s + x * x, 0) / d.length);
  });
  await a.close();
  return out;
});

async function showing() {
  const { ann, bo } = await room({ tone: true });
  check('both have the way in', (await says(ann, 'Your screen')) && (await says(bo, 'Choose something yourself')));
  await askToShare(ann);
  check('the dialog asks for the picture and the movement', (await says(ann, 'Movement')) && (await says(ann, 'those sites block sharing')));
  await shot(ann, 'dialog');
  await ann.keyboard.press('Escape');
  check('Esc closes it, and the focus is back', await until(() => ann.evaluate(() => !document.querySelector('dialog[open]') && document.activeElement?.getAttribute('aria-label') === 'Share your screen')));
  await share(ann);
  check('Ann is sharing', await is(ann, (s) => s?.role === 'sharing' && s.live && s.surface === 'browser'));
  check('Bo sees it by himself', await watching(bo));
  check('and it moves', await until(() => moves(bo)));
  let ears = null;
  await until(async () => (ears = await loudness(bo)) !== null && ears[0] > 0.02, 8000); // on a busy machine the sound comes a moment after the picture
  check('its sound goes along, in stereo', ears !== null && ears[0] > 0.02 && ears[1] < ears[0] / 10 && (await ann.evaluate(() => window.soundWasShared)) === 1, ears);
  check('the voices go on, on their own connection', await until(() => bo.evaluate(() => window.popcornVoice.stats().linked)));
  // Four parts share one browser here, and a crowded line makes the picture smaller. It has to come back by itself.
  const since = Date.now();
  check('Ann reads what Bo gets', await until(async () => /\d+p, \d+ fps/.test(await text(ann))), await screen(ann));
  check('and it is, or gets back to, the full size', await says(ann, '1080p, ', 60_000), await screen(ann));
  if (Date.now() - since > 3000) console.log(`     full size after ${Math.round((Date.now() - since) / 1000)} s`);
  await sleep(1500);
  await shot(ann, 'sharing');
  await bo.mouse.move(700, 500);
  await sleep(300);
  await shot(bo, 'watching');

  await ann.locator('.stage label', { hasText: '30 fps' }).click();
  check('30 fps reaches Bo without a new connection', (await is(bo, (s) => s.quality.fps === 30 && s.live)) && (await until(async () => {
    const r = await screen(bo);
    return r.fps > 20 && r.fps < 34;
  })), await screen(bo));
  await ann.locator('.stage label', { hasText: '60 fps' }).click();
  check('and 60 fps again', await until(async () => (await screen(bo)).fps > 36), await screen(bo));

  await bo.reload();
  check('Bo reloads, and the picture comes back by itself', (await watching(bo, 60_000)) && (await until(() => moves(bo))));
  await button(ann, 'Show something else').click();
  check('something else: the picture goes on', (await is(ann, (s) => s.version >= 2 && s.live)) && (await until(() => moves(bo))));
  await button(ann, 'Stop sharing').click();
  check('Stop: both are in the lobby', (await is(ann, (s) => s.role === null)) && (await is(bo, (s) => s.role === null)) && (await says(bo, 'Ann ended the screen sharing')));
  check('nothing is recorded any more', await ann.evaluate(() => window.popcornNight.screen().then((s) => !s.width)));
}

async function controls() {
  const { ann, bo } = await room();
  await share(ann);
  await watching(bo);
  // By itself when he pressed something a moment ago, else with F.
  if (!(await bo.evaluate(() => Boolean(document.fullscreenElement)))) await bo.keyboard.press('f');
  check('full screen', await until(() => bo.evaluate(() => document.fullscreenElement?.classList.contains('player'))));
  await bo.keyboard.press('ArrowDown');
  check('the arrows turn its volume down', await until(() => bo.evaluate(() => Math.abs(document.querySelector('.player__video video').volume - 0.9) < 0.01)));
  await bo.keyboard.press('m');
  check('M mutes the voice', await until(async () => (await state(bo)).muted));
  await bo.keyboard.press('d');
  check('D deafens', await until(async () => (await state(bo)).deaf));
  check('the screen’s sound stays on', await bo.evaluate(() => {
    const v = document.querySelector('.player__video video');
    return !v.muted && v.volume > 0.8 && !v.paused;
  }));
  await bo.keyboard.press('d');
  await bo.keyboard.press(' ');
  check('Space does not stop a live picture', await until(() => moves(bo), 4000));
  await bo.keyboard.press('t');
  await bo.keyboard.type('what is this?');
  await bo.keyboard.press('Enter');
  check('chat works from the picture', await says(ann, 'what is this?'));
  await bo.keyboard.press('Escape');
  await bo.keyboard.press('?');
  check('the list of keys has no play and no subtitles', (await says(bo, 'Volume of the shared screen')) && !(await text(bo)).includes('play or pause') && !(await text(bo)).includes('subtitles on'));
  await bo.keyboard.press('Escape');
  await bo.mouse.move(400, 300);
  check('the globe says how the picture is', (await until(async () => {
    await bo.mouse.move(400, 300);
    await bo.locator('.conn button').hover();
    await sleep(300);
    return /picture \d+p, \d\d fps/.test(await text(bo));
  })) && (await until(async () => /behind ann [\d.]+ s/.test(await text(bo)))), await text(bo));
  await shot(bo, 'globe');
  await bo.mouse.move(400, 300);
  check('the controls go away', await until(() => bo.evaluate(() => document.querySelector('.player').classList.contains('is-idle')), 9000));
  await shot(bo, 'idle');

  await bo.mouse.move(420, 320);
  await button(bo, 'Exit to the lobby').click();
  await button(bo, 'Keep watching').click();
  check('Keep watching: nothing changed', await watching(bo));
  await button(bo, 'Exit to the lobby').click();
  await button(bo, 'End for both').click();
  check('the one watching ends it for both', (await is(ann, (s) => s.role === null && s.endedByThem)) && (await is(bo, (s) => s.role === null)));
  check('and is out of full screen', await until(() => bo.evaluate(() => !document.fullscreenElement)));
}

/** For a step that waits for the two to find each other again: what each page says about it. */
const connection = (...pages) => Promise.all(pages.map((p) => p.evaluate(() => ({ screen: window.popcornNight?.state().screen?.role, linked: window.popcornNight?.state().linked, log: window.popcornNight?.netLog().slice(-14).map((e) => `${Math.round(e.at / 100) / 10} ${e.type} ${JSON.stringify(e.data ?? '')}`) }))));

async function ending() {
  const { ann, bo } = await room();
  await share(bo, ['720p', '30 fps']);
  check('the one who joined can share, too', (await is(bo, (s) => s?.role === 'sharing' && s.live)) && (await watching(ann)));
  check('with the picture he chose', await is(ann, (s) => s.quality.size === 720 && s.quality.fps === 30));
  await bo.reload();
  check('the one sharing reloads: it is over, and said', (await is(ann, (s) => s.role === null, 60_000)) && (await says(ann, 'Bo ended the screen sharing')), await connection(ann, bo));
  await until(async () => (await state(bo))?.synced, 40_000);
  await until(async () => (await state(ann))?.synced, 40_000);
  await askToShare(bo);
  check('the choice is kept', await bo.evaluate(() => [...document.querySelectorAll('dialog input:checked')].map((i) => i.value).join()) === '720,30');
  await bo.keyboard.press('Escape');
  // Both at the same moment: whoever is first shows, and Ann, who made the room, when it is a tie.
  for (const page of [ann, bo]) await askToShare(page);
  // The slower one's dialog may be gone before the click: they are watching already.
  await Promise.all([ann, bo].map((page) => button(page, 'Choose what to share').click({ timeout: 5000 }).catch(() => {})));
  const roles = async () => (await Promise.all([ann, bo].map(state))).map((s) => (s?.screen?.live ? s.screen.role : null)).join();
  check('both at once: one of them shows, the other watches', await until(async () => ['sharing,watching', 'watching,sharing'].includes(await roles())), await roles());
  const [shows, watches] = (await roles()) === 'watching,sharing' ? [bo, ann] : [ann, bo];
  await shows.context().close();
  check('the tab is closed: over', await is(watches, (s) => s.role === null, 40_000));
}

async function failing() {
  const { ann, bo } = await room();
  // Chrome's window cancelled, then a Mac that does not let Chrome record.
  const refuse = (page, message) => page.evaluate((m) => (navigator.mediaDevices.getDisplayMedia = async () => { throw new DOMException(m, 'NotAllowedError'); }), message);
  await refuse(ann, 'Permission denied');
  await share(ann);
  await sleep(500);
  check('Cancel in Chrome’s window: the dialog is still there, without a complaint', (await ann.locator('dialog[open]').count()) === 1 && !(await text(ann)).includes('isn’t allowed'));
  await refuse(ann, 'Permission denied by system');
  await button(ann, 'Choose what to share').click();
  check('a Mac that says no: what to do', await says(ann, 'Screen & System Audio Recording'));
  await shot(ann, 'mac');
  await ann.keyboard.press('Escape');
  await ann.evaluate(() => delete navigator.mediaDevices.getDisplayMedia);
  // The picture's connection breaks under both: a new one is made.
  await bo.evaluate(() => {
    const Real = RTCPeerConnection;
    window.made = [];
    window.RTCPeerConnection = class extends Real { constructor(...a) { super(...a); window.made.push(this); } };
  });
  await share(ann);
  await watching(bo);
  const lines = () => bo.evaluate(() => window.made.filter((pc) => pc.getReceivers().some((r) => r.track.kind === 'video')).length);
  const before = await lines();
  await bo.evaluate(() => window.made.filter((pc) => pc.getReceivers().some((r) => r.track.kind === 'video')).at(-1).close());
  check('a broken connection is replaced', (await until(async () => (await lines()) > before, 15_000)) && (await watching(bo)) && (await until(() => moves(bo))));
  // All of the only screen there is: this page would be in its own small picture, over and over.
  await button(ann, 'Stop sharing').click();
  await is(ann, (s) => s.role === null);
  await ann.evaluate(() => {
    const real = MediaStreamTrack.prototype.getSettings;
    MediaStreamTrack.prototype.getSettings = function () { return { ...real.call(this), displaySurface: 'monitor' }; };
    Object.defineProperty(window.screen, 'isExtended', { value: false, configurable: true });
  });
  await share(ann);
  check('all of the only screen: no picture of it in itself, and Bo sees it', (await says(ann, 'All of your screen')) && (await ann.locator('video.stage__preview').count()) === 0 && (await watching(bo)));
  await shot(ann, 'all-of-it');
}

/** What arrives of a picture that moves all the time, and how late. */
async function numbers(size, fps) {
  const { ann, bo, tab } = await room({ w: Math.round((size * 16) / 9), h: size });
  await share(ann, [`${size}p`, `${fps} fps`]);
  if (!(await watching(bo))) throw new Error('never on');
  await bo.setViewportSize({ width: 1600, height: 900 });
  await bo.evaluate((w) => {
    const v = document.querySelector('.player__video video');
    const x = new OffscreenCanvas(640, 32).getContext('2d', { willReadFrequently: true });
    window.late = [];
    window.gaps = [];
    let was = 0;
    const look = (now) => {
      if (was) window.gaps.push(now - was);
      was = now;
      const k = v.videoWidth / w;
      x.drawImage(v, 0, 0, 640 * k, 32 * k, 0, 0, 640, 32);
      const d = x.getImageData(0, 16, 640, 1).data;
      let at = 0;
      for (let i = 0; i < 20; i++) if (d[(i * 32 + 16) * 4] > 127) at |= 1 << i;
      const ms = Math.floor((performance.timeOrigin + performance.now()) % 1048576) - at;
      if (ms >= 0 && ms < 5000) window.late.push(ms);
      v.requestVideoFrameCallback(look);
    };
    v.requestVideoFrameCallback(look);
  }, Math.round((size * 16) / 9));
  let was = 0;
  for (const at of [2, 6, 12, 20]) {
    await sleep((at - was) * 1000);
    was = at;
    const [a, b] = [await screen(ann), await screen(bo)];
    const mid = await bo.evaluate(() => {
      const m = (q) => [...q].sort((x, y) => x - y)[Math.floor(q.length / 2)];
      const out = { lateMs: m(window.late.slice(-200)), longestGapMs: Math.round(Math.max(...window.gaps)) };
      window.gaps.length = 0;
      return out;
    });
    if (mid.lateMs === undefined) throw new Error('what arrives is not the shared tab');
    console.log(JSON.stringify({ at, asked: `${size}p${fps}`, line: process.env.LINE ?? 'none', got: `${b.width}x${b.height}`, sent: a.fps, shown: b.fps, mbps: Math.round(b.bps / 1e5) / 10, ...mid, codec: a.codec, hardware: a.hardware, encodeMs: a.workMs, limit: a.limit }));
  }
  void tab;
}

const parts = { showing, controls, ending, failing };
const [only, size = '1080', fps = '60'] = process.argv.slice(2);
const startedAt = Date.now();
try {
  if (process.env.LINE) line = await startLine({ ...LINES[process.env.LINE], ...JSON.parse(process.env.LINE_SET ?? '{}') });
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok))) throw new Error('the preview server did not start');
  const run = only === 'numbers' ? [() => numbers(Number(size), Number(fps))] : only ? [parts[only]] : Object.values(parts);
  for (const r of await Promise.allSettled(run.map((part) => part()))) if (r.status === 'rejected') check('a part ran to the end', false, r.reason.message);
  check('no errors in the pages', errors.length === 0, errors.slice(0, 5));
} catch (e) {
  check('the check itself ran', false, e.message);
} finally {
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  server?.kill();
  line?.close();
}
console.log(`${failed ? 'FAIL' : 'PASS'} in ${Math.round((Date.now() - startedAt) / 1000)} s`);
process.exit(failed ? 1 : 0);
