// How fast the movie's data goes between two people over a pretend internet line (net-emu.mjs): the app's
// real sending code (src/net/link.ts) between two headless Chrome pages, no relays and no movie. Each
// line's result is what arrives per second once it is going.
//
//   node scripts/link-check.mjs [line ...]        all lines by default, two at a time
//   LANES=0 ...                                   without the app's extra connections (default: as in the app)
//   LINKS=4 ...                                   that many independent links side by side
//   DIRECT=1 ...                                  without the line: what Chrome itself manages here
//   RAW=1 ...                                     Chrome's own data channel without the app's pacing
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { EMU_CHROME_ARGS, LINES, startLine } from './net-emu.mjs';

const seconds = Number(process.env.SECONDS_EACH ?? 14);
const links = Number(process.env.LINKS ?? 1);
const raw = process.env.RAW === '1';
const lanes = process.env.LANES === undefined ? null : Number(process.env.LANES);
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4640);
const base = `http://localhost:${port}/`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' });
for (let i = 0; i < 100 && !(await fetch(base).then((r) => r.ok, () => false)); i++) await sleep(200);

/** In the page: connections with the app's two channels each, and the app's Link (or a bare sender) on them. */
async function setup({ count, isRaw, sends, lanes }) {
  (await navigator.mediaDevices.getUserMedia({ audio: true })).getTracks().forEach((x) => x.stop());
  const { Link } = await import('/src/net/link.ts');
  const { openLane } = await import('/src/net/laneConn.ts');
  const { randomWindow } = await import('/src/net/devTest.ts');
  const t = (window.test = { pcs: [], links: [], got: 0, samples: [], done: 0, log: [] });
  for (let i = 0; i < count; i++) {
    const pc = new RTCPeerConnection();
    const control = pc.createDataChannel('c', { negotiated: true, ordered: true, id: 1 });
    const bulk = pc.createDataChannel('b', { negotiated: true, ordered: true, id: 2 });
    t.pcs.push(pc);
    if (isRaw) {
      bulk.binaryType = 'arraybuffer';
      if (sends) {
        const frame = new Uint8Array(64 * 1024);
        bulk.bufferedAmountLowThreshold = 512 * 1024;
        const fill = () => {
          while (bulk.readyState === 'open' && bulk.bufferedAmount < 1024 * 1024) bulk.send(frame);
        };
        bulk.onopen = fill;
        bulk.onbufferedamountlow = fill;
      } else bulk.onmessage = (e) => (t.got += e.data.byteLength);
      continue;
    }
    const link = new Link({ control, bulk, self: { client: `${sends ? 'a' : 'b'}${String(i).padStart(15, '0')}`, name: 'x', role: sends ? 'host' : 'viewer' }, openLane: lanes === 0 ? undefined : () => openLane({}), lanes: lanes ?? undefined, log: (type, d) => t.log.push([type, d]) });
    t.links.push(link);
    if (sends) {
      const bytes = randomWindow(8 * 1024 * 1024);
      link.events.on('request', (r) => link.supply(r.id, bytes));
    } else {
      let next = 0;
      const ask = () => link.request([next++]);
      link.events.on('linked', () => { ask(); ask(); ask(); });
      link.events.on('window', (w) => { t.done++; ask(); });
    }
  }
}
const offer = () => Promise.all(window.test.pcs.map(async (pc) => {
  await pc.setLocalDescription(await pc.createOffer());
  if (pc.iceGatheringState !== 'complete') await new Promise((r) => pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r()));
  return pc.localDescription.sdp;
}));
const answer = (offers) => Promise.all(window.test.pcs.map(async (pc, i) => {
  await pc.setRemoteDescription({ type: 'offer', sdp: offers[i] });
  await pc.setLocalDescription(await pc.createAnswer());
  if (pc.iceGatheringState !== 'complete') await new Promise((r) => pc.addEventListener('icegatheringstatechange', () => pc.iceGatheringState === 'complete' && r()));
  return pc.localDescription.sdp;
}));

async function measure(name) {
  const line = await startLine(LINES[name]);
  // A browser each, as on two laptops: one browser's network code would have to do the work of both.
  const browsers = await Promise.all([0, 1].map(() => chromium.launch({ channel: 'chrome', headless: true, args: [...EMU_CHROME_ARGS, '--mute-audio'] })));
  try {
    const [a, b] = await Promise.all(['a', 'b'].map(async (side, i) => {
      const page = await (await browsers[i].newContext()).newPage();
      if (process.env.DIRECT !== '1') await line.attach(page, side);
      await page.route('**/link-check.html', (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>x</title>' }));
      await page.goto(`${base}link-check.html`);
      await page.evaluate(setup, { count: links, isRaw: raw, sends: side === 'a', lanes });
      return page;
    }));
    const answers = await b.evaluate(answer, await a.evaluate(offer));
    await a.evaluate((sdps) => Promise.all(sdps.map((sdp, i) => window.test.pcs[i].setRemoteDescription({ type: 'answer', sdp }))), answers);
    const got = () => b.evaluate(() => (window.test.links.length ? window.test.links.reduce((n, l) => n + l.received, 0) : window.test.got));
    const per = [];
    let last = 0;
    let at = Date.now();
    const modes = {};
    for (let s = 0; s < seconds; s++) {
      await sleep(1000);
      const n = await got();
      const t = Date.now();
      per.push(Math.round(((n - last) * 8) / 1000 / (t - at)));
      last = n;
      at = t;
      const st = raw ? null : await a.evaluate(() => window.test.links[0].stats());
      if (st) {
        modes[st.flowMode] = (modes[st.flowMode] ?? 0) + 1;
        if (process.env.VERBOSE) console.log(name, s + 1, per.at(-1), 'Mbps', JSON.stringify({ lanes: st.lanes, pace: Math.round(st.pacingBps * 8e-6), del: Math.round(st.deliveryBps * 8e-6), way: st.inFlightBytes >> 10, cap: st.inFlightCapBytes >> 10, q: st.queueMs, rtt: st.minRttMs, ping: st.rttMs, again: st.framesResent }));
      }
    }
    const steady = per.slice(3).sort((x, y) => x - y);
    const mean = Math.round(steady.reduce((x, y) => x + y, 0) / steady.length);
    if (process.env.VERBOSE) console.log(name, JSON.stringify(await a.evaluate(() => window.test.log)), JSON.stringify(await b.evaluate(() => window.test.log)));
    const n = (await line.stats()).a;
    return { name, mean, low: steady[0], per, modes, lost: n.lost, dropped: n.dropped, queue: Math.round(n.maxQueueMs) };
  } finally {
    await Promise.all(browsers.map((b) => b.close()));
    line.close();
  }
}

const names = process.argv.slice(2).length ? process.argv.slice(2) : Object.keys(LINES);
const started = Date.now();
console.log(`${raw ? 'bare channel' : 'the app'}, ${links} connection(s): Mbps that arrive`);
try {
  const left = [...names];
  await Promise.all([0, 1].map(async () => {
    for (let name = left.shift(); name; name = left.shift()) {
      const r = await measure(name).catch((e) => ({ name, error: e.message.split('\n')[0] }));
      console.log(r.error ? `${name}: FAILED ${r.error}` : `${name.padEnd(16)} mean ${String(r.mean).padStart(3)}  lowest second ${String(r.low).padStart(3)}  [${r.per.join(' ')}] lost ${r.lost} dropped ${r.dropped} queue ${r.queue} ms ${JSON.stringify(r.modes)}`);
    }
  }));
} finally {
  server.kill();
}
console.log(`${Math.round((Date.now() - started) / 1000)} s`);
