// Films in the formats people have, in headless Chrome, two people with separate profiles: each is
// chosen, plays on both sides with picture and sound, jumps, and goes back to the lobby. The films are
// made here: most by the app's own ffmpeg core, WebM by Chrome's recorder. With MOVIE_PATH set, 20 s of
// that movie are put into an MP4 and an MKV, too. Run after `npm run build`; needs playwright-core.
// About a minute, muted.
//
//   node scripts/formats-check.mjs [name ...]     only the films whose name has one of these in it
//   FILMS=a.avi;b.ts node scripts/formats-check.mjs     these files instead
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';
import { NodeFile, loadCore } from './ffmpeg-node.mjs';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4218);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1&hdr=ignore`;
const only = process.argv.slice(2);
const own = (process.env.FILMS ?? '').split(';').filter(Boolean);
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'popcorn-formats-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let failed = 0;
let server;
const browsers = [];
const errors = [];
const check = (name, ok, detail = '') => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === '' ? '' : ` (${typeof detail === 'string' ? detail : JSON.stringify(detail)})`}`);
  return ok;
};
async function until(fn, ms = 20_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn().catch(() => false)) return true;
    if (Date.now() > end) return false;
    await sleep(100);
  }
}

const PICTURE = ['-f', 'lavfi', '-i', 'testsrc2=s=640x360:r=24:d=40'];
const SOUND = ['-f', 'lavfi', '-i', 'aevalsrc=0.3*sin(2*PI*440*t)|0.3*sin(2*PI*660*t):s=48000:d=40'];
const X264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '3', '-g', '48', '-threads', '1'];
const MADE = {
  'h264-aac.mp4': [...PICTURE, ...SOUND, ...X264, '-c:a', 'aac'],
  'h264-10bit-flac.mkv': [...PICTURE, ...SOUND, ...X264, '-pix_fmt', 'yuv420p10le', '-c:a', 'flac'],
  'h264-dts.mkv': [...PICTURE, ...SOUND, ...X264, '-c:a', 'dca', '-strict', '-2', '-b:a', '768k'],
  'h264-truehd.mkv': [...PICTURE, ...SOUND, ...X264, '-c:a', 'truehd', '-strict', '-2'],
  'h264-pcm.mov': [...PICTURE, ...SOUND, ...X264, '-c:a', 'pcm_s16le'],
  'h264-silent.mp4': [...PICTURE, ...X264],
  'xvid-mp3.avi': [...PICTURE, ...SOUND, '-c:v', 'mpeg4', '-bf', '2', '-g', '240', '-q:v', '4', '-c:a', 'libmp3lame'],
  'mpeg2-ac3.ts': [...PICTURE, ...SOUND, '-c:v', 'mpeg2video', '-q:v', '4', '-c:a', 'ac3'],
  'wmv.wmv': [...PICTURE, ...SOUND, '-c:v', 'wmv2', '-q:v', '4', '-c:a', 'wmav2', '-f', 'asf'],
  'h264-mp3.mkv': [...PICTURE, ...SOUND, ...X264, '-c:a', 'libmp3lame'],
};
// A phone stores its picture lying down, with a note how to turn it. Red is stored on the left, blue on the right.
const HALVES = ['-f', 'lavfi', '-i', 'color=red:s=320x360:r=24:d=40', '-f', 'lavfi', '-i', 'color=blue:s=320x360:r=24:d=40'];
const PHONE = [...HALVES, ...SOUND, '-filter_complex', '[0][1]hstack[v]', '-map', '[v]', '-map', '2:a', ...X264, '-pix_fmt', 'yuv420p', '-c:a', 'aac'];
/** Degrees clockwise, and the colours at the top, right, bottom and left once it is upright. */
const TURNED = { 'phone-90.mp4': [90, 'red', '', 'blue', ''], 'phone-180.mp4': [180, '', 'red', '', 'blue'], 'phone-270.mov': [270, 'blue', '', 'red', ''], 'phone-hdr.mp4': [90] };
for (const name of Object.keys(TURNED).slice(0, 3)) MADE[name] = PHONE;
const RECORDED = { 'vp9-opus.webm': 'video/webm;codecs=vp9,opus', 'av1-opus.webm': 'video/webm;codecs=av01.0.04M.08,opus', 'h264-opus-recorded.mkv': 'video/x-matroska;codecs=avc1,opus' };
const FROM_MOVIE = { 'phone-hdr.mp4': ['-c', 'copy', '-tag:v', 'hvc1'], 'hevc-hdr.mp4': ['-c', 'copy', '-tag:v', 'hvc1'], 'hevc-hdr.mkv': ['-c', 'copy'] };
const wanted = (name) => !own.length && (!only.length || only.some((o) => name.includes(o)));

