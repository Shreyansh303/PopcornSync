// Echo check, run by hand with the person at the laptop: does the movie, playing out loud from the
// speakers, get back to the other side through the microphone?
//
// USES THE REAL MICROPHONE AND SPEAKERS. A host page (real Google Chrome, real microphone, the movie
// out loud) and a viewer page watching in a second, muted Chrome with a fake microphone (muted), one
// room over a local link. The viewer measures the level of the voice it receives in three stretches:
//   1. movie silent                         the room's noise floor
//   2. movie loud, echo cancellation on     as the app ships it
//   3. the same scene, cancellation off     the control: the script replaces the sent track with one
//                                           captured with echoCancellation: false (no app change)
// Nothing is recorded or written to disk: only levels are read, and printed.
//
//   npm run build
//   npm install --no-save playwright-core@1.66.1
//   MOVIE_PATH=/path/to/movie.mkv node scripts/echo-check.mjs
//
// Environment: ECHO_SEC (20, each stretch), ECHO_AT_SEC (60, where the loud scene starts), ECHO_COUNTDOWN
// (10), E2E_PORT (4189).
// ECHO_MODE=browser measures the echo cancellation a Mac gets (true: what Chrome plays) instead of this
// laptop's own ('all': everything the system plays).
// Without the real microphone or any sound (to try the script itself): ECHO_FAKE=mic (Chrome's fake
// microphone, everything else as above) or ECHO_FAKE=-60,-57,-25 (tones of these levels in dB instead of
// the microphone in the three stretches, to check the measuring and the verdict).
//
// Exit code 0 = pass, 1 = fail or partial, 2 = inconclusive or could not run.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { clock, root, sleep, syncPanel, writeFakeVoice } from './watch-lib.mjs';
import { echoVerdict, levelDb } from './watch-stats.mjs';

const env = process.env;
const num = (name, dflt) => (env[name] !== undefined && env[name] !== '' ? Number(env[name]) : dflt);
const SEC = num('ECHO_SEC', 20);
const AT = num('ECHO_AT_SEC', 60);
const COUNTDOWN = num('ECHO_COUNTDOWN', 10);
const PORT = num('E2E_PORT', 4189);
const BASE = `http://localhost:${PORT}/`;
const FAKE = env.ECHO_FAKE ?? '';
const AS_MAC = env.ECHO_MODE === 'browser';
const TONES = FAKE && FAKE !== 'mic' ? FAKE.split(',').map(Number) : null;
/** Time for the canceller to adapt to the scene before measuring. */
const WARMUP_MS = 6000;

const browsers = [];
let server = null;
let temp = null;

async function cleanup() {
  await Promise.all(browsers.splice(0).map((b) => Promise.race([b.close().catch(() => undefined), sleep(10_000)])));
  server?.kill();
  server = null;
  if (temp) fs.rmSync(temp, { recursive: true, force: true });
  temp = null;
}
const stop = async (code, msg) => {
  if (msg) console.error(`echo-check: ${msg}`);
  await cleanup();
  process.exit(code);
};
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void stop(130, sig));

/** In the host page: nothing plays with sound until the script says so, and the peer connections are kept. */
const HOST_SCRIPT = () => {
  window.__loud = false;
  document.addEventListener('play', (e) => !window.__loud && (e.target.muted = true), true);
  const pcs = (window.__pcs = []);
  const RPC = window.RTCPeerConnection;
  window.RTCPeerConnection = class extends RPC {
    constructor(...a) {
      super(...a);
      pcs.push(this);
    }
  };
};

const sender = `window.__pcs.filter((pc) => pc.connectionState === 'connected').flatMap((pc) => pc.getSenders()).find((s) => s.track?.kind === 'audio')`;

/** Replaces the sent track with a tone of this level (dB, RMS). */
const sendTone = (host, db) =>
  host.evaluate(
    async ([db, find]) => {
      const s = eval(find);
      window.__tone ??= (() => {
        const ctx = new AudioContext();
        const osc = ctx.createOscillator();
        const gain = ctx.createGain();
        const out = ctx.createMediaStreamDestination();
        osc.frequency.value = 440;
        osc.connect(gain).connect(out);
        osc.start();
        return { gain, track: out.stream.getAudioTracks()[0] };
      })();
      window.__tone.gain.gain.value = Math.SQRT2 * 10 ** (db / 20);
      if (s.track !== window.__tone.track) await s.replaceTrack(window.__tone.track);
    },
    [db, sender],
  );

/** The control: the same microphone, captured without echo cancellation. Returns what the browser applied. */
const sendUncancelled = (host) =>
  host.evaluate(async (find) => {
    const s = eval(find);
    const old = s.track;
    const { deviceId } = old.getSettings();
    old.stop(); // Chrome shares one capture per device: free it first
    const stream = await navigator.mediaDevices.getUserMedia({ audio: { ...(deviceId ? { deviceId: { exact: deviceId } } : {}), echoCancellation: false, noiseSuppression: true, autoGainControl: true, channelCount: 1 } });
    const track = stream.getAudioTracks()[0];
    await s.replaceTrack(track);
    return { echoCancellation: track.getSettings().echoCancellation };
  }, sender);

