// The movie night (?ui=1) with a real movie, two people, a window each, muted: invite, join, choose,
// ready, Start, then 20 s each of the gap between the two and of dropped frames with the controls
// shown, with them hidden, and with the bare picture (everything over it taken away), the viewer
// reloads, and 10 s more. Chrome's fake microphone only. Run after `npm run build`:
//
//   MOVIE_PATH=/path/to/movie.mkv node scripts/night-movie.mjs [maker|joiner] [end|close|jump|line|skip|cut]
//
// The first argument says who hosts. With `end`, instead of the measuring: the last seconds of the
// movie, the end screen, what is left on the viewer's disk, "Copy details" and "Watch again" (a minute). With
// `close`: the viewer's tab is closed in the middle, and what it stored has to go by itself (a minute). With
// `jump`: paused, a jump far ahead by either person, and what each laptop loads before anyone presses play
// (a minute). With `carry`: left in the middle and carried on, in the same lobby and after both reloaded (a
// minute). With `line`: a minute of the movie over a pretend internet line (LINE, default 5g; see
// net-emu.mjs), every stall and how far ahead the viewer has loaded. With `skip`: over the same line, big
// skips while it plays, by either person; it has to carry on by itself. With `cut`: the line goes dead
// while it plays, for each of CUTS seconds (default 3,12,40), and it has to come back by itself. These three
// use a browser per person. DIST=/other/build plays another build (to compare).
// BACK=1 with `line` starts an hour in and ends with a jump back by an hour (the viewer's cache is full by
// then if SECONDS is 600). SUBS_PATH (optional) is served beside the movie; E2E_HDR=ignore plays although
// Chrome reports the HDR picture as unsupported. About two and a half minutes.
import { letIn } from './let-in.mjs';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { chromium } from 'playwright-core';
import { EMU_CHROME_ARGS, LINES, startLine } from './net-emu.mjs';
import { absStats } from './watch-stats.mjs';
import { root, sample, sleep, writeFakeVoice } from './watch-lib.mjs';

const hosting = process.argv[2] === 'joiner' ? 'joiner' : 'maker';
const toTheEnd = process.argv.includes('end');
const closing = process.argv.includes('close');
const jumping = process.argv.includes('jump');
const carrying = process.argv.includes('carry');
const lineMode = process.argv.includes('line');
const skipping = process.argv.includes('skip');
const cutting = process.argv.includes('cut');
const port = Number(process.env.E2E_PORT ?? 4203);
const base = `http://localhost:${port}/`;
const app = `${base}?ui=1${process.env.E2E_HDR === 'ignore' ? '&hdr=ignore' : ''}`;
if (!fs.existsSync(process.env.MOVIE_PATH ?? '')) {
  console.error('night-movie: set MOVIE_PATH to a local movie');
  process.exit(2);
}
let failed = 0;
let server = null;
const browsers = [];
let line = null;
/** With `close`: the viewer's browser with a profile of its own. */
let own = null;
let profile = null;
const errors = [];
const started = Date.now();
const at = () => `${String(Math.round((Date.now() - started) / 1000)).padStart(3)} s`;
const check = (name, ok, detail) => {
  if (!ok) failed++;
  console.log(`${at()} ${ok ? 'ok  ' : 'FAIL'} ${name}${detail === undefined ? '' : ` ${JSON.stringify(detail)}`}`);
  return ok;
};
async function until(what, fn, ms = 30_000) {
  const end = Date.now() + ms;
  for (;;) {
    if (await fn().catch(() => false)) return check(what, true);
    if (Date.now() > end) throw new Error(`never: ${what}`);
    await sleep(100);
  }
}
const night = (page) => page.evaluate(() => window.popcornNight?.state() ?? null);
const is = (what, page, test, ms) => until(what, async () => test(await night(page)), ms);
const moving = (page) => page.evaluate(() => window.popcornSync?.stats().moving === true);

async function inSync(name, host, viewer, seconds) {
  const gaps = [];
  for (let i = 0; i < seconds * 4; i++) {
    const s = await sample(host, viewer);
    if (s.both) gaps.push(s.gapMs);
    await sleep(250);
  }
  const g = absStats(gaps);
  check(`${name}: gap p95 under 50 ms over ${seconds} s`, g.samples >= seconds * 3 && g.p95Ms < 50, g);
}

const frames = (page) => page.evaluate(() => {
  const q = document.querySelector('.player__video video').getVideoPlaybackQuality();
  return { total: q.totalVideoFrames, dropped: q.droppedVideoFrames };
});

const picture = (page) => page.evaluate(() => window.popcornNight.report().player?.picture ?? null);

