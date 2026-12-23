// Subtitles in real Chrome, two people with separate profiles: finding the file (folder, several files,
// a drop, the test hook), sharing both ways, shared timing and keys, the layer over the picture, a late
// join, reloads, and nothing left in storage. No movie and no window (set E2E_HEADLESS=0 to watch):
// the "movie" is a small junk file, and the layer is drawn over a blank canvas stream
// (popcornSubs.preview). Two independent parts, each with its own Chrome and room, run side by side.
// Run after `npm run build`; needs playwright-core. Takes about a minute.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4191);
const base = `http://localhost:${port}/?dev=1&voice=0`;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const errors = [];
let failed = 0;
let server;
const browsers = [];
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'popcornsync-subs-'));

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

const stamp = (s) => new Date(s * 1000).toISOString().slice(11, 23).replace('.', ',');
const srt = (...cues) => cues.map(([a, b, t], i) => `${i + 1}\n${stamp(a)} --> ${stamp(b)}\n${t}\n`).join('\n');
const ONE = srt([1, 3, 'Hello'], [10, 100_000, 'Still <i>here</i>']);
const TWO = srt([1, 3, 'Bonjour'], [10, 100_000, 'Toujours là']);
function folder(name, files) {
  const dir = path.join(tmp, name);
  for (const [file, text] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(dir, file)), { recursive: true });
    fs.writeFileSync(path.join(dir, file), text);
  }
  return dir;
}

const state = (page) => page.evaluate(() => window.popcornSubs.state());
const at = (page, t) => page.evaluate((sec) => window.popcornSubs.at(sec).join('|'), t);
const shows = (page, t, text, ms) => until(async () => (await at(page, t)) === text, ms);
const gone = (page) => until(async () => (await state(page)).file === null);
const offsets = (pages, ms) => until(async () => (await Promise.all(pages.map(state))).every((s) => s.offsetMs === ms));
const note = (page) => page.locator('.subs-note').textContent();
const panel = (page) => page.locator('.subs-panel');
const movieInput = (page) => page.getByLabel('Movie file');
const folderInput = (page) => page.locator('input.folder-input');

/** Two people, each with a browser profile of their own, and a room of their own. */
async function people() {
  const room = `subs-${crypto.randomBytes(6).toString('hex')}`;
  const pass = crypto.randomBytes(12).toString('hex');
  const browser = await chromium.launch({
    channel: process.env.E2E_CHANNEL ?? 'chrome',
    headless: process.env.E2E_HEADLESS !== '0',
    args: ['--mute-audio', '--disable-features=WebRtcHideLocalIpsWithMdns'],
  });
  browsers.push(browser);
  const laptop = async (name, url = base) => {
    const context = await browser.newContext();
    const page = await context.newPage();
    page.on('pageerror', (e) => errors.push(`${name}: ${e.message}`));
    await page.goto(url);
    return page;
  };
  const join = async (page, name, role) => {
    const p = page.locator('section.stream-dev');
    await p.getByLabel('Room').fill(room);
    await p.getByLabel('Passphrase').fill(pass);
    await p.getByLabel('Name').fill(name);
    await p.getByLabel('Role').selectOption(role);
    await p.getByRole('button', { name: 'Join' }).click();
  };
  const reload = async (page, name, role) => {
    await page.reload();
    await join(page, name, role);
  };
  return { laptop, join, reload };
}

/** A blank moving "picture" in the page's first video, with the subtitle layer over it. */
const fakePicture = (page) =>
  page.evaluate(async () => {
    const canvas = Object.assign(document.createElement('canvas'), { width: 640, height: 268 });
    const g = canvas.getContext('2d');
    let n = 0;
    setInterval(() => {
      g.fillStyle = n++ % 2 ? '#123' : '#124';
      g.fillRect(0, 0, 640, 268);
    }, 40);
    const video = document.querySelector('video');
    video.muted = true;
    video.srcObject = canvas.captureStream(25);
    await video.play();
    window.popcornSubs.preview(true);
  });