async function join(page, room, pass, name, role) {
  const panel = page.locator('section.stream-dev');
  await panel.getByLabel('Room').fill(room);
  await panel.getByLabel('Passphrase').fill(pass);
  await panel.getByLabel('Name').fill(name);
  await panel.getByLabel('Role').selectOption(role);
  await panel.getByRole('button', { name: 'Join', exact: true }).click();
}

async function until(fn, ms, what) {
  for (const t = Date.now(); !(await fn()); await sleep(200)) if (Date.now() - t > ms) throw new Error(`timed out: ${what}`);
}

async function countdown(sec, what) {
  for (let i = sec; i > 0; i--) {
    process.stdout.write(`\r${what} in ${i} s...   `);
    await sleep(1000);
  }
  process.stdout.write(`\r${what} now.          \n`);
}

/** Seeks the host to the scene, plays, sets the movie loud or silent, waits, then measures at the viewer. */
async function stretch(host, viewer, label, loud) {
  await syncPanel(host).getByLabel('Go to time').fill(clock(AT));
  await syncPanel(host).getByRole('button', { name: 'Go', exact: true }).click();
  if (!(await host.evaluate(() => window.popcornSync.stats().moving))) await syncPanel(host).getByRole('button', { name: 'Play', exact: true }).click();
  await until(() => host.evaluate(() => window.popcornSync.stats().moving), 60_000, 'the movie playing');
  await host.evaluate((loud) => {
    const v = document.querySelector('video');
    window.__loud = loud;
    v.volume = 1;
    v.muted = !loud;
  }, loud);
  console.log(`\n${label}: stay quiet...`);
  await sleep(WARMUP_MS);
  const samples = [];
  const packetsBefore = await viewer.evaluate(() => window.popcornVoice.stats().inbound?.packetsReceived ?? 0);
  for (const t = Date.now(); Date.now() - t < SEC * 1000; ) {
    samples.push(await viewer.evaluate(() => window.popcornVoice.stats().levels.peer));
    process.stdout.write(`\r  measuring, ${Math.ceil(SEC - (Date.now() - t) / 1000)} s left   `);
    await sleep(100);
  }
  const packets = (await viewer.evaluate(() => window.popcornVoice.stats().inbound?.packetsReceived ?? 0)) - packetsBefore;
  if (packets < SEC * 25) throw new Error(`the other side received too little voice (${packets} packets in ${SEC} s)`);
  const level = levelDb(samples);
  /** Share of the time the other side would show this person as talking (speaking detection's level). */
  level.talking = Math.round((100 * samples.filter((x) => x >= 0.02).length) / samples.length);
  console.log(`\r  received: ${level.meanDb} dB average, ${level.p95Db} dB at the loudest (p95), shown as talking ${level.talking}% of the time`);
  return level;
}