/** Every kind of run ends with this: an HDR movie is converted by the page, frame by frame, and nothing complained. */
async function finish(host, viewer) {
  // MISSED: the share of frames that may be missed, for a slow machine that plays both sides.
  if (process.env.SHOTS) {
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    for (const [who, page] of [['host', host], ['viewer', viewer]]) {
      await page.bringToFront();
      await controls([page], true);
      await page.screenshot({ path: path.join(process.env.SHOTS, `night-${who}.png`) });
    }
  }
  const both = [await picture(host), await picture(viewer)];
  if (both.every((p) => p && p.state !== 'no HDR movie')) {
    check('the HDR picture is converted on both, without missing frames', both.every((p) => p.state === 'converting' && p.drawn > 50 && p.missed <= Math.max(5, p.drawn * Number(process.env.MISSED ?? 0.02))), both);
  }
  check('no page or console errors', errors.length === 0, errors.slice(0, 8));
}

/** 20 s as the screen is: the gap, and each laptop's frames. */
async function stretch(name, host, viewer) {
  const before = [await frames(host), await frames(viewer)];
  await inSync(name, host, viewer, 20);
  const after = [await frames(host), await frames(viewer)];
  const [h, v] = after.map((a, i) => ({ frames: a.total - before[i].total, dropped: a.dropped - before[i].dropped }));
  console.log(`      ${name}: host ${h.dropped} of ${h.frames} frames dropped, viewer ${v.dropped} of ${v.frames}`);
  return h.dropped + v.dropped;
}

/** The pointer on the control bar holds it; anywhere else it goes 3 s after the last move. */
async function controls(pages, shown) {
  for (const page of pages) {
    const size = await page.evaluate(() => [window.innerWidth, window.innerHeight]);
    await page.mouse.move(size[0] / 2, shown ? size[1] - 40 : size[1] / 3, { steps: 3 });
  }
  await sleep(shown ? 500 : 4000);
  for (const page of pages) {
    check(`the controls are ${shown ? 'shown' : 'hidden'}`, (await page.evaluate(() => Boolean(document.querySelector('.controls') && !document.querySelector('.controls').closest('.is-hidden')))) === shown);
  }
}

/** Every file in this browser's own storage for the site, with its size. */
const stored = (page) => page.evaluate(async () => {
  const files = [];
  const walk = async (dir, at) => {
    for await (const [name, h] of dir.entries()) {
      if (h.kind === 'directory') await walk(h, `${at}${name}/`);
      else files.push([at + name, (await h.getFile()).size]);
    }
  };
  await walk(await navigator.storage.getDirectory(), '');
  for (const n of (await navigator.storageBuckets?.keys()) ?? []) await walk(await (await navigator.storageBuckets.open(n)).getDirectory(), `${n}:`);
  return files;
});

/** The tab closed in the middle: nobody opens the site again, and still nothing may stay (src/viewer/cleaner.ts). */
async function closeTab(viewer) {
  await until('parts of the movie are on the viewer’s disk', async () => (await stored(viewer)).reduce((n, f) => n + f[1], 0) > 50e6);
  const context = viewer.context();
  const before = (await stored(viewer)).reduce((n, f) => n + f[1], 0);
  // Whether a closing page still gets its own delete done is a matter of luck. Here it never does.
  await viewer.evaluate(() => void (FileSystemDirectoryHandle.prototype.removeEntry = () => new Promise(() => {})));
  await context.newPage(); // Chrome stays open
  await viewer.close();
  // Looked at from a page without the app in it, which cleans up nothing itself.
  await sleep(3000);
  const look = await context.newPage();
  await look.route(`${base}empty`, (r) => r.fulfill({ contentType: 'text/html', body: '<!doctype html><title>empty</title>' }));
  await look.goto(`${base}empty`);
  const left = await stored(look);
  check('3 s after the tab was closed its movie is gone, by itself', left.length === 0, { beforeMB: Math.round(before / 1e6), leftMB: Math.round(left.reduce((n, f) => n + f[1], 0) / 1e6), files: left.length });
}

