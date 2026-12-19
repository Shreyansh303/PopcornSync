// Measures the page's actual pipeline (TS demux + fMP4 mux, ffmpeg.wasm audio) in Node on a real movie.
// Usage: MOVIE_PATH="<path to .mkv>" node scripts/bench-pipeline.mjs [startSec=1800] [minutes=10] [encodeRepeat=300]
// Node 22.18+ runs the TypeScript sources directly (type stripping). Does nothing without MOVIE_PATH.
import fs from 'node:fs';
import { loadCore } from './ffmpeg-node.mjs';
import { NodeByteSource } from '../src/test/movie.ts';
import { FFMPEG_RECYCLE_EVERY, Remuxer, audioEncodeArgs, openMovie } from '../src/player/pipeline.ts';
import { parseClusters } from '../src/lib/mkv.ts';
import { windowIndexAt } from '../src/lib/planner.ts';

const moviePath = process.env.MOVIE_PATH;
if (!moviePath) { console.log('MOVIE_PATH is not set; nothing to measure. Set it to a local HEVC MKV to run this benchmark.'); process.exit(0); }
if (!fs.existsSync(moviePath)) { console.error('MOVIE_PATH does not point to an existing file.'); process.exit(1); }
const [startArg = '1800', minutesArg = '10', repeatArg = '300'] = process.argv.slice(2);

let { core, lines, loadMs } = await loadCore();
const heapMB = () => (core.HEAPU8 ? core.HEAPU8.length / 1e6 : NaN);
let encodeCalls = 0;
const encoder = {
  async encode(input, fmt) {
    if (encodeCalls > 0 && encodeCalls % FFMPEG_RECYCLE_EVERY === 0) ({ core, lines } = await loadCore()); // as the page does
    encodeCalls++;
    core.FS.writeFile(`/in.${fmt}`, input);
    lines.length = 0;
    const ret = core.exec(...audioEncodeArgs(`/in.${fmt}`, fmt, '/out.aac'));
    core.reset();
    core.FS.unlink(`/in.${fmt}`);
    if (ret !== 0) throw new Error(`ffmpeg exited ${ret}: ${lines.join(' | ')}`);
    const out = core.FS.readFile('/out.aac');
    core.FS.unlink('/out.aac');
    return out;
  },
};

const src = new NodeByteSource(moviePath);
const t0 = performance.now();
const plan = await openMovie(src);
console.log(`core load ${loadMs.toFixed(0)} ms; header+tracks+cues ${(performance.now() - t0).toFixed(0)} ms, ${(plan.info.bytesRead / 1e3).toFixed(0)} kB read`);
const remuxer = new Remuxer(src, plan, encoder);

const ticks = plan.ticksPerSec;
const first = windowIndexAt(plan.windows, Number(startArg) * ticks);
const wantSec = Number(minutesArg) * 60;
let wallVideo = 0, wallAudio = 0, media = 0, audioMedia = 0, peak = 0, bytes = 0, maxWin = 0, count = 0;
const tStart = performance.now();
for (let i = first; i < plan.windows.length && media < wantSec; i++, count++) {
  const r = await remuxer.produceWindow(i, i !== first);
  const v = r.readMs + r.parseMs + r.muxMs;
  const a = r.audioChunks.reduce((s, c) => s + c.encodeMs, 0);
  wallVideo += v; wallAudio += a; media += r.end - r.start; bytes += r.bytesRead;
  audioMedia += r.audioChunks.reduce((s, c) => s + c.mediaSec, 0);
  peak = Math.max(peak, r.inFlightBytes); maxWin = Math.max(maxWin, v + a);
}
const wall = performance.now() - tStart;
console.log(`windows ${first}..${first + count - 1} (${(media / 60).toFixed(1)} min of movie, ${(bytes / 1e9).toFixed(2)} GB read)`);
console.log(`  video read+parse+mux: ${(wallVideo / count).toFixed(1)} ms/window avg -> ${(media * 1000 / wallVideo).toFixed(0)}x realtime`);
console.log(`  audio encode: ${(wallAudio / Math.max(1, encodeCalls)).toFixed(0)} ms/chunk avg over ${encodeCalls} chunks -> ${(audioMedia * 1000 / wallAudio).toFixed(1)}x realtime`);
console.log(`  whole pipeline: ${(media * 1000 / wall).toFixed(1)}x realtime; slowest window ${maxWin.toFixed(0)} ms; peak movie bytes in JS ${(peak / 1e6).toFixed(1)} MB`);
console.log(`  DTS delay raised ${remuxer.delayIncreases}x, cto violations ${remuxer.ctoViolations}; wasm heap ${heapMB().toFixed(0)} MB`);