async function make(name, args) {
  const { core, lines } = await loadCore();
  const input = [];
  if (name in FROM_MOVIE) {
    core.FS.mkdir('/m');
    core.FS.mount(core.FS.filesystems.WORKERFS, { files: [new NodeFile(process.env.MOVIE_PATH, 'movie.mkv')] }, '/m');
    input.push('-ss', '600', '-t', '40', '-i', '/m/movie.mkv', '-map', '0:v:0', '-map', '0:a:0');
  }
  const code = core.exec('-hide_banner', '-loglevel', 'error', ...input, ...args, name);
  if (code) throw new Error(`${name} could not be made: ${lines.slice(-2).join(' | ')}`);
  const film = Buffer.from(core.FS.readFile(name));
  if (TURNED[name]) {
    const at = film.indexOf('tkhd') + 4; // the picture's comes first
    const [a, b] = { 90: [0, 1], 180: [-1, 0], 270: [0, -1] }[TURNED[name][0]];
    [a, b, 0, -b, a].forEach((v, i) => film.writeInt32BE(v * 0x10000, at + 40 + i * 4));
  }
  fs.writeFileSync(path.join(dir, name), film);
}

/** The colours a little inside the picture's four edges, as they are on the screen. */
async function edges(page) {
  const png = (await page.screenshot()).toString('base64');
  return page.evaluate(async (b64) => {
    const v = document.querySelector('.player__video video');
    const [W, H] = [innerWidth, innerHeight], scale = Math.min(W / v.videoWidth, H / v.videoHeight);
    const [w, h] = [v.videoWidth * scale * 0.3, v.videoHeight * scale * 0.2]; // clear of the notes at the top
    const x = new OffscreenCanvas(W, H).getContext('2d');
    x.drawImage(await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()), 0, 0, W, H);
    return [[0, -h], [w, 0], [0, h], [-w, 0]].map(([dx, dy]) => {
      const [r, g, b] = x.getImageData(Math.round(W / 2 + dx), Math.round(H / 2 + dy), 1, 1).data;
      return r > 150 && b < 90 ? 'red' : b > 150 && r < 90 ? 'blue' : `${r},${g},${b}`;
    });
  }, png);
}

/** Eighteen seconds of a moving picture and a tone from Chrome's own recorder: no seek index, no length. */
async function record(browser, name, mimeType) {
  const page = await browser.newPage();
  await page.goto(`${base}?dev=1`);
  const data = await page.evaluate(async (type) => {
    if (!MediaRecorder.isTypeSupported(type)) return null;
    const c = document.createElement('canvas');
    c.width = 640;
    c.height = 360;
    const x = c.getContext('2d');
    let n = 0;
    const draw = setInterval(() => {
      x.fillStyle = `hsl(${n * 3} 60% 40%)`;
      x.fillRect(0, 0, 640, 360);
      x.fillStyle = '#fff';
      x.fillRect((n * 7) % 640, 150, 60, 60);
      n++;
    }, 40);
    const a = new AudioContext();
    const o = a.createOscillator();
    const out = a.createMediaStreamDestination();
    o.connect(out);
    o.start();
    const r = new MediaRecorder(new MediaStream([...c.captureStream(25).getTracks(), ...out.stream.getTracks()]), { mimeType: type, videoKeyFrameIntervalDuration: 2000 });
    const parts = [];
    r.ondataavailable = (e) => parts.push(e.data);
    r.start(1000);
    await new Promise((done) => setTimeout(done, 18_000));
    await new Promise((done) => {
      r.onstop = done;
      r.stop();
    });
    clearInterval(draw);
    const bytes = new Uint8Array(await new Blob(parts).arrayBuffer());
    let text = '';
    for (let i = 0; i < bytes.length; i += 30000) text += String.fromCharCode(...bytes.subarray(i, i + 30000));
    return btoa(text);
  }, mimeType);
  await page.close();
  if (!data) return void console.log(`     this Chrome can’t record ${mimeType}: left out`);
  fs.writeFileSync(path.join(dir, name), Buffer.from(data, 'base64'));
}

async function chrome() {
  const browser = await chromium.launch({ channel: process.env.E2E_CHANNEL ?? 'chrome', headless: process.env.E2E_HEADLESS !== '0', args: ['--mute-audio', '--use-fake-device-for-media-stream', '--autoplay-policy=no-user-gesture-required', '--disable-features=WebRtcHideLocalIpsWithMdns', '--enable-gpu'] });
  browsers.push(browser);
  return browser;
}
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const now = (page) => page.evaluate(() => {
  const v = document.querySelector('.player__video video');
  return v && { t: v.currentTime, frames: v.getVideoPlaybackQuality().totalVideoFrames, sound: v.webkitAudioDecodedByteCount, width: v.videoWidth, moving: window.popcornSync?.stats().moving === true };
});
const plays = (page) => until(async () => {
  const a = await now(page);
  if (!a?.moving) return false;
  await sleep(700);
  const b = await now(page);
  return b.t > a.t + 0.4 && b.frames > a.frames + 6 && b.sound > a.sound;
});