async function theEnd(host, viewer) {
  const title = (await night(host)).movie;
  await until('parts of the movie are on the viewer’s disk', async () => (await stored(viewer)).reduce((n, f) => n + f[1], 0) > 5e6);
  await host.bringToFront();
  await host.locator('.seek').focus();
  await host.keyboard.press('End');
  await is('the end screen on the host', host, (s) => s.stage === 'ended', 40_000);
  await is('and on the viewer', viewer, (s) => s.stage === 'ended', 10_000);
  await is('the viewer has deleted the movie', viewer, (s) => s.deleted, 15_000);
  await is('and the host knows', host, (s) => s.deleted, 5000);
  const left = await stored(viewer);
  check('nothing is left on the viewer’s disk', left.length === 0, left.length);
  if (process.env.SHOTS) for (const [who, page] of [['host', host], ['viewer', viewer]]) await page.screenshot({ path: path.join(process.env.SHOTS, `end-${who}.png`) });

  for (const [who, page] of [['host', host], ['viewer', viewer]]) {
    await page.evaluate(() => {
      window.copied = '';
      navigator.clipboard.writeText = async (text) => void (window.copied = text);
    });
    await page.locator('.topbar button').last().click();
    const button = page.locator('[data-details]');
    if (!(await button.isVisible().catch(() => false))) await page.getByRole('tab', { name: /room/i }).click();
    await button.click();
    const text = await page.evaluate(() => window.copied);
    const key = await page.evaluate(() => JSON.parse(localStorage.getItem('popcornsync.room')).key);
    const bad = [key, '.mkv', '.srt', title?.title ?? 'no title', path.basename(process.env.MOVIE_PATH), os.userInfo().username, ...Object.values(os.networkInterfaces()).flat().map((n) => n.address)]
      .filter((w) => w && text.toLowerCase().includes(w.toLowerCase()));
    if (/\b(Ann|Bo)\b/i.test(text)) bad.push('a name'); // whole words: "channels" has one in it
    check(`"Copy details" on the ${who} has numbers and nothing private`, text.includes('stage=ended') && text.split('\n').length > 20 && bad.length === 0, [text.split('\n').length, bad.length]);
    if (process.env.SHOTS) fs.writeFileSync(path.join(process.env.SHOTS, `details-${who}.txt`), text);
    await page.keyboard.press('Escape');
  }

  await host.bringToFront();
  await host.getByRole('button', { name: 'Watch again', exact: true }).click();
  await until('"Watch again" plays it on both, from the beginning', async () => (await moving(host)) && (await moving(viewer)) && (await host.evaluate(() => window.popcornSync.stats().positionSec)) < 30, 40_000);
  await sleep(3000);
  await inSync('the second time', host, viewer, 5);
}

const loaded = (page) => page.evaluate(() => {
  const v = document.querySelector('.player__video video');
  const s = window.popcornSync.stats();
  const off = v.currentTime - s.positionSec;
  const ranges = [...Array(v.buffered.length)].map((_, i) => [v.buffered.start(i) - off, v.buffered.end(i) - off]);
  const here = ranges.find(([a, b]) => a <= s.positionSec + 0.3 && b > s.positionSec);
  return { at: Math.round(s.positionSec), paused: v.paused, seeking: v.seeking, ready: v.readyState, ahead: here ? Math.round(here[1] - s.positionSec) : 0, bar: [...document.querySelectorAll('.seek__buffered')].map((b) => b.getAttribute('style')).join(' ') };
});

/** Paused: a jump of half an hour is loaded on both laptops while still paused, and play then starts at once. */
async function jumps(host, viewer) {
  for (const [who, page] of [['the host', host], ['the viewer', viewer]]) {
    if (await moving(host)) await page.keyboard.press('k');
    await until(`${who} paused it, on both`, async () => !(await moving(host)) && !(await moving(viewer)), 5000);
    await sleep(1500);
    const from = (await loaded(host)).at;
    await page.mouse.move(400, 300);
    const bar = await page.locator('.seek').boundingBox();
    const length = await night(page).then((s) => s.movie.durationSec);
    await page.mouse.click(bar.x + (bar.width * (from + 1800)) / length, bar.y + bar.height / 2);
    const jumped = Date.now();
    const seen = {};
    for (const t of [500, 1000, 2000, 4000, 8000]) {
      await sleep(jumped + t - Date.now());
      const [h, v] = [await loaded(host), await loaded(viewer)];
      seen[t] = v;
      console.log(`      ${t} ms after: host ${JSON.stringify(h)}\n               viewer ${JSON.stringify(v)}`);
    }
    const v = seen[8000];
    check(`${who} jumped while paused: the viewer has it loaded, still paused`, v.paused && !v.seeking && v.ready >= 3 && v.ahead >= 10 && v.at > from + 1700, v);
    await page.bringToFront();
    await page.evaluate(() => document.querySelector('.player').focus());
    const pressed = Date.now();
    await page.keyboard.press('k');
    await until('play starts on both', async () => (await moving(host)) && (await moving(viewer)), 20_000);
    check('at once', Date.now() - pressed < 1500, Date.now() - pressed);
    await sleep(3000);
  }
}