// Seek cost: first window + first audio chunk at a few positions, cold start of the pipeline state.
for (const sec of [0, 1800, 7200]) {
  const idx = windowIndexAt(plan.windows, sec * ticks);
  const s = performance.now();
  const r = await remuxer.produceWindow(idx, false);
  console.log(`seek to ${sec}s -> first window+audio ready in ${(performance.now() - s).toFixed(0)} ms (read ${r.readMs.toFixed(0)}, mux ${r.muxMs.toFixed(0)}, audio ${r.audioChunks.reduce((x, c) => x + c.encodeMs, 0).toFixed(0)})`);
}

// Exec reuse: the page runs ~1,200 encodes per movie. Find where one wasm instance breaks, then
// check that recycling the instance every FFMPEG_RECYCLE_EVERY encodes (what the page does) holds up.
const repeat = Number(repeatArg);
if (repeat > 0) {
  const parts = [];
  const audioTrack = plan.audio.number;
  const frameTicks = (plan.audio.defaultDurationNs ?? 32e6) / plan.info.timestampScaleNs;
  for (const w of plan.windows.slice(first, first + 2)) {
    const buf = await src.read(w.byteStart, w.byteEnd - w.byteStart);
    for (const f of parseClusters(buf, w.byteStart, { laceDurations: new Map([[audioTrack, frameTicks]]), stopAt: w.nextCue }).frames) {
      if (f.track === audioTrack) parts.push(f.data.slice());
    }
  }
  const es = new Uint8Array(parts.reduce((n, d) => n + d.length, 0));
  let o = 0;
  for (const d of parts) { es.set(d, o); o += d.length; }
  const fmt = plan.audioInputFormat;
  const chunkSec = (parts.length * frameTicks) / plan.ticksPerSec;
  const encodeOnce = (c) => {
    c.FS.writeFile(`/in.${fmt}`, es);
    const ret = c.exec(...audioEncodeArgs(`/in.${fmt}`, fmt, '/o.aac'));
    c.reset();
    c.FS.unlink(`/in.${fmt}`);
    c.FS.unlink('/o.aac');
    if (ret !== 0) throw new Error('exit ' + ret);
  };
  const fresh = (await loadCore()).core;
  let crashedAt = -1;
  for (let k = 0; k < repeat; k++) {
    try { encodeOnce(fresh); } catch (e) { crashedAt = k + 1; console.log(`exec reuse, one instance: encode #${k + 1} of ${chunkSec.toFixed(1)} s failed: ${e.message}`); break; }
  }
  if (crashedAt < 0) console.log(`exec reuse, one instance: ${repeat} encodes OK`);
  let c = null, loads = 0, loadTotal = 0;
  const times = [];
  for (let k = 0; k < repeat; k++) {
    if (k % FFMPEG_RECYCLE_EVERY === 0) { const s0 = performance.now(); c = (await loadCore()).core; loadTotal += performance.now() - s0; loads++; }
    const s1 = performance.now();
    encodeOnce(c);
    times.push(performance.now() - s1);
  }
  times.sort((a, b) => a - b);
  console.log(`exec reuse, recycled every ${FFMPEG_RECYCLE_EVERY}: ${repeat} encodes OK, median ${times[repeat >> 1].toFixed(0)} ms, p99 ${times[Math.floor(repeat * 0.99)].toFixed(0)} ms, ${loads} loads at ${(loadTotal / loads).toFixed(0)} ms`);
}
src.close();