async function room() {
  const browser = await chrome();
  const laptop = async (who) => {
    const page = await (await browser.newContext({ viewport: { width: 1280, height: 720 }, permissions: ['microphone'] })).newPage();
    page.on('crash', () => errors.push(`${who}'s page crashed`));
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => m.type() === 'error' && !m.location().url.endsWith('favicon.ico') && errors.push(`${who}: ${m.text()}`));
    return page;
  };
  const [ann, bo] = [await laptop('Ann'), await laptop('Bo')];
  await ann.goto(app);
  await ann.locator('#setup-you').fill('Ann');
  await ann.keyboard.press('Tab');
  await ann.keyboard.type('Bo');
  await ann.keyboard.press('Enter');
  const link = new URL(await ann.locator('#invite-link').inputValue({ timeout: 20_000 }));
  link.searchParams.set('hdr', 'ignore');
  await bo.goto(link.href);
  await bo.locator('#invite-name').press('Enter', { timeout: 20_000 });
  const synced = (page) => until(async () => (await night(page))?.synced, 40_000);
  await synced(ann);
  if (!(await ann.locator('.lobby').count())) await ann.goto(app);
  if (!(await synced(ann)) || !(await synced(bo))) throw new Error('the two never linked');
  return [ann, bo];
}

async function watch([ann, bo], name) {
  await ann.locator('.movie-input').setInputFiles([path.join(dir, name)]);
  const chosen = await until(async () => {
    const [a, b] = [await night(ann), await night(bo)];
    return a.failure || (a.movie && b.movie && b.movie.title === a.movie.title);
  });
  const s = await night(ann);
  if (!chosen || s.failure || !s.movie) return void check(`${name}: opens`, false, { failure: s.failure, movie: s.movie });
  for (const p of [ann, bo]) await p.evaluate(() => window.popcornNight.setReady(true));
  await until(async () => {
    await ann.evaluate(() => window.popcornNight.start(true));
    return (await night(ann)).stage !== 'lobby';
  });
  const both = (await Promise.all([ann, bo].map(plays))).every(Boolean);
  check(`${name}: picture and sound on both`, both, both ? `${s.movie.videoCodec}, ${s.movie.width}x${s.movie.height}, ${Math.round(s.movie.durationSec)} s` : { ann: await now(ann), bo: await now(bo), stage: (await night(ann)).stage });
  const [turn, ...colours] = TURNED[name] ?? [];
  if (turn) {
    for (const [who, p] of [['Ann', ann], ['Bo', bo]]) {
      const [size, seen] = [await p.evaluate(() => { const v = document.querySelector('.player__video video'); return [v.videoWidth, v.videoHeight]; }), await edges(p)];
      const upright = size[0] === s.movie.width && size[1] === s.movie.height && (turn === 180 || !colours.length || size[1] > size[0]);
      check(`${name}: upright at ${who}`, upright && colours.every((c, i) => !c || seen[i] === c), { size, seen });
      if (process.env.SHOTS) await p.screenshot({ path: path.join(process.env.SHOTS, `${name}-${who}.png`) });
    }
  }
  // A jump by the one who doesn't hold the file.
  await bo.bringToFront();
  const before = (await now(bo)).t;
  await bo.keyboard.press('ArrowRight');
  const jumped = (await until(async () => (await now(bo)).t > before + 3, 8000)) && (await Promise.all([ann, bo].map(plays))).every(Boolean);
  const [a, b] = await Promise.all([ann, bo].map(now));
  check(`${name}: goes on after a jump, together`, jumped && Math.abs(a.t - b.t) < 0.5, jumped ? '' : { before, a, b });
  await ann.evaluate(() => window.popcornNight.backToLobby());
  await until(async () => (await night(ann)).stage === 'lobby' && (await night(bo)).stage === 'lobby');
}

try {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
  if (!(await until(() => fetch(base).then((r) => r.ok)))) throw new Error('the preview server did not start');
  const started = Date.now();
  const recorder = Object.keys(RECORDED).some(wanted) ? await chrome() : null;
  await Promise.all([
    (async () => {
      for (const [name, args] of Object.entries(MADE)) if (wanted(name)) await make(name, args);
      if (process.env.MOVIE_PATH) for (const [name, args] of Object.entries(FROM_MOVIE)) if (wanted(name)) await make(name, args);
    })(),
    ...Object.entries(RECORDED).filter(([name]) => wanted(name)).map(([name, type]) => record(recorder, name, type)),
  ]);
  for (const f of own) fs.copyFileSync(f, path.join(dir, path.basename(f)));
  const films = [...own.map((f) => path.basename(f)), ...Object.keys(MADE), ...Object.keys(RECORDED), ...Object.keys(FROM_MOVIE)].filter((n) => fs.existsSync(path.join(dir, n)));
  // Two rooms side by side share the work.
  await Promise.all([0, 1].map(async (k) => {
    const mine = films.filter((_, i) => i % 2 === k);
    if (!mine.length) return;
    const people = await room();
    for (const name of mine) await watch(people, name);
  }));
  check('no errors in the pages', !errors.length, errors.length ? errors.slice(0, 6) : '');
  console.log(`${failed ? 'FAIL' : 'PASS'} in ${Math.round((Date.now() - started) / 1000)} s`);
} catch (e) {
  check('the check ran', false, String(e?.stack ?? e).slice(0, 600));
} finally {
  await Promise.all(browsers.map((b) => b.close().catch(() => undefined)));
  server?.kill();
  fs.rmSync(dir, { recursive: true, force: true });
}
process.exit(failed ? 1 : 0);
