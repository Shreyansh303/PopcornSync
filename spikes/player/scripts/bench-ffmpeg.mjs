// Measures the single-thread ffmpeg.wasm core in Node against a real movie file.
// Usage: MOVIE_PATH="<path to .mkv>" node scripts/bench-ffmpeg.mjs   (Node 22.18+; does nothing without MOVIE_PATH)
// Path A: whole remux per keyframe-aligned window (-ss/-t, video copy, E-AC-3 -> AAC, fragmented MP4).
// Path B: audio-only transcode of a raw E-AC-3 payload held in MEMFS (what the TS-demux path feeds it).
import fs from 'node:fs';
import { loadCore, NodeFile, readStats } from './ffmpeg-node.mjs';
import { NodeByteSource } from '../src/test/movie.ts';
import { openMovie } from '../src/player/pipeline.ts';
import { windowIndexAt } from '../src/lib/planner.ts';

const moviePath = process.env.MOVIE_PATH;
if (!moviePath) { console.log('MOVIE_PATH is not set; nothing to measure. Set it to a local HEVC MKV to run this benchmark.'); process.exit(0); }
if (!fs.existsSync(moviePath)) { console.error('MOVIE_PATH does not point to an existing file.'); process.exit(1); }

// Window boundaries (keyframes) come from the file's own Cues.
const src = new NodeByteSource(moviePath);
const plan = await openMovie(src);
src.close();
const secOf = (ticks) => +(ticks / plan.ticksPerSec).toFixed(3);
const windowAt = (sec) => windowIndexAt(plan.windows, sec * plan.ticksPerSec);

const { core, lines, loadMs } = await loadCore();
console.log(`core load: ${loadMs.toFixed(0)} ms`);
core.FS.mkdir('/mnt');
core.FS.mount(core.FS.filesystems.WORKERFS, { files: [new NodeFile(moviePath, 'movie.mkv')] }, '/mnt');

function run(label, args, outPath) {
  lines.length = 0; readStats.calls = 0; readStats.bytes = 0; readStats.maxPos = 0;
  const t0 = performance.now();
  let ret;
  try {
    ret = core.exec(...args);
  } catch (e) {
    // A wasm trap leaves this instance unusable; report it and stop.
    console.log(`${label}: wasm crashed after ${(performance.now() - t0).toFixed(0)} ms: ${e.message}`);
    process.exit(0);
  }
  const ms = performance.now() - t0;
  core.reset();
  let outSize = 0, out = null;
  if (outPath) { try { out = core.FS.readFile(outPath); outSize = out.length; core.FS.unlink(outPath); } catch { /* missing */ } }
  const err = ret !== 0 ? lines.filter((l) => /error|invalid|failed/i.test(l)).slice(-3).join(' | ') : '';
  console.log(`${label}: ret=${ret} ${ms.toFixed(0)} ms, out ${(outSize / 1e6).toFixed(2)} MB, read ${(readStats.bytes / 1e6).toFixed(1)} MB in ${readStats.calls} calls, max pos ${(readStats.maxPos / 1e9).toFixed(2)} GB ${err}`);
  return { ret, ms, out };
}

function boxes(buf, start = 0, end = buf.length, depth = 0, acc = []) {
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const containers = new Set(['moov', 'trak', 'mdia', 'minf', 'stbl', 'mvex', 'moof', 'traf', 'edts', 'dinf']);
  let p = start;
  while (p + 8 <= end) {
    const size = dv.getUint32(p); const type = String.fromCharCode(...buf.subarray(p + 4, p + 8));
    if (size < 8) break;
    acc.push({ depth, type, size, p });
    if (containers.has(type)) boxes(buf, p + 8, p + size, depth + 1, acc);
    if (type === 'stsd') boxes(buf, p + 16, p + size, depth + 1, acc);
    if (type === 'hvc1' || type === 'hev1') boxes(buf, p + 8 + 78, p + size, depth + 1, acc);
    if (type === 'mp4a') boxes(buf, p + 8 + 28, p + size, depth + 1, acc);
    p += size;
  }
  return acc;
}

// Startup cost: open the file and stop almost immediately.
run('startup (open + 1 frame to null)', ['-hide_banner', '-i', '/mnt/movie.mkv', '-map', '0:v:0', '-c', 'copy', '-frames:v', '1', '-f', 'null', '-']);

const remuxArgs = (ss, t) => ['-hide_banner', '-ss', String(ss), '-t', String(t), '-i', '/mnt/movie.mkv', '-map', '0:v:0', '-map', '0:a:0',
  '-c:v', 'copy', '-tag:v', 'hvc1', '-c:a', 'aac', '-ac', '2', '-b:a', '192k',
  '-f', 'mp4', '-movflags', 'frag_keyframe+empty_moov+default_base_moof', '/w.mp4'];

let sample = null;
// windows at 0, 30 min and 2 h (clamped to the movie), one and two windows long
for (const [sec, n] of [[0, 1], [1800, 1], [7200, 1], [1800, 2], [7200, 2]]) {
  const k = Math.min(windowAt(sec), Math.max(0, plan.windows.length - n));
  const last = plan.windows[Math.min(k + n - 1, plan.windows.length - 1)];
  const ss = secOf(plan.windows[k].start); const t = +(secOf(last.end) - ss).toFixed(3);
  const r = run(`A whole remux ss=${ss}s t=${t}s`, remuxArgs(ss, t), '/w.mp4');
  if (r.ret === 0) console.log(`   realtime factor ${(t * 1000 / r.ms).toFixed(1)}x`);
  if (!sample && r.out) sample = r.out;
}
if (sample) {
  const list = boxes(sample);
  console.log('A output boxes:', list.filter((b) => b.depth <= 7 && !['mdat', 'moof'].includes(b.type) || b.depth === 0).slice(0, 60).map((b) => '  '.repeat(b.depth) + b.type).join('\n'));
}

// Path B: audio only. Get 32 s of raw E-AC-3 out of the MKV (stream copy), then time the transcode from MEMFS.
for (const ss of [0, secOf(plan.windows[windowAt(1800)].start)]) {
  const ex = run(`B extract 32 s raw ${plan.audioInputFormat} ss=${ss}`, ['-hide_banner', '-ss', String(ss), '-t', '32', '-i', '/mnt/movie.mkv', '-map', '0:a:0', '-c:a', 'copy', '-f', plan.audioInputFormat, '/a.eac3'], '/a.eac3');
  if (ex.ret !== 0) continue;
  for (const [label, codecArgs, fmt] of [['aac 192k', ['-c:a', 'aac', '-b:a', '192k'], 'adts'], ['libopus 160k', ['-c:a', 'libopus', '-b:a', '160k'], 'ogg']]) {
    core.FS.writeFile('/a.eac3', ex.out);
    const r = run(`B transcode 32 s ${plan.audioInputFormat} ${plan.audio.audio?.channels ?? "?"} ch -> stereo ${label}`, ['-hide_banner', '-f', plan.audioInputFormat, '-i', '/a.eac3', '-ac', '2', ...codecArgs, '-f', fmt, '/a.out'], '/a.out');
    core.FS.unlink('/a.eac3');
    if (r.ret === 0) console.log(`   realtime factor ${(32000 / r.ms).toFixed(1)}x, in ${(ex.out.length / 1e6).toFixed(2)} MB`);
  }
}
