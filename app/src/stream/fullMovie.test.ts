// Whole-movie check (opt-in): every window of the movie goes host provider -> HostStreamer -> fake
// channels -> room -> RemoteProvider, and each one is checked for byte-identical delivery (SHA-256
// of what the host handed out against what arrived), a clean decode and continuous times.
//
//   MOVIE_PATH=/path/to/movie.mkv FULL_MOVIE=1 npm test -- fullMovie
//
// Skipped unless both variables are set, so a normal `npm test` stays fast. It takes about as long
// as the movie's production time (minutes). FULL_MOVIE_OUT=<file> also writes the numbers as JSON.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type FFmpegCore, loadCore } from '../../scripts/ffmpeg-node.mjs';
import { type AudioEncoder, type MoviePlan, audioEncodeArgs, openMovie } from '../media/pipeline.ts';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { joinRoom } from '../net/room.ts';
import { MOVIE_PATH, NodeByteSource, movieAvailable } from '../test/movie.ts';
import { RemoteProvider } from '../viewer/remoteProvider.ts';
import { HostStreamer } from './hostStreamer.ts';
import { LocalProvider } from './localProvider.ts';
import { decodeWireWindow, encodeWireWindow } from './wire.ts';
import * as fs from 'node:fs';

const enabled = movieAvailable && process.env.FULL_MOVIE === '1';
if (movieAvailable && !enabled) console.warn('[tests] FULL_MOVIE=1 is not set; the full-movie test is skipped.');

/** The ffmpeg.wasm core in Node, reloaded every RECYCLE encodes (as the page recycles its worker). */
class NodeEncoder implements AudioEncoder {
  calls = 0;
  loads = 0;
  private core: FFmpegCore | null = null;
  private lines: string[] = [];
  private static readonly RECYCLE = 60;
  async encode(input: Uint8Array<ArrayBuffer>, fmt: 'eac3' | 'ac3'): Promise<Uint8Array> {
    if (!this.core || this.calls % NodeEncoder.RECYCLE === 0) {
      ({ core: this.core, lines: this.lines } = await loadCore());
      this.loads++;
    }
    const core = this.core;
    this.calls++;
    core.FS.writeFile(`/in.${fmt}`, input);
    this.lines.length = 0;
    const ret = core.exec(...audioEncodeArgs(`/in.${fmt}`, fmt, '/out.aac'));
    core.reset();
    core.FS.unlink(`/in.${fmt}`);
    if (ret !== 0) throw new Error(`ffmpeg exited ${ret}: ${this.lines.join(' | ')}`);
    const out = core.FS.readFile('/out.aac');
    core.FS.unlink('/out.aac');
    return out;
  }
}

const sha256 = async (b: Uint8Array<ArrayBuffer>) =>
  Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', b)), (x) => x.toString(16).padStart(2, '0')).join('');

/** Gap or overlap allowed between consecutive windows' video and audio (seconds). Audio joins exactly (see README). */
const JOIN_TOL = 1e-6;
/** A window's audio may start late or end early by up to this (two AAC frames at 48 kHz is 43 ms). */
const EDGE_TOL = 0.1;
const AHEAD = 3;