const geometry = (page) =>
  page.evaluate(() => {
    const layer = document.querySelector('.subs-layer');
    const lines = document.querySelector('.subs-lines');
    if (!layer || !lines) return null;
    const pic = layer.getBoundingClientRect();
    const text = lines.getBoundingClientRect();
    const video = document.querySelector('video').getBoundingClientRect();
    const hit = document.elementFromPoint(text.x + text.width / 2, text.y + text.height / 2);
    return {
      size: parseFloat(getComputedStyle(lines).fontSize) / pic.height,
      shape: pic.width / pic.height,
      inside: pic.left >= video.left - 1 && pic.right <= video.right + 1 && pic.top >= video.top - 1 && pic.bottom <= video.bottom + 1,
      // From the picture's top, as a fraction of its height.
      top: (text.top - pic.top) / pic.height,
      bottom: (text.bottom - pic.top) / pic.height,
      catches: Boolean(hit?.closest('.subs-layer')),
      italic: lines.querySelector('i')?.textContent ?? null,
    };
  });

async function stop() {
  await Promise.all(browsers.map((b) => b.close().catch(() => {})));
  server?.kill();
  fs.rmSync(tmp, { recursive: true, force: true });
}
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => void stop().then(() => process.exit(130)));

async function main() {
  // The test hook: a junk "movie" with an .srt beside it.
  const hook = folder('hook', { 'clip.mkv': 'not really a movie', 'clip.srt': ONE });
  const env = { ...process.env, MOVIE_PATH: path.join(hook, 'clip.mkv') };
  delete env.SUBS_PATH;
  server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, env, stdio: 'ignore' });
  if (!(await until(async () => (await fetch(base)).ok, 30_000))) throw new Error('vite preview did not come up');
  await Promise.all([sharing(), lifecycle()]);
  check('no page errors', errors.length === 0, errors);
}