/** Left in the middle and carried on, twice: once by a press in the same lobby, once after both reloaded there. */
async function carryOn(host, viewer) {
  const length = (await night(host)).movie.durationSec;
  await viewer.bringToFront();
  await viewer.mouse.move(400, 300);
  const bar = await viewer.locator('.seek').boundingBox();
  await viewer.mouse.click(bar.x + bar.width / 2, bar.y + bar.height / 2);
  await until('it plays on from the middle', async () => (await loaded(viewer)).at > length * 0.4 && (await moving(host)) && (await moving(viewer)), 40_000);
  await sleep(8000); // the spot is saved every 5 s
  for (const how of ['in the same lobby', 'after both reloaded']) {
    const before = (await loaded(host)).at;
    if (how === 'in the same lobby') {
      await viewer.mouse.move(420, 320);
      await viewer.locator('.player-exit').click();
      await viewer.getByRole('button', { name: 'Exit for both', exact: true }).click();
      await is('back in the lobby', host, (s) => s.stage === 'lobby');
    } else {
      await Promise.all([host.reload(), viewer.reload()]);
      await is('both back in the lobby', host, (s) => s?.synced && s.stage === 'lobby', 60_000);
      await is('the viewer too', viewer, (s) => s?.synced, 60_000);
      await host.evaluate(() => window.popcornNight.chooseTestMovie());
      await is('the same file is chosen again', viewer, (s) => s.movie !== null && s.canPlay.you === true, 40_000);
    }
    await is(`${how}: the spot is offered`, viewer, (s) => Math.abs(s.resume - before) < 12, 20_000);
    await viewer.bringToFront();
    await viewer.keyboard.press('r');
    await is('ready', host, (s) => s.start.allowed, 40_000);
    await host.bringToFront();
    const spot = (await night(host)).resume;
    const pressed = Date.now();
    const anyway = host.getByRole('button', { name: 'Stream anyway', exact: true });
    if (await anyway.isVisible()) await anyway.click();
    await host.getByRole('button', { name: /^Carry on from/ }).click();
    await until(`${how}: both play again`, async () => (await moving(host)) && (await moving(viewer)), 60_000);
    const [h, v] = [await loaded(host), await loaded(viewer)];
    check('from the spot, not from the beginning', Math.abs(h.at - spot) < 8 && Math.abs(v.at - spot) < 8, { spot, host: h.at, viewer: v.at, afterMs: Date.now() - pressed });
    await sleep(10_000);
    const [h2, v2] = [await loaded(host), await loaded(viewer)];
    check('and they stay together for the next 10 s', Math.abs(h2.at - v2.at) < 1 && v2.at - v.at > 7, { host: h2, viewer: v2 });
  }
}

/** Seconds of the movie the viewer has from here on, without a gap. */
const leadOf = (page) => page.evaluate(() => {
  const s = window.popcornSync.stats();
  const total = window.popcornNight.state().movie.durationSec;
  let end = s.positionSec;
  const parts = [...document.querySelectorAll('.seek__buffered')].map((b) => [parseFloat(b.style.left), parseFloat(b.style.width)].map((x) => (x * total) / 100)).sort((a, b) => a[0] - b[0]);
  for (const [from, length] of parts) if (from <= end + 0.5) end = Math.max(end, from + length);
  return Math.round(end - s.positionSec);
});
const cards = (page) => page.evaluate(() => [...document.querySelectorAll('.layer-card, .card')].map((c) => c.textContent.trim()).filter(Boolean).join(' / ').slice(0, 80));

/** Watches both for `seconds`: every stretch in which either stands still. */
async function watchStalls(host, viewer, seconds) {
  const stalls = [];
  const leads = [];
  const heard = { host: [], viewer: [] };
  let open = null;
  const t0 = Date.now();
  for (let i = 0; Date.now() - t0 < seconds * 1000; i++) {
    const t = Date.now() - t0;
    const [h, v] = [await moving(host), await moving(viewer)];
    if (!(h && v) && !open) open = { at: Math.round(t / 100) / 10, who: h ? 'viewer' : v ? 'host' : 'both', card: await cards(viewer) };
    if (h && v && open) {
      stalls.push({ ...open, ms: t - open.at * 1000 });
      open = null;
    }
    if (i % 10 === 0) leads.push(await leadOf(viewer));
    if (i % 10 === 5) {
      for (const [who, p] of [['host', host], ['viewer', viewer]]) {
        const v = await p.evaluate(() => { const s = window.popcornVoice?.stats(); return s?.inbound && { conceal: s.inbound.concealPct, buffer: s.inbound.jitterBufferMs, rtt: s.rttMs, ceiling: s.health.ceilingBps }; });
        if (v) heard[who].push(v);
      }
    }
    await sleep(200);
  }
  if (open) stalls.push({ ...open, ms: seconds * 1000 - open.at * 1000 });
  return { stalls, leads, heard };
}

/** A click on the seek bar, and until both play there. */
async function jumpTo(page, sec, host, viewer) {
  await page.bringToFront();
  await page.mouse.move(400, 300);
  await page.mouse.move(420, 320);
  const bar = await page.locator('.seek').boundingBox();
  await page.mouse.click(bar.x + (bar.width * sec) / (await night(page)).movie.durationSec, bar.y + bar.height / 2);
  await sleep(300);
  await until(`both play from ${Math.round(sec / 60)} min on`, async () => (await moving(host)) && (await moving(viewer)) && Math.abs((await loaded(viewer)).at - sec) < 60, 30_000);
}

