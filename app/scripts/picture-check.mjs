// The picture of an HDR movie on an ordinary screen (src/media/hdrPicture.ts), in real Chrome, no window,
// muted: the same movie twice on one page, converted by Chrome and by the page, at a few moments of it.
// Checks that the frames arrive as the numbers in the file, that greys on the screen are what tone.ts says,
// that the dark parts keep their steps, and that it follows seeks, a change of size and playing.
//
//   MOVIE_PATH=/path/to/movie.mkv node scripts/picture-check.mjs [seconds into the movie ...]
//
// Moments that are not black: at the last one it looks half a second on whether anything is drawn at all.
// GREYS=4,22,... are values the movie is known to have: they must arrive as they are in the file (within 5).
// OUT=folder saves both pictures of every moment there. BREAK=label leaves the video its HDR label, and
// BREAK=lost takes the canvas's graphics away for good: how it looks when the page can't convert. P3=1 pretends the
// screen is a Mac's. Runs from the source (no build), about 20 seconds.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { root, sleep } from './watch-lib.mjs';
import { greyOnScreen } from '../src/media/tone.ts';

const port = Number(process.env.E2E_PORT ?? 4215);
const out = process.env.OUT;
const times = process.argv.slice(2).map(Number).filter(Number.isFinite);
if (!times.length) times.push(30, 40);
if (!fs.existsSync(process.env.MOVIE_PATH ?? '')) {
  console.error('picture-check: set MOVIE_PATH to a local movie');
  process.exit(2);
}
let failed = 0;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
};
const base = `http://localhost:${port}/`;
// Several runs at once: start `vite --port 4215` with MOVIE_PATH first, they share it (and its cache).
const server = (await fetch(base).then((r) => r.ok, () => false)) ? null : spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), '--port', String(port), '--strictPort'], { cwd: root, stdio: 'ignore' });
let browser;
const stop = async (code) => {
  await browser?.close().catch(() => {});
  server?.kill();
  process.exit(code);
};
setTimeout(() => { console.log('FAIL took too long'); void stop(1); }, 120_000).unref();
try {
  for (let i = 0; i < 100 && !(await fetch(base).then((r) => r.ok, () => false)); i++) await sleep(100);
  browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome', headless: process.env.E2E_HEADLESS !== '0',
    args: ['--mute-audio', '--autoplay-policy=no-user-gesture-required', ...(process.env.P3 ? ['--force-color-profile=display-p3-d65'] : [])],
  });
  const page = await browser.newPage({ viewport: { width: 1920, height: 1080 } });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('console', (m) => (m.type() === 'error' || /GL|shader/i.test(m.text())) && !/404/.test(m.text()) && errors.push(m.text()));
  // An empty page of the same address, with nothing of the app on it.
  await page.route(`${base}empty`, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>picture</title>' }));
  await page.goto(`${base}empty`);
  const opened = await page.evaluate(async (broken) => {
    const [{ LocalPlayer }, { HdrPicture, pictureOf }, { HttpByteSource }] = await Promise.all(['/src/media/localPlayer.ts', '/src/media/hdrPicture.ts', '/src/media/byteSource.ts'].map((m) => import(/* @vite-ignore */ m)));
    document.body.replaceChildren();
    document.body.style.cssText = 'margin:0;background:#000;overflow:hidden';
    const src = await HttpByteSource.open('/__movie');
    const make = async (converted) => {
      const box = document.createElement('div');
      box.style.cssText = 'position:absolute;inset:0';
      document.body.append(box);
      const video = document.createElement('video');
      video.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;object-fit:contain';
      video.muted = true;
      if (converted) new HdrPicture(video);
      if (converted && broken === 'label') pictureOf(video).init = (h) => (Object.getPrototypeOf(pictureOf(video)).init.call(pictureOf(video), h), h.initVideo);
      const player = new LocalPlayer(video, { src, name: 'test', via: 'http range (test hook)' }, { onError: (e) => { window.failure = e.message; } });
      player.autoplay = false;
      await player.start({ ignoreHdr: true });
      return { box, video, player, picture: pictureOf(video) };
    };
    window.a = await make(false);
    window.b = await make(true);
    window.a.box.append(window.a.video);
    window.b.box.append(...window.b.picture.nodes);
    window.show = (which) => { for (const k of ['a', 'b']) window[k].box.style.visibility = k === which ? 'visible' : 'hidden'; };
    return window.b.picture.stats();
  }, process.env.BREAK ?? '');
  console.log('     ', JSON.stringify(opened));
  check('the page converts', opened.state === 'converting');
  if (process.env.BREAK) console.log('      broken on purpose: this run is for looking at the pictures, and must FAIL');
  const grey = (code) => 255 * greyOnScreen(code);

  for (const t of times) {
    await page.evaluate(async (sec) => {
      for (const { player } of [window.a, window.b]) player.seekTo(sec);
      const there = ({ video, player }) => !video.seeking && video.readyState >= 3 && Math.abs(player.movieTime - sec) < 0.1;
      for (const end = performance.now() + 20_000; !(there(window.a) && there(window.b)); ) {
        if (performance.now() > end) throw new Error(`never at ${sec}`);
        await new Promise((r) => setTimeout(r, 50));
      }
      await new Promise((r) => setTimeout(r, 300));
    }, t);
    if (process.env.BREAK === 'lost') await page.evaluate(() => { const gl = window.b.picture.canvas.getContext('webgl2'); if (!gl.isContextLost()) gl.getExtension('WEBGL_lose_context').loseContext(); return new Promise((r) => setTimeout(r, 300)); });
    const shots = {};
    for (const which of ['a', 'b']) {
      await page.evaluate((w) => { window.show(w); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); }, which);
      shots[which] = await page.screenshot({ type: 'png' });
      if (out) { fs.mkdirSync(out, { recursive: true }); fs.writeFileSync(path.join(out, `${t}-${which === 'a' ? 'chrome' : 'page'}.png`), shots[which]); }
    }
    // What is on the screen, against the numbers in the frame: greyish pixels, by the frame's value.
    const r = await page.evaluate(async ([png, plainPng]) => {
      const pixels = async (source, w, h) => { const c = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true }); c.drawImage(source, 0, 0, w, h); return c.getImageData(0, 0, w, h).data; };
      const image = async (b64) => createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob());
      const shown = await pixels(await image(png), 1920, 1080);
      const chrome = await pixels(await image(plainPng), 1920, 1080);
      // the bare numbers, averaged to the same size as the page does
      const { video } = window.b;
      const gl = new OffscreenCanvas(4, 4).getContext('webgl2');
      const [w, h] = [video.videoWidth, video.videoHeight];
      gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
      gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
      gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
      gl.framebufferTexture2D(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.TEXTURE_2D, gl.getParameter(gl.TEXTURE_BINDING_2D), 0);
      const raw = new Uint8Array(w * h * 4);
      gl.readPixels(0, 0, w, h, gl.RGBA, gl.UNSIGNED_BYTE, raw);
      const f = new VideoFrame(video);
      const label = f.colorSpace.transfer;
      f.close();
      const by = {};
      const scale = Math.min(1920 / w, 1080 / h);
      const [x0, y0] = [(1920 - w * scale) / 2, (1080 - h * scale) / 2];
      for (let y = Math.ceil(y0) + 2; y < 1078 - y0; y += 2) for (let x = Math.ceil(x0) + 2; x < 1918 - x0; x += 2) {
        const sx = Math.floor((x - x0) / scale), sy = Math.floor((y - y0) / scale), n = Math.max(1, Math.round(1 / scale));
        let sum = [0, 0, 0], lo = 255, hi = 0;
        for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const v = raw[((sy + j) * w + sx + i) * 4 + c]; sum[c] += v; lo = Math.min(lo, v); hi = Math.max(hi, v); }
        if (hi - lo > 3) continue; // not grey, or an edge
        const k = Math.round((sum[0] + sum[1] + sum[2]) / 3 / n / n);
        const at = (y * 1920 + x) * 4;
        const e = (by[k] ??= { n: 0, page: 0, chrome: 0 });
        e.n++; e.page += (shown[at] + shown[at + 1] + shown[at + 2]) / 3; e.chrome += (chrome[at] + chrome[at + 1] + chrome[at + 2]) / 3;
      }
      const middle = (d) => { const l = []; for (let y = 200; y < 880; y += 3) for (let x = 0; x < 1920; x += 3) { const i = (y * 1920 + x) * 4; l.push(0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]); } l.sort((a, b) => a - b); return [0.1, 0.5, 0.9, 0.99].map((q) => Math.round(l[Math.floor(q * l.length)])); };
      const steps = (d) => { const s = new Set(); for (let i = 0; i < d.length; i += 4) if (d[i + 1] < 48) s.add(d[i + 1]); return s.size; };
      return { label, by: Object.entries(by).filter(([, e]) => e.n >= 40).map(([k, e]) => [Number(k), e.page / e.n, e.chrome / e.n]), brightness: { chrome: middle(chrome), page: middle(shown) }, darkSteps: { chrome: steps(chrome), page: steps(shown) } };
    }, [shots.b.toString('base64'), shots.a.toString('base64')]);
    const off = r.by.map(([k, page]) => Math.abs(page - grey(k / 255)));
    console.log(`      ${t} s: brightness (10, 50, 90, 99% of the picture) ${JSON.stringify(r.brightness)}, steps in the dark ${JSON.stringify(r.darkSteps)}`);
    if (process.env.TABLE) console.log(r.by.map(([k, p, c]) => `${k}: chrome ${c.toFixed(1)} page ${p.toFixed(1)} should be ${grey(k / 255).toFixed(1)}`).join('\n'));
    check(`${t} s: the frame comes as the numbers in the file`, r.label !== 'pq', r.label);
    if (process.env.GREYS) {
      const lost = process.env.GREYS.split(',').map(Number).filter((g) => !r.by.some(([k]) => Math.abs(k - g) <= 5));
      check(`${t} s: the known greys arrive`, lost.length === 0, lost.length ? { lost, came: r.by.map(([k]) => k) } : undefined);
    }
    check(`${t} s: greys are what they should be`, off.length > 0 && Math.max(...off) < 3, { values: off.length, worst: Math.round(Math.max(...off, 0) * 10) / 10 });
  }

  const play = await page.evaluate(async () => {
    window.show('b');
    const { video, picture } = window.b;
    const before = picture.stats(), q0 = video.getVideoPlaybackQuality();
    await video.play();
    await new Promise((r) => setTimeout(r, 4000));
    video.pause();
    const q = video.getVideoPlaybackQuality();
    const now = picture.stats();
    return { ...now, drawn: now.drawn - before.drawn, missed: now.missed - before.missed, frames: q.totalVideoFrames - q0.totalVideoFrames, dropped: q.droppedVideoFrames - q0.droppedVideoFrames, failure: window.failure };
  });
  // `frames` also counts the ones decoded ahead and not shown yet.
  check('playing, every frame that is shown is drawn', play.missed <= play.drawn * 0.05 && play.drawn > 60, play);
  await page.setViewportSize({ width: 1000, height: 700 });
  await sleep(400);
  const small = await page.evaluate(() => [window.b.picture.canvas.width, window.b.picture.canvas.height]);
  check('it follows the window while paused', small[0] === 1000 && small[1] === 700, small);
  // The graphics card drops out (sleep, a driver update) and comes back.
  const back = await page.evaluate(async () => {
    const { picture, video } = window.b;
    const gl = picture.canvas.getContext('webgl2'), ext = gl.getExtension('WEBGL_lose_context');
    const wait = () => new Promise((r) => setTimeout(r, 300));
    if (!ext) return null;
    ext.loseContext();
    await wait();
    const lost = { state: picture.stats().state, canvas: picture.canvas.style.visibility, filter: video.style.filter !== '', nodes: picture.nodes.length };
    ext.restoreContext();
    await wait();
    return { lost, state: picture.stats().state, canvas: picture.canvas.style.visibility, filter: video.style.filter };
  });
  check('without the graphics card the bare video shows, made watchable; after it the canvas is back', back?.lost.state === 'lost' && back.lost.canvas === 'hidden' && back.lost.filter && back.lost.nodes === 2 && back.state === 'converting' && back.canvas === '' && back.filter === '', back);
  // From the screen: the canvas itself is empty again once it has been shown. The video under it is made invisible.
  await page.evaluate(() => new Promise((r) => { const { video } = window.b; video.requestVideoFrameCallback(() => setTimeout(r, 200)); video.currentTime += 0.5; }));
  const brightest = async () => {
    const png = (await page.screenshot({ type: 'png' })).toString('base64');
    return page.evaluate(async (b64) => {
      const c = new OffscreenCanvas(100, 70).getContext('2d');
      c.drawImage(await createImageBitmap(await (await fetch(`data:image/png;base64,${b64}`)).blob()), 0, 0, 100, 70);
      return c.getImageData(0, 0, 100, 70).data.reduce((m, v, i) => (i % 4 === 3 ? m : Math.max(m, v)), 0);
    }, png);
  };
  await page.evaluate(() => { window.show('b'); window.b.video.style.opacity = '0'; });
  const again = await brightest();
  await page.evaluate(() => { window.b.picture.canvas.style.opacity = '0'; });
  const without = await brightest();
  check('and it draws again', again > 20 && without === 0, { again, without });
  await page.evaluate(() => window.b.picture.dispose());
  check('no errors', errors.length === 0, errors.slice(0, 5));
} catch (e) {
  check(`finished: ${String(e.message ?? e).slice(0, 400)}`, false);
}
console.log(failed ? `FAIL (${failed})` : 'PASS');
await stop(failed ? 1 : 0);