/** A folder, both ways, timing and keys, the layer, full screen, remove. */
async function sharing() {
  const { laptop, join } = await people();
  const [ann, bo] = await Promise.all([laptop('Ann'), laptop('Bo')]);
  await Promise.all([join(ann, 'Ann', 'host'), join(bo, 'Bo', 'viewer')]);

  await folderInput(ann).setInputFiles(folder('one', { 'Film.mkv': 'junk', 'Film.en.srt': ONE, 'other.srt': TWO, 'readme.txt': 'x' }));
  check('a folder: the .srt named after the movie loads by itself', await shows(ann, 2, 'Hello', 60_000), await state(ann));
  check('and reaches the other side', await shows(bo, 2, 'Hello', 60_000), await state(bo));
  const got = (await state(bo)).file;
  const addedBy = await until(async () => (await panel(bo).textContent()).includes('Added by Ann. Your laptop got a copy.'));
  check('with its language and who added it', got?.language === 'en' && got.from === 'peer' && addedBy, [got, await panel(bo).textContent()]);
  check('the host sees where it came from', (await panel(ann).textContent()).includes('Subtitles: English (.srt), found next to the movie'));

  // This test page asks for the other's name once a second; the note over there says it.
  check('the host knows who is there', await until(async () => (await panel(ann).textContent()).includes('shared with Bo')), await panel(ann).textContent());

  // Added by hand on the viewer's side.
  // Every note Ann is shown, as it comes.
  await ann.evaluate(() => {
    window.__notes = [];
    new MutationObserver(() => window.__notes.push(document.querySelector('.subs-note')?.textContent)).observe(document.body, { childList: true, subtree: true, characterData: true });
  });
  await panel(bo).locator('input[type=file]').setInputFiles({ name: 'Film.fr.srt', mimeType: 'text/plain', buffer: Buffer.from(TWO) });
  check('the viewer changes the file for both', (await shows(ann, 2, 'Bonjour')) && (await shows(bo, 2, 'Bonjour')), await state(ann));
  check('with a note over there', await until(async () => ann.evaluate(() => window.__notes.includes('Bo changed subtitles: French'))), await ann.evaluate(() => [...new Set(window.__notes)]));

  // Timing from both sides; keys.
  await sleep(2600);
  await ann.bringToFront();
  await ann.locator('h1').click();
  await ann.keyboard.press(']');
  check('] moves both 0.1 s later', (await offsets([ann, bo], 100)) && (await at(bo, 1.05)) === '' && (await at(bo, 1.1)) === 'Bonjour', await state(bo));
  await sleep(2600);
  const sent = (await ann.evaluate(() => window.popcornSubs.stats())).statesSent;
  await ann.keyboard.down(']');
  await sleep(1150); // 0, 500, 750, 1000 ms
  await ann.keyboard.up(']');
  const held = (await state(ann)).offsetMs;
  check('held, it repeats', held >= 400 && held <= 600, held);
  const arrived = await offsets([bo], held);
  const statesSent = (await ann.evaluate(() => window.popcornSubs.stats())).statesSent - sent;
  check('and goes out as one change', arrived && statesSent === 1, { arrived, statesSent });
  const words = `moved subtitles ${((held - 100) / 1000).toFixed(1)} s later`;
  check('with one note on each side', (await note(ann)) === `You ${words}` && (await until(async () => (await note(bo)) === `Ann ${words}`)), [await note(ann), await note(bo)]);
  await panel(bo).getByRole('button', { name: 'Show subtitles earlier, [' }).click();
  check('the viewer retimes too', await offsets([ann, bo], held - 100), await state(ann));
  await panel(ann).getByRole('button', { name: 'Reset' }).click();
  check('Reset, for both', (await offsets([ann, bo], 0)) && (await until(async () => (await note(bo)) === 'Ann reset the subtitle timing')));
  await Promise.all([ann, bo].map((p) => p.evaluate(() => window.popcornSubs.retime(300))));
  check('both at once: they end the same', await offsets([ann, bo], 300), [await state(ann), await state(bo)]);
  await ann.evaluate(() => window.popcornSubs.reset());
  await offsets([bo], 0);

  // Shift pressed during a hold: the key then comes up as "}", and the steps must still stop.
  await ann.keyboard.down('BracketRight');
  await ann.keyboard.down('Shift');
  await ann.keyboard.up('BracketRight');
  await ann.keyboard.up('Shift');
  const stopped = (await state(ann)).offsetMs;
  await sleep(1200);
  check('a hold ends even when Shift hides the key’s release', (await state(ann)).offsetMs === stopped, { stopped, later: (await state(ann)).offsetMs });
  await ann.evaluate(() => window.popcornSubs.reset());

  // Typing keeps the keys to itself.
  await ann.locator('section.local-movie input[aria-label="Seek to time"]').click();
  await ann.keyboard.type('[c]');
  check('keys are off while typing', (await state(ann)).offsetMs === 0 && (await ann.evaluate(() => window.popcornSubs.settings().on)));
  await ann.locator('h1').click();

  // The layer.
  await fakePicture(ann);
  await ann.evaluate(() => window.popcornSubs.add('a.en.srt', '1\n00:00:00,000 --> 20:00:00,000\nTwo <i>lines</i>\nof text\n'));
  const drawn = () => until(async () => (await geometry(ann)) !== null);
  await drawn();
  const g = await geometry(ann);
  check('over the picture, letterboxed with it', g.inside && Math.abs(g.shape - 640 / 268) < 0.02, g);
  check('6.3% of the picture high, at the bottom', Math.abs(g.size - 0.063) < 0.001 && g.bottom <= 0.98 && g.top >= 0.8, g);
  check('it never catches clicks, and keeps italics', !g.catches && g.italic === 'lines', g);
  await panel(ann).getByLabel('Extra large').check();
  await panel(ann).getByLabel('Dark box behind subtitles').check();
  check('size and box are applied', await until(async () => Math.abs((await geometry(ann)).size - 0.093) < 0.001 && (await ann.locator('.subs-lines .boxed').count()) === 1));
  check('they are this person’s own', (await bo.evaluate(() => window.popcornSubs.settings().size)) === 'm');
  // With the pointer the focus goes back to the page; with the keyboard it stays.
  const focus = () => ann.evaluate(() => document.activeElement?.tagName);
  const clicked = [];
  for (const label of ['Extra large', 'Dark box behind subtitles']) {
    await panel(ann).getByText(label, { exact: true }).click(); // the words
    clicked.push(await focus());
    await panel(ann).getByLabel(label, { exact: true }).click(); // the control
    clicked.push(await focus());
  }
  await panel(ann).getByLabel('Dark box behind subtitles').focus();
  await ann.keyboard.press('Space');
  await ann.keyboard.press('Space');
  check('after a click on a setting the keys go to the movie again', clicked.every((t) => t === 'BODY') && (await focus()) === 'INPUT', { clicked, keyboard: await focus() });
  await ann.locator('h1').click();
  await ann.keyboard.press('c');
  check('C turns them off', await until(async () => (await ann.locator('.subs-layer').count()) === 0));
  await ann.keyboard.press('c');
  check('and on', await drawn());

  // Cue changes against the picture's own time.
  await ann.evaluate(() => {
    const video = document.querySelector('video');
    const t = Math.ceil(video.currentTime) + 2;
    window.__late = null;
    new MutationObserver((_, o) => {
      if (!document.querySelector('.subs-lines')?.textContent.includes('NOW')) return;
      window.__late = video.currentTime - t;
      o.disconnect();
    }).observe(document.body, { childList: true, subtree: true, characterData: true });
    const f = (s) => new Date(s * 1000).toISOString().slice(11, 23);
    return window.popcornSubs.add('b.srt', `1\n${f(t)} --> ${f(t + 30)}\nNOW\n`);
  });
  await until(async () => (await ann.evaluate(() => window.__late)) !== null);
  const late = await ann.evaluate(() => window.__late);
  check('a cue comes within 50 ms of its time', late !== null && late >= -0.005 && late <= 0.05, late);
  await ann.evaluate(() => window.popcornSubs.retime(-600_000));
  check('and retiming applies at once', await until(async () => (await ann.locator('.subs-lines').count()) === 0, 1000));

  // Full screen: the layer goes into the full-screen element.
  await ann.evaluate(() => window.popcornSubs.add('c.srt', '1\n00:00:00,000 --> 20:00:00,000\nfull\n'));
  await ann.locator('h1').click();
  await ann.keyboard.press('f');
  const full = await until(() => ann.evaluate(() => Boolean(document.fullscreenElement)), 3000);
  check('they show in full screen', full && (await until(() => ann.evaluate(() => Boolean(document.fullscreenElement?.querySelector('.subs-lines'))))), { full });
  await ann.evaluate(() => document.fullscreenElement && document.exitFullscreen());

  await panel(bo).getByRole('button', { name: 'Remove' }).click();
  check('Remove takes them away from both', (await gone(ann)) && (await gone(bo)) && (await until(async () => (await ann.locator('.subs-layer').count()) === 0)));
  check('with a note', await until(async () => (await note(ann)) === 'Bo removed the subtitles'), await note(ann));
}