async function overTheLine(host, viewer) {
  for (const p of [host, viewer]) await p.mouse.move(400, 300);
  if (process.env.BACK) await jumpTo(host, 3600, host, viewer);
  const seconds = Number(process.env.SECONDS ?? 60);
  const before = await line.stats();
  const { stalls, leads, heard } = await watchStalls(host, viewer, seconds);
  const after = await line.stats();
  const mine = hosting === 'maker' ? 'a' : 'b';
  const bytes = after[mine].bytes - before[mine].bytes;
  console.log(`      seconds loaded ahead, every 2 s: ${leads.join(' ')}`);
  console.log(`      ${Math.round((bytes * 8) / seconds / 1e6)} Mbps went over the line`);
  console.log(`      host: ${JSON.stringify(await host.evaluate(() => window.popcornNight.netLog().filter((e) => /lane/.test(e.type ?? e.t ?? '')).slice(-6)))}`);
  for (const [who, list] of Object.entries(heard)) {
    const col = (k) => list.map((v) => v[k]).filter((x) => x !== null).sort((a, b) => a - b);
    const at = (k, q) => { const c = col(k); return c.length ? Math.round(c[Math.min(c.length - 1, Math.floor(c.length * q))] * 10) / 10 : null; };
    console.log(`      voice heard by the ${who}: made up ${at('conceal', 0.5)}% (worst ${at('conceal', 1)}%), delay ${at('buffer', 0.5)} ms (worst ${at('buffer', 1)}), round trip ${at('rtt', 0.5)} ms (worst ${at('rtt', 1)}), pace held at ${at('ceiling', 0) ?? 'nothing'}`);
    if (process.env.VERBOSE) console.log(`        delay every 2 s: ${list.map((v) => Math.round(v.buffer ?? 0)).join(' ')}\n        round trip:      ${list.map((v) => Math.round(v.rtt ?? 0)).join(' ')}`);
  }
  if (process.env.SHOTS && !process.env.DIST) {
    fs.mkdirSync(process.env.SHOTS, { recursive: true });
    for (const [who, p] of [['host', host], ['viewer', viewer]]) {
      await p.bringToFront();
      await p.mouse.move(500, 300);
      await p.getByRole('button', { name: 'Connection', exact: true }).hover();
      await sleep(500);
      console.log(`      ${who}: ${(await p.locator('.conn__card').innerText()).replace(/\s+/g, ' ')}`);
      await p.screenshot({ path: path.join(process.env.SHOTS, `globe-${who}.png`) });
    }
  }
  const still = stalls.reduce((n, s) => n + s.ms, 0);
  check(`${seconds} s of the movie without a stop`, stalls.length === 0, { stops: stalls.length, stillMs: Math.round(still), stalls: stalls.slice(0, 8) });
  if (process.env.BACK) {
    await jumpTo(viewer, 300, host, viewer);
    const back = await watchStalls(host, viewer, 40);
    check('back by an hour: no stop, and the lead grows there too', back.stalls.length === 0 && Math.max(...back.leads) > 55, { stops: back.stalls, leads: back.leads.join(' ') });
  }
}