async function main() {
  const { chromium } = await import('playwright-core').catch(() => stop(2, 'playwright-core is not installed. Run: npm install --no-save playwright-core@1.66.1'));
  if (!env.MOVIE_PATH || !fs.existsSync(env.MOVIE_PATH)) await stop(2, 'set MOVIE_PATH to an existing MKV.');
  if (!fs.existsSync(path.join(root, 'dist', 'index.html'))) await stop(2, 'no build found; run npm run build first.');
  if (TONES && (TONES.length !== 3 || TONES.some((x) => !Number.isFinite(x)))) await stop(2, 'ECHO_FAKE must be "mic" or three levels in dB, like -60,-57,-25.');

  console.log(
    FAKE
      ? 'Echo check, TRIAL RUN: fake microphone, no sound.'
      : [
          'Echo check. This uses your microphone and plays the movie OUT LOUD.',
          '  - Use the speakers, not headphones, at the volume you would watch at.',
          '  - A quiet room. Do not talk, type or move things while it measures.',
          `  - It takes about ${Math.round((3 * (SEC + WARMUP_MS / 1000) + 30) / 60)} minutes: silent first, then the same loud scene twice.`,
          '  - Nothing is recorded or saved. Ctrl-C stops it at once.',
        ].join('\n'),
  );
  if (!FAKE) await countdown(COUNTDOWN, 'Starting (silent at first)');

  server = spawn(process.execPath, [path.join(root, 'node_modules', 'vite', 'bin', 'vite.js'), 'preview', '--port', String(PORT), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  await until(() => fetch(new URL('__movie', BASE), { headers: { Range: 'bytes=0-3' } }).then((r) => r.status === 206, () => false), 30_000, 'the preview server');

  const common = ['--use-fake-ui-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'];
  temp = fs.mkdtempSync(path.join((await import('node:os')).tmpdir(), 'popcornsync-echo-'));
  const fake = ['--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${writeFakeVoice(path.join(temp, 'fake-voice.wav'))}`];
  // the host: sound and the real microphone, unless this is a trial run
  const hostBrowser = await chromium.launch({ channel: 'chrome', headless: false, args: [...common, ...(FAKE ? ['--mute-audio', ...fake] : [])], ignoreDefaultArgs: FAKE ? false : ['--mute-audio'] });
  browsers.push(hostBrowser);
  const viewerBrowser = await chromium.launch({ channel: 'chrome', headless: false, args: [...common, '--mute-audio', ...fake] });
  browsers.push(viewerBrowser);
  const hostContext = await hostBrowser.newContext();
  await hostContext.addInitScript(HOST_SCRIPT);
  // The app tells a Mac by this (voice/browser.ts, systemEchoWorks).
  if (AS_MAC) await hostContext.addInitScript(() => Object.defineProperty(Navigator.prototype, 'userAgentData', { get: () => ({ platform: 'macOS' }) }));
  const host = await hostContext.newPage();
  const viewer = await (await viewerBrowser.newContext()).newPage();
  const room = `echo-${crypto.randomBytes(6).toString('hex')}`;
  const pass = crypto.randomBytes(12).toString('hex');

  await host.goto(new URL('?dev=1&movie=/__movie&tabs=0', BASE).href);
  await join(host, room, pass, 'Host', 'host');
  await host.getByRole('button', { name: /Play test movie/ }).click();
  await until(
    async () => {
      const tryAnyway = host.getByRole('button', { name: 'Try anyway' });
      if (await tryAnyway.count()) await tryAnyway.click();
      return host.evaluate(() => Boolean(window.popcornSync));
    },
    150_000,
    'the movie loading',
  );
  await viewer.goto(new URL('?dev=1&tabs=0&hdr=ignore', BASE).href);
  await join(viewer, room, pass, 'Viewer', 'viewer');
  const talking = (page) => page.evaluate(() => Boolean(window.popcornVoice?.stats().sending && window.popcornVoice.stats().receiving));
  await until(async () => (await talking(host)) && (await talking(viewer)), 90_000, 'voice both ways (is the microphone allowed and plugged in?)');
  // The viewer says and plays nothing; the host does not play the viewer.
  await viewer.evaluate(() => {
    window.popcornVoice.setMuted(true);
    window.popcornVoice.setOutputMuted(true);
  });
  await host.evaluate(() => window.popcornVoice.setOutputMuted(true));
  // The viewer watches, as in an evening together: then the host can jump back to the same scene.
  await viewer.getByRole('button', { name: 'Start watching' }).click();
  await until(() => host.evaluate(() => window.popcornSync.stats().linked), 120_000, 'the viewer watching');
  await viewer.evaluate(() => document.querySelectorAll('video').forEach((v) => (v.muted = true)));
  await host.bringToFront();

  const shipped = await host.evaluate(() => window.popcornVoice.stats().processing);
  console.log(`Microphone processing as shipped: echo cancellation ${shipped?.echoCancellation}, noise suppression ${shipped?.noiseSuppression}, auto gain ${shipped?.autoGainControl}.`);
  if (AS_MAC && String(shipped?.echoCancellation) !== 'true') throw new Error(`asked for the Mac's echo cancellation (true), got ${shipped?.echoCancellation}`);
  if (!shipped?.echoCancellation) throw new Error('echo cancellation is not on in the app’s own capture');

  if (TONES) await sendTone(host, TONES[0]);
  const floor = await stretch(host, viewer, '1 of 3, movie silent (room noise)', false);
  if (!FAKE) {
    console.log('');
    await countdown(5, 'Loud movie');
  }
  if (TONES) await sendTone(host, TONES[1]);
  const on = await stretch(host, viewer, '2 of 3, movie loud, echo cancellation on', true);
  if (TONES) await sendTone(host, TONES[2]);
  else {
    const control = await sendUncancelled(host);
    if (control.echoCancellation !== false) throw new Error(`the control still has echo cancellation (${control.echoCancellation}); inconclusive`);
  }
  const off = await stretch(host, viewer, '3 of 3, movie loud, echo cancellation OFF (control)', true);
  await host.evaluate(() => (document.querySelector('video').muted = true));

  const v = echoVerdict({ floor: floor.meanDb, on: on.meanDb, off: off.meanDb });
  console.log('\n-------------------------------------------------------');
  console.log(`Room noise floor            ${floor.meanDb} dB`);
  console.log(`Movie loud, cancellation on ${on.meanDb} dB  (${v.aboveFloorDb} dB above the floor)`);
  console.log(`Movie loud, cancellation off ${off.meanDb} dB`);
  console.log(`The canceller removes       ${v.removedDb === null ? 'unknown' : `${on.meanDb <= floor.meanDb + 3 ? 'at least ' : ''}${v.removedDb} dB`}`);
  console.log(`VERDICT: ${v.verdict.toUpperCase()}: ${v.why}.`);
  return { pass: 0, fail: 1, partial: 1, inconclusive: 2 }[v.verdict];
}

const limit = setTimeout(() => void stop(2, 'timed out'), 6 * 60_000);
const code = await main().catch((e) => {
  console.error(`\necho-check: ${e.message}`);
  return 2;
});
clearTimeout(limit);
await stop(code);