describe.skipIf(!enabled)('Full movie through host, link and viewer provider (FULL_MOVIE=1)', () => {
  let src: NodeByteSource;
  let plan: MoviePlan;
  beforeAll(async () => {
    src = new NodeByteSource(MOVIE_PATH);
    plan = await openMovie(src);
  });
  afterAll(() => src?.close());

  it('delivers every window intact, decodable and continuous', async () => {
    const encoder = new NodeEncoder();
    const provider = new LocalProvider(src, plan, encoder);
    const info = await provider.header();
    const { header, streamId } = info;
    const total = header.windows.length;
    // FULL_MOVIE_WINDOWS=N checks only the first N windows (a quick trial run).
    const n = Math.min(total, Number(process.env.FULL_MOVIE_WINDOWS) || total);

    // What the host hands to the streamer, hashed as sent.
    const hostHash = new Map<number, string>();
    const hostGet = provider.get.bind(provider);
    provider.get = async (index, opts) => {
      const w = await hostGet(index, opts);
      hostHash.set(index, await sha256(encodeWireWindow(index, streamId, w)));
      return w;
    };

    const clock = new FakeClock();
    const hub = new FakeSignalingHub({ clock, bandwidthBytesPerSec: 200e6, latencyMs: 2 });
    const opts = { signaling: hub.factory, clock, relayUrls: ['wss://relay.example'] };
    const host = joinRoom('movie-night', 'correct horse battery staple 42', 'Ann', { role: 'host', ...opts });
    const viewer = joinRoom('movie-night', 'correct horse battery staple 42', 'Bo', { role: 'viewer', ...opts });
    expect(await clock.until(() => host.linked && viewer.linked, 10_000)).toBe(true);
    const streamer = new HostStreamer(host, provider);
    const remote = new RemoteProvider(viewer, { clock, requestTimeoutMs: 3_600_000 });
    let linkLost = 0;
    viewer.events.on('link-lost', () => linkLost++);

    // Raw bytes as they arrive, for the hash and the strict decode.
    const raw = new Map<number, Uint8Array<ArrayBuffer>>();
    const idIndex = new Map<number, number>();
    viewer.events.on('window', (w) => {
      if (w.index < total) raw.set(w.index, w.bytes);
      idIndex.set(w.id, w.index);
    });

    const wait = async <T>(p: Promise<T>): Promise<T> => {
      let done = false;
      p.then(() => (done = true), () => (done = true));
      await clock.until(() => done, 3_600_000, 10, 300_000);
      return p;
    };
    const rhead = await wait(remote.header());
    expect(rhead.streamId).toBe(streamId);
    expect(rhead.header.windows.length).toBe(total);

    const problems: string[] = [];
    const problem = (s: string) => problems.length < 50 && problems.push(s);
    let prevEnd: number | null = null;
    let prevAudioEnd: number | null = null;
    let bytes = 0;
    let maxAudioChunks = 0;
    let noAudio = 0;
    let worstEdge = 0;
    const t0 = Date.now();
    const pending: Promise<unknown>[] = [];
    for (let i = 0; i < Math.min(AHEAD, n); i++) pending.push(remote.get(i));
    for (let i = 0; i < n; i++) {
      const w = (await wait(pending[i])) as Awaited<ReturnType<typeof remote.get>>;
      if (i + AHEAD < n) pending.push(remote.get(i + AHEAD));
      const row = header.windows[i];
      const start = row.startSec + header.offsetSec;
      const end = start + row.durationSec;

      // 1. SHA-256 of what arrived is what the host sent; the bytes decode strictly.
      const got = raw.get(i);
      if (!got) {
        problem(`window ${i}: no raw bytes seen`);
        continue;
      }
      raw.delete(i);
      bytes += got.length;
      const sent = hostHash.get(i);
      if (sent !== (await sha256(got))) problem(`window ${i}: SHA-256 differs from what the host sent`);
      try {
        const d = decodeWireWindow(got, { streamId, index: i });
        if (d.window.start !== w.start || d.window.end !== w.end) problem(`window ${i}: decoded times differ from the provider's`);
      } catch (e) {
        problem(`window ${i}: decodeWireWindow threw ${(e as Error).message}`);
      }

      // 2. Times against the header, and with the neighbours.
      if (Math.abs(w.start - start) > 1e-3 || Math.abs(w.end - end) > 1e-3) problem(`window ${i}: ${w.start}-${w.end} is not the header's ${start}-${end}`);
      if (prevEnd !== null && Math.abs(w.start - prevEnd) > JOIN_TOL) problem(`window ${i}: video starts ${w.start}, the previous ended ${prevEnd}`);
      prevEnd = w.end;
      const chunks = w.audioChunks;
      maxAudioChunks = Math.max(maxAudioChunks, chunks.length);
      if (chunks.length === 0) {
        noAudio++;
        problem(`window ${i}: no audio`);
        continue;
      }
      for (let j = 0; j < chunks.length; j++) {
        const c = chunks[j];
        if (!(c.appendEnd > c.appendStart)) problem(`window ${i}: audio chunk ${j} is empty or backwards`);
        const before = j === 0 ? prevAudioEnd : chunks[j - 1].appendEnd;
        if (before !== null && Math.abs(c.appendStart - before) > JOIN_TOL) problem(`window ${i}: audio chunk ${j} starts ${c.appendStart}, the one before ended ${before}`);
      }
      prevAudioEnd = chunks[chunks.length - 1].appendEnd;
      // The audio of a window spans the window, give or take the frame grid (the window's own edges).
      const lead = chunks[0].appendStart - w.start;
      const tail = w.end - chunks[chunks.length - 1].appendEnd;
      worstEdge = Math.max(worstEdge, Math.abs(lead), Math.abs(tail));
      if (Math.abs(lead) > EDGE_TOL || (i < n - 1 && Math.abs(tail) > EDGE_TOL)) {
        problem(`window ${i}: audio ${chunks[0].appendStart}-${prevAudioEnd} against video ${w.start}-${w.end}`);
      }
    }
    const wallSec = (Date.now() - t0) / 1000;

    const ps = provider.stats();
    const rs = remote.stats();
    const durationSec = header.windows.slice(0, n).reduce((s, r) => s + r.durationSec, 0);
    const numbers = {
      windows: n,
      movieSec: Math.round(durationSec),
      totalMiB: Math.round(bytes / 1048576),
      wallSec: Math.round(wallSec * 10) / 10,
      deliveredXRealtime: Math.round((durationSec / wallSec) * 10) / 10,
      productionXRealtime: ps.realtime === null ? null : Math.round(ps.realtime * 10) / 10,
      produced: ps.produced,
      cacheHits: ps.cacheHits,
      prerollReads: ps.prerollReads,
      failures: ps.failures,
      encodes: encoder.calls,
      coreLoads: encoder.loads,
      requestsResent: rs.resent,
      requestErrors: rs.errors,
      linkLost,
      maxAudioChunksPerWindow: maxAudioChunks,
      windowsWithoutAudio: noAudio,
      worstAudioEdgeSec: Math.round(worstEdge * 1e6) / 1e6,
      problems: problems.length,
    };
    console.log(`[full movie] ${JSON.stringify(numbers)}`);
    if (problems.length) console.log(`[full movie] first problems:\n${problems.slice(0, 20).join('\n')}`);
    if (process.env.FULL_MOVIE_OUT) fs.writeFileSync(process.env.FULL_MOVIE_OUT, JSON.stringify({ numbers, problems }, null, 2));

    expect(problems).toEqual([]);
    expect(ps.failures).toBe(0);
    expect(rs.errors).toBe(0);
    expect(linkLost).toBe(0);
    expect(hostHash.size).toBeGreaterThanOrEqual(n);
    streamer.stop();
    remote.close();
    await wait(Promise.all([host.leave(), viewer.leave()]));
  }, 4 * 3600_000);
});