/** Big skips while it plays: it has to carry on by itself, on both. */
async function skips(host, viewer) {
  const length = (await night(host)).movie.durationSec;
  const skip = async (name, page, how) => {
    if (!(await moving(host)) || !(await moving(viewer))) await until('it plays before the skip', async () => (await moving(host)) && (await moving(viewer)), 20_000).catch(() => {});
    const from = (await loaded(host)).at;
    await page.bringToFront();
    const to = await how(page, from);
    const t0 = Date.now();
    let steady = 0;
    let first = null;
    while (Date.now() - t0 < 30_000 && steady < 10) {
      const on = (await moving(host)) && (await moving(viewer)) && Math.abs((await loaded(host)).at - to) < 60;
      if (on) first ??= Date.now() - t0;
      else first = null;
      steady = on ? steady + 1 : 0;
      await sleep(200);
    }
    const ok = steady >= 10;
    check(`${name}: both carry on by themselves`, ok, { afterMs: first });
    if (ok) return;
    for (const [who, p] of [['host', host], ['viewer', viewer]]) {
      console.log(`      ${who}: ${JSON.stringify(await loaded(p))} ${JSON.stringify(await p.evaluate(() => { const v = window.popcornSync.view(); return { view: v, stats: window.popcornSync.stats().expectedSec }; }))} card ${await cards(p)}`);
    }
    await page.keyboard.press('k');
    await sleep(1500);
    await page.keyboard.press('k');
    await sleep(3000);
  };
  const click = (sec) => async (page) => {
    await page.mouse.move(400, 300);
    await page.mouse.move(420, 320);
    const bar = await page.locator('.seek').boundingBox();
    await page.mouse.click(bar.x + (bar.width * sec) / length, bar.y + bar.height / 2);
    return sec;
  };
  const arrows = (key, times, step) => async (page, from) => {
    await page.evaluate(() => document.querySelector('.player').focus());
    for (let i = 0; i < times; i++) {
      await page.keyboard.press(key);
      await sleep(150);
    }
    return from + times * step;
  };
  if (process.env.BURSTS !== 'only') {
  await skip('the host skips 25 minutes on', host, click(1500));
  await skip('the viewer skips 40 minutes on', viewer, click(3900));
  await skip('the host presses the arrow twelve times', host, arrows('ArrowRight', 12, 10));
  await skip('the viewer skips three times in a row', viewer, async (page) => {
    await click(5000)(page);
    await sleep(700);
    await click(6200)(page);
    await sleep(700);
    return click(7000)(page);
  });
  await skip('back by an hour', host, click(3000));
  }

  // Anything goes: bursts of skips by both, close together. After each burst it has to carry on by itself.
  let seed = Number(process.env.SEED ?? 1);
  const random = () => ((seed = (seed * 48271) % 2147483647) / 2147483647);
  const burst = async (n) => {
    const did = [];
    for (let i = 0; i < n; i++) {
      const page = random() < 0.5 ? host : viewer;
      const who = page === host ? 'h' : 'v';
      const kind = random();
      if (kind < 0.5) {
        const sec = Math.round(random() * (length - 600));
        await click(sec)(page);
        did.push(`${who}:${sec}`);
      } else {
        const key = ['ArrowRight', 'ArrowLeft', 'ArrowRight', 'ArrowRight'][Math.floor(random() * 4)];
        const times = 1 + Math.floor(random() * 6);
        await page.evaluate(() => document.querySelector('.player').focus());
        for (let k = 0; k < times; k++) await page.keyboard.press(key, { delay: 20 });
        did.push(`${who}:${key === 'ArrowLeft' ? '-' : '+'}${times}`);
      }
      await sleep(random() * random() * 2500);
    }
    return did.join(' ');
  };
  const times = [];
  for (let r = 0; r < Number(process.env.ROUNDS ?? 8); r++) {
    const did = await burst(2 + Math.floor(random() * 5));
    const t0 = Date.now();
    let steady = 0;
    while (Date.now() - t0 < 20_000 && steady < 8) {
      steady = (await moving(host)) && (await moving(viewer)) ? steady + 1 : 0;
      await sleep(150);
    }
    if (steady >= 8) {
      times.push(Date.now() - t0 - 1200);
      await sleep(random() * 2000);
      continue;
    }
    check(`burst ${r + 1} (${did}): both carry on by themselves`, false);
    for (const [who, p] of [['host', host], ['viewer', viewer]]) {
      console.log(`      ${who}: ${JSON.stringify(await loaded(p))} ${JSON.stringify(await p.evaluate(() => { const { peer, seeks, ...st } = window.popcornSync.stats(); return { view: window.popcornSync.view(), st, last: seeks.slice(-3) }; }))} card ${await cards(p)}`);
      if (process.env.REPORTS) fs.writeFileSync(`${process.env.REPORTS}-${who}.json`, JSON.stringify(await p.evaluate(() => ({ ...window.popcornNight.report?.(), trace: window.__trace, now: performance.now() })), null, 1));
    }
    return;
  }
  check(`${times.length} bursts of skips by both: it carried on by itself every time`, times.length > 0, { afterMs: times });
}

/** The line goes dead for a while. Afterwards it plays on, by itself, and loads as fast as before. */
async function cuts(host, viewer) {
  const usual = LINES[process.env.LINE ?? '5g'];
  const lanesUp = () => host.evaluate(() => window.popcornNight.netLog().filter((e) => e.type === 'lanes').at(-1)?.data?.up ?? 0);
  await sleep(15_000);
  for (const seconds of (process.env.CUTS ?? '3,12,40').split(',').map(Number)) {
    const before = { lead: await leadOf(viewer), at: (await loaded(host)).at };
    await line.set({ lossPct: 100 });
    const { stalls } = await watchStalls(host, viewer, seconds);
    await line.set({ lossPct: usual.lossPct });
    const back = Date.now();
    let steady = 0;
    let afterMs = null;
    while (Date.now() - back < 60_000 && steady < 10) {
      const on = (await moving(host)) && (await moving(viewer));
      afterMs = on ? (afterMs ?? Date.now() - back) : null;
      steady = on ? steady + 1 : 0;
      await sleep(200);
    }
    check(`dead for ${seconds} s: both carry on by themselves`, steady >= 10, { afterMs, leadBefore: before.lead, lead: await leadOf(viewer), stops: stalls.map((s) => [s.at, s.who, s.card]) });
    if (steady < 10) console.log(`      ${await cards(host)} | ${await cards(viewer)}`);
    const was = await line.stats();
    const lead = await leadOf(viewer);
    const rest = await watchStalls(host, viewer, 12);
    const now = await line.stats();
    const mine = hosting === 'maker' ? 'a' : 'b';
    const mbps = Math.round(((now[mine].bytes - was[mine].bytes) * 8) / 12 / 1e6);
    const [h, v] = [await loaded(host), await loaded(viewer)];
    check('and it stays so, at full speed again', rest.stalls.length === 0 && (mbps >= 25 || (await leadOf(viewer)) > 60) && Math.abs(h.at - v.at) <= 1, { mbps, lead: [lead, await leadOf(viewer)], lanes: await lanesUp(), stops: rest.stalls });
  }
}