/** Several files, a drop, a folder picker, the test hook, a late join, reloads, storage. */
async function lifecycle() {
  const { laptop, join, reload } = await people();
  const ann = await laptop('Ann', `${base}&movie=/__movie`);
  await join(ann, 'Ann', 'host');

  // Before anyone else is there.
  await movieInput(ann).setInputFiles([
    { name: 'Show.mkv', mimeType: 'video/x-matroska', buffer: Buffer.from('junk') },
    { name: 'Show.srt', mimeType: 'text/plain', buffer: Buffer.from(TWO) },
  ]);
  check('the movie and .srt picked together', await shows(ann, 2, 'Bonjour'), await state(ann));
  await folderInput(ann).setInputFiles(folder('two', { 'A.mkv': 'junk a', 'B.mkv': 'junk bb', 'B.srt': ONE }));
  const choice = ann.locator('.movie-choice');
  await choice.getByRole('button', { name: 'A.mkv' }).click();
  check('several movies: pick one; another movie clears the old subtitles', await gone(ann), await state(ann));
  await folderInput(ann).setInputFiles(path.join(tmp, 'two'));
  await choice.getByRole('button', { name: 'B.mkv' }).click();
  check('and its own .srt loads', await shows(ann, 2, 'Hello'), await state(ann));
  await ann.evaluate((text) => {
    const data = new DataTransfer();
    data.items.add(new File(['junk'], 'Drop.mkv'));
    data.items.add(new File([text], 'Drop.srt'));
    document.querySelector('section.local-movie').dispatchEvent(new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true }));
  }, TWO);
  check('dropped files', await shows(ann, 2, 'Bonjour'), await state(ann));
  // Any other file: the movie and its subtitles stay. Beside the drop area: the page stays.
  const stays = await ann.evaluate(() => {
    const drop = (where) => {
      const data = new DataTransfer();
      data.items.add(new File(['junk'], 'Drop.fr.ass'));
      const e = new DragEvent('drop', { dataTransfer: data, bubbles: true, cancelable: true });
      document.querySelector(where).dispatchEvent(e);
      return e.defaultPrevented;
    };
    return [drop('section.local-movie'), drop('.subs-panel')];
  });
  await sleep(300);
  check('a file of another kind changes nothing', stays.every(Boolean) && (await shows(ann, 2, 'Bonjour')) && (await ann.getByText('No movie found there.').count()) === 1, { stays, state: await state(ann) });
  // The folder picker itself cannot be driven: a stand-in folder.
  await ann.evaluate((text) => {
    const file = (name, content) => ({ kind: 'file', name, getFile: async () => new File([content], name) });
    const dir = (name, children) => ({ kind: 'directory', name, async *values() { yield* children; } });
    window.showDirectoryPicker = async () => dir('Pick', [file('Pick.mkv', 'junk'), dir('Subs', [file('2_English.srt', text)])]);
  }, ONE);
  await ann.getByRole('button', { name: 'Choose a folder' }).click();
  check('“Choose a folder”, with the .srt in Subs', (await shows(ann, 2, 'Hello')) && (await state(ann)).file?.language === 'en', await state(ann));
  await ann.getByRole('button', { name: /^Play test movie/ }).click();
  const fromHook = () => until(async () => (await state(ann)).file?.name === 'subtitles.srt');
  check('the test hook serves the .srt beside the movie', (await fromHook()) && (await at(ann, 2)) === 'Hello', await state(ann));
  await ann.evaluate(() => window.popcornSubs.retime(200));

  // A late join, then reloads.
  const bo = await laptop('Bo');
  await join(bo, 'Bo', 'viewer');
  check('a late join gets the file and timing', (await shows(bo, 2, 'Hello', 60_000)) && (await offsets([bo], 200)), await state(bo));
  await reload(bo, 'Bo', 'viewer');
  check('a viewer reload gets them again', (await shows(bo, 2, 'Hello', 60_000)) && (await offsets([bo], 200)), await state(bo));
  await reload(ann, 'Ann', 'host');
  check('a host reload gets them back from the viewer', (await shows(ann, 2, 'Hello', 60_000)) && (await offsets([ann, bo], 200)), await state(ann));
  await ann.getByRole('button', { name: /^Play test movie/ }).click();
  await until(async () => (await state(ann)).file?.found === true);
  check('and opening the movie again changes nothing', (await at(bo, 2)) === 'Hello' && (await offsets([ann, bo], 200)) && (await state(ann)).file?.found === true, await state(ann));

  // Nothing left behind.
  await bo.evaluate(() => window.popcornSubs.retime(100));
  await bo.locator('h1').click();
  await bo.keyboard.press('c');
  await bo.keyboard.press('c');
  const left = await bo.evaluate(async () => {
    const opfs = [];
    const walk = async (dir, at) => {
      for await (const [name, handle] of dir.entries()) {
        if (handle.kind === 'directory') await walk(handle, `${at}${name}/`);
        else opfs.push(at + name);
      }
    };
    await walk(await navigator.storage.getDirectory(), '');
    for (const n of (await navigator.storageBuckets?.keys()) ?? []) await walk(await (await navigator.storageBuckets.open(n)).getDirectory(), `${n}:`);
    return {
      local: { ...localStorage },
      session: { ...sessionStorage },
      indexed: (await indexedDB.databases()).map((d) => d.name),
      caches: await caches.keys(),
      cookie: document.cookie,
      opfs,
    };
  });
  const settingsOnly = Object.keys(left.local).every((k) => k === 'popcornsync-subs-settings') && /^\{"on":true,"size":"m","box":false\}$/.test(left.local['popcornsync-subs-settings'] ?? '');
  const elsewhere = JSON.stringify([left.session, left.indexed, left.caches, left.cookie, left.opfs]);
  check('nothing but the settings is stored on the viewer’s laptop', settingsOnly && !/Hello|\.srt|subs/i.test(elsewhere) && left.caches.length === 0 && left.opfs.length === 0, left);
  await bo.locator('section.stream-dev').getByRole('button', { name: 'Leave' }).click();
  check('and after leaving the room there is nothing', await gone(bo));
}

const limit = setTimeout(() => {
  console.log('FAIL timed out');
  void stop().then(() => process.exit(1));
}, 240_000);
const t0 = Date.now();
await main().catch((e) => {
  failed++;
  console.log(`FAIL ${e.message}`);
});
clearTimeout(limit);
await stop();
console.log(`${failed ? 'FAIL' : 'PASS'}: subtitles in Chrome, ${Math.round((Date.now() - t0) / 1000)} s`);
process.exit(failed ? 1 : 0);
