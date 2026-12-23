// What a crash in the middle of a movie leaves behind goes without the site being opened again: Chrome is
// killed with movie data in the app's own storage bucket (src/viewer/opfs.ts), started again, and the profile
// folder is watched. Chrome looks for expired buckets about 5 minutes after the first site stores something
// (on an empty page it never does), so another site is opened, one that keeps a little like most do. Takes 6 to
// 7 minutes. The time to expire (6 hours in the app) is cut to 10 s here. No movie, no window.
import { spawn, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { chromium } from 'playwright-core';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const port = Number(process.env.E2E_PORT ?? 4221);
const base = `http://localhost:${port}/`;
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'popcorn-leftovers-'));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const mb = (d = dir) => fs.readdirSync(d, { withFileTypes: true }).reduce((n, e) => {
  try {
    return n + (e.isDirectory() ? mb(path.join(d, e.name)) : fs.statSync(path.join(d, e.name)).size / 1e6);
  } catch {
    return n;
  }
}, 0);
const open = () => chromium.launchPersistentContext(dir, { channel: process.env.E2E_CHANNEL ?? 'chrome', headless: true });
let failed = false;
const server = spawn(process.execPath, [path.join(root, 'node_modules/vite/bin/vite.js'), 'preview', '--port', String(port), '--strictPort', '--bypass-lock'], { cwd: root, stdio: 'ignore' });
const elsewhere = http.createServer((q, r) => r.setHeader('content-type', 'text/html').end('<title>Another site</title>')).listen(0, '127.0.0.1');
try {
  for (let i = 0; i < 50 && !(await fetch(base).then((r) => r.ok, () => false)); i++) await sleep(200);
  let context = await open();
  const page = await context.newPage();
  await page.goto(base);
  await page.evaluate(async () => {
    const bucket = await navigator.storageBuckets.open('popcornsync-movie', { expires: Date.now() + 10_000 });
    const top = await (await bucket.getDirectory()).getDirectoryHandle('popcornsync-viewer', { create: true });
    const w = await (await (await top.getDirectoryHandle('s-0123456789abcdef', { create: true })).getFileHandle('x.w', { create: true })).createWritable();
    await w.write(new Uint8Array(200e6));
    await w.close();
  });
  const full = mb();
  // The browser of this folder only, and at once: a crash.
  const find = `Get-CimInstance Win32_Process -Filter "Name='chrome.exe'" | Where-Object { $_.CommandLine -like '*${path.basename(dir)}*' -and $_.CommandLine -notlike '*--type=*' } | ForEach-Object { $_.ProcessId }`;
  const ids = process.platform === 'win32' ? spawnSync('powershell', ['-NoProfile', '-Command', find], { encoding: 'utf8' }).stdout.trim().split(/\s+/).filter(Boolean) : [];
  for (const id of ids) spawnSync('taskkill', ['/PID', id, '/T', '/F']);
  if (!ids.length) await context.close();
  await sleep(12_000);
  const left = mb();
  context = await open();
  const other = await context.newPage(); // the app stays closed
  await other.goto(`http://127.0.0.1:${elsewhere.address().port}/`);
  await other.evaluate(() => new Promise((done, failed) => {
    const r = indexedDB.open('anything', 1);
    r.onsuccess = () => done();
    r.onerror = () => failed(r.error);
  }));
  const t0 = Date.now();
  while (mb() > left - 150 && Date.now() - t0 < 480_000) await sleep(5000);
  const after = mb();
  failed = !(full > 200 && left > 200 && after < left - 150);
  console.log(`${failed ? 'FAIL' : 'PASS'} ${Math.round(full)} MB with a movie, ${Math.round(left)} after Chrome was ${ids.length ? 'killed' : 'closed'}, ${Math.round(after)} once it had run again for ${((Date.now() - t0) / 60_000).toFixed(1)} min with another site open, never this one`);
  await context.close();
} catch (e) {
  failed = true;
  console.log(`FAIL ${String(e?.message ?? e).slice(0, 400)}`);
} finally {
  server.kill();
  elsewhere.close();
  await sleep(500);
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5 });
}
process.exit(failed ? 1 : 0);