async function main() {
  if (await fetch(base).then(() => true, () => false)) throw new Error(`${base} is already in use`);
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock', ...(process.env.DIST ? ['--outDir', process.env.DIST] : [])], { cwd: root, stdio: 'ignore' });
  await until('the preview server is up', async () => (await fetch(base)).ok);
  const voice = writeFakeVoice(path.join(os.tmpdir(), 'night-movie-voice.wav'));
  const overLine = lineMode || skipping || cutting;
  if (overLine) line = await startLine(LINES[process.env.LINE ?? '5g']);
  const options = {
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: process.env.E2E_HEADLESS === '1',
    args: [
      '--mute-audio', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream', `--use-file-for-fake-audio-capture=${voice}`,
      '--autoplay-policy=no-user-gesture-required',
      ...(overLine ? EMU_CHROME_ARGS : ['--disable-features=WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding']),
    ],
  };
  const launch = () => chromium.launch(options);
  browsers.push(await launch());
  if (overLine) browsers.push(await launch());
  const laptop = async (who, left) => {
    const viewport = { width: 960, height: 600 };
    let context;
    if (closing && who !== hosting) {
      // A profile on the disk, as people have: a private one keeps the storage in memory, where deleting takes no time.
      profile = fs.mkdtempSync(path.join(os.tmpdir(), 'night-movie-profile-'));
      context = await chromium.launchPersistentContext(profile, { ...options, viewport });
      own = context;
    } else context = await browsers[who === 'joiner' ? browsers.length - 1 : 0].newContext({ viewport });
    if (line) {
      await context.grantPermissions(['microphone'], { origin: new URL(base).origin });
      await line.attach(context, who === 'maker' ? 'a' : 'b');
    }
    if (process.env.REPORTS) await context.addInitScript(() => { window.__trace = []; });
    const page = await context.newPage();
    await page.addInitScript(letIn);
    page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
    page.on('console', (m) => {
      const url = m.location()?.url ?? '';
      if (/^WebSocket connection to 'wss:/.test(m.text())) return; // a public relay is down; with all of them down the two would not meet
      if (m.type() === 'error' && !url.endsWith('/favicon.ico')) errors.push(`${who}: ${m.text()} ${url ? new URL(url).pathname : ''}`);
    });
    const cdp = await context.newCDPSession(page);
    const { windowId } = await cdp.send('Browser.getWindowForTarget');
    await cdp.send('Browser.setWindowBounds', { windowId, bounds: { left, top: 40 } }).catch(() => {});
    return page;
  };
  const maker = await laptop('maker', 0);
  const joiner = await laptop('joiner', 700);

  await maker.goto(app);
  await maker.locator('[data-make]').first().click();
  await maker.locator('#setup-you').fill('Ann');
  await maker.keyboard.press('Tab');
  await maker.keyboard.type('Bo');
  await maker.keyboard.press('Enter');
  const link = await maker.locator('#invite-link').inputValue({ timeout: 20_000 });
  const invite = new URL(link);
  if (process.env.E2E_HDR === 'ignore') invite.searchParams.set('hdr', 'ignore');
  await joiner.goto(invite.href);
  await joiner.locator('#invite-name').press('Enter', { timeout: 20_000 });
  await sleep(3000);
  if (!(await maker.locator('.lobby').count())) await maker.goto(app);
  await is('invited and joined: both in the lobby', maker, (s) => s?.synced, 60_000);
  await is('the joiner too', joiner, (s) => s?.synced, 60_000);

  const host = hosting === 'maker' ? maker : joiner;
  const viewer = hosting === 'maker' ? joiner : maker;
  await host.bringToFront();
  await host.evaluate(() => window.popcornNight.chooseTestMovie());
  await is(`the ${hosting} chose the movie and hosts`, host, (s) => s.role === 'host' && s.movie !== null);
  await is('it plays on the other laptop', host, (s) => s.canPlay.them === true);
  if (process.env.SPEEDTEST !== '0') await is('the connection was measured', host, (s) => s.speed.measured !== null, 40_000);
  const lobby = await night(host);
  console.log(`      link ${Math.round(((lobby.speed.measured ?? 0) * 8) / 1e6)} Mbps, movie ${Math.round((lobby.speed.need * 8) / 1e6)} Mbps, subtitles ${lobby.subs.file ? 'attached' : 'none'}`);
  await viewer.bringToFront();
  await viewer.keyboard.press('r');
  await is('ready', host, (s) => s.start.allowed);
  await host.bringToFront();
  const pressed = Date.now();
  const anyway = host.getByRole('button', { name: 'Stream anyway', exact: true });
  if (await anyway.isVisible()) await anyway.click(); // the lobby's warning about a slow connection
  await host.getByRole('button', { name: 'Start the movie', exact: true }).click();
  await until('the movie plays on both', async () => (await moving(host)) && (await moving(viewer)), 60_000);
  console.log(`      ${Date.now() - pressed} ms after the press`);
  const fullNow = (p) => p.evaluate(() => Boolean(document.fullscreenElement && document.querySelector('.player')));
  const fulls = [await fullNow(host), await fullNow(viewer)];
  check('full screen on both, with no other press', fulls.every(Boolean) || process.env.DIST !== undefined, fulls);
  // One screen here: two full-screen windows would cover each other.
  for (const p of [host, viewer]) await p.evaluate(() => document.fullscreenElement && document.exitFullscreen());
  await viewer.bringToFront();
  await viewer.evaluate(() => {
    window.fullCalls = 0;
    window.fullErrors = [];
    window.keysSeen = [];
    window.addEventListener('keydown', (e) => window.keysSeen.push(`${e.key} ${e.isTrusted} ${document.hasFocus()}`), true);
    const real = Element.prototype.requestFullscreen;
    Element.prototype.requestFullscreen = function (...a) {
      window.fullCalls++;
      return real.apply(this, a).catch((e) => {
        window.fullErrors.push(`${e.message}; active ${navigator.userActivation.isActive}; ${document.visibilityState}`);
        throw e;
      });
    };
  });
  if (overLine) {
    await (lineMode ? overTheLine : skipping ? skips : cuts)(host, viewer);
    await finish(host, viewer);
    return;
  }
  await viewer.keyboard.press('f');
  await sleep(2000);
  const full = await viewer.evaluate(() => [document.fullscreenElement?.classList.contains('player') ?? false, window.fullCalls, window.fullErrors, window.keysSeen, document.hasFocus(), document.querySelector('.layer-notes')?.textContent]);
  check('and F brings it back', full[0], full.slice(1));
  await sleep(3000);
  const both = [host, viewer];
  if (closing) {
    await closeTab(viewer);
    check('no page or console errors', errors.length === 0, errors.slice(0, 8));
    return;
  }
  if (carrying) {
    await carryOn(host, viewer);
    await finish(host, viewer);
    return;
  }
  if (jumping) {
    await jumps(host, viewer);
    await finish(host, viewer);
    return;
  }
  if (toTheEnd) {
    await theEnd(host, viewer);
    await finish(host, viewer);
    return;
  }
  await controls(both, true);
  const shown = await stretch('controls shown', host, viewer);
  await controls(both, false);
  const hidden = await stretch('controls hidden', host, viewer);
  for (const page of both) await page.evaluate((css) => { const s = new CSSStyleSheet(); s.replaceSync(css); document.adoptedStyleSheets.push(s); }, '.player__stage > :not(.player__video) { display: none !important; }');
  const bare = await stretch('bare picture', host, viewer);
  // A frame or two either way is the laptop, not the screen.
  check('no more frames dropped with the player than with the bare picture', shown <= bare + 5 && hidden <= bare + 5, { shown, hidden, bare });

  await viewer.reload();
  await until('the viewer reloads straight back into the movie', async () => (await night(viewer))?.stage === 'watching' && (await moving(viewer)) && (await moving(host)), 40_000);
  const need = await night(viewer);
  check('without a press', need.needPress === false);
  await sleep(4000);
  await inSync('after the reload', host, viewer, 10);
  const pos = await host.evaluate(() => window.popcornSync.stats().positionSec);
  check('further on, not from the beginning', pos > 30, Math.round(pos));
  await finish(host, viewer);
}

const watchdog = setTimeout(async () => {
  console.log('night-movie: timed out');
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  line?.close();
  server?.kill();
  process.exit(1);
}, Math.max(220_000, (Number(process.env.SECONDS ?? 60) + 120) * 1000));
try {
  await main();
} catch (e) {
  check('the run', false, e.message);
  for (const context of [...browsers.flatMap((b) => b.contexts()), ...(own ? [own] : [])]) for (const p of context.pages()) console.log(JSON.stringify(await night(p).catch(() => null)));
} finally {
  clearTimeout(watchdog);
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  await own?.close().catch(() => {});
  if (profile) fs.rmSync(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  line?.close();
  server?.kill();
}
console.log(`\n${failed ? `FAIL: ${failed} check(s)` : 'PASS'} in ${Math.round((Date.now() - started) / 1000)} s, ${hosting} hosting`);
process.exit(failed ? 1 : 0);
