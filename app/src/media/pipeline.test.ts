// End-to-end check of the pipeline on a real movie (MOVIE_PATH), in Node: our fMP4 output is read
// back and decoded by the same single-thread ffmpeg.wasm core the page uses. Assertions are
// invariants of the pipeline, not numbers of one file. Skipped when MOVIE_PATH is unset.
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type FFmpegCore, loadCore } from '../../scripts/ffmpeg-node.mjs';
import { hevcCodecString } from './hevc.ts';
import { listBoxes } from './mp4.ts';
import { MOVIE_PATH, NodeByteSource, movieAvailable } from '../test/movie.ts';
import { firstDifference } from '../test/bytes.ts';
import { type AudioEncoder, type AudioJob, type MoviePlan, Remuxer, type WindowResult, audioEncodeArgs, openMovie } from './pipeline.ts';

class NodeCoreEncoder implements AudioEncoder {
  calls = 0;
  private readonly core: FFmpegCore;
  private readonly lines: string[];
  constructor(core: FFmpegCore, lines: string[]) {
    this.core = core;
    this.lines = lines;
  }
  async encode(job: AudioJob): Promise<Uint8Array> {
    this.calls++;
    this.core.FS.writeFile('/in.mka', job.input);
    this.lines.length = 0;
    const ret = this.core.exec(...audioEncodeArgs('/in.mka', job, '/out.aac'));
    this.core.reset();
    this.core.FS.unlink('/in.mka');
    if (ret !== 0) throw new Error(`ffmpeg exited ${ret}: ${this.lines.join(' | ')}`);
    const out = this.core.FS.readFile('/out.aac');
    this.core.FS.unlink('/out.aac');
    return out;
  }
}

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
  let o = 0;
  for (const p of parts) {
    out.set(p, o);
    o += p.length;
  }
  return out;
}

/** Packets from ffmpeg's framecrc output: [stream, dts, pts, duration, size]. */
function framecrc(lines: string[]): number[][] {
  return lines
    .filter((l) => /^\d+,\s+-?\d+,/.test(l))
    .map((l) => l.split(',').slice(0, 5).map((x) => Number(x.trim())));
}

describe.skipIf(!movieAvailable)('pipeline on the real movie from MOVIE_PATH', () => {
  let src: NodeByteSource;
  let core: FFmpegCore;
  let lines: string[];
  let sound: NodeCoreEncoder;
  let plan: MoviePlan;
  let remuxer: Remuxer;
  let first: number;
  let late: number;
  const results: WindowResult[] = [];

  beforeAll(async () => {
    src = new NodeByteSource(MOVIE_PATH);
    ({ core, lines } = await loadCore());
    const own = await loadCore({ which: 'sound' });
    sound = new NodeCoreEncoder(own.core, own.lines);
    plan = await openMovie(src);
    remuxer = new Remuxer(src, plan, sound);
    const n = plan.windows.length;
    // three consecutive windows about a fifth in, then a late one that is not the final flush
    // (the first past 4 GiB if that comes later, else the second to last)
    first = Math.max(0, Math.min(Math.floor(n / 5), n - 3));
    const past4G = plan.windows.findIndex((w) => w.byteStart > 2 ** 32);
    late = past4G > first + 2 && past4G < n - 1 ? past4G : Math.max(0, n - 2);
    for (let i = first; i < Math.min(first + 3, n); i++) results.push(await remuxer.produceWindow(i, i !== first));
  });
  afterAll(() => src?.close());

  const run = (...args: string[]) => {
    lines.length = 0;
    const ret = core.exec('-hide_banner', ...args);
    core.reset();
    return { ret, lines: [...lines] };
  };

  it('plans codec strings from the hvcC and a small positive timeline offset', () => {
    expect(plan.videoCodec).toBe(hevcCodecString(plan.hvcC!, 'hvc1'));
    expect(plan.videoCodec).toMatch(/^hvc1\.[A-C]?\d+\.[0-9A-F]{1,8}\.[LH]\d+(\.[0-9A-F]{1,2}){0,6}$/);
    expect(plan.audioCodec).toBe('mp4a.40.2');
    expect(plan.offsetSec).toBeGreaterThan(0);
    expect(plan.offsetSec).toBeLessThanOrEqual(0.5);
    expect(plan.windows.length).toBeGreaterThan(0);
    // HDR10 in the bitstream must reach the colr box as BT.2020 + PQ
    if (plan.sps!.transferCharacteristics === 16 && !plan.video.video?.colour?.transferCharacteristics) expect(plan.colour?.transfer).toBe(16);
  });

  it('writes hvcC, plus colr / mdcv / clli whenever the stream describes them, into the video init segment', () => {
    const types = listBoxes(remuxer.videoInit()).map((b) => b.type);
    expect(types).toEqual(expect.arrayContaining(['hvc1', 'hvcC']));
    expect(types.includes('colr')).toBe(!!plan.colour);
    expect(types.includes('mdcv')).toBe(!!remuxer.hdrSei.masteringDisplay);
    expect(types.includes('clli')).toBe(!!remuxer.hdrSei.contentLightLevel);
    console.log(`[pipeline test] ${plan.videoCodec}; init boxes: ${types.filter((t) => ['colr', 'mdcv', 'clli'].includes(t)).join(', ') || 'no colour boxes'}`);
  });

  it('produces video segments ffmpeg reads with increasing DTS and PTS >= DTS', () => {
    core.FS.writeFile('/v.mp4', concat([remuxer.videoInit(), ...results.map((r) => r.videoSegment)]));
    const { ret, lines: out } = run('-copyts', '-i', '/v.mp4', '-map', '0:v', '-c', 'copy', '-f', 'framecrc', '-');
    expect(ret).toBe(0);
    const pk = framecrc(out);
    expect(pk).toHaveLength(results.reduce((s, r) => s + r.frames, 0));
    for (let i = 1; i < pk.length; i++) expect(pk[i][1]).toBeGreaterThan(pk[i - 1][1]);
    expect(pk.every((p) => p[2] >= p[1])).toBe(true);
    expect(remuxer.ctoViolations).toBe(0);
    // first presented frame is the window keyframe on the MSE timeline (movie time + offset)
    const minPts = Math.min(...pk.map((p) => p[2]));
    expect(minPts / 1000).toBeCloseTo(results[0].start, 2);
  });

  it('produces video that the HEVC decoder accepts', () => {
    const { ret, lines: out } = run('-loglevel', 'error', '-i', '/v.mp4', '-frames:v', '3', '-f', 'null', '-');
    expect(out.filter((l) => !/^Aborted/.test(l))).toEqual([]);
    expect(ret).toBe(0);
  });

  it('produces contiguous audio chunks with append windows that join exactly', () => {
    const chunks = results.flatMap((r) => r.audioChunks);
    expect(chunks.length).toBeGreaterThanOrEqual(2);
    for (let i = 1; i < chunks.length; i++) expect(chunks[i].appendStart).toBeCloseTo(chunks[i - 1].appendEnd, 9);
    // first chunk starts at the first audio block of the window, close to the keyframe
    expect(Math.abs(chunks[0].appendStart - results[0].start)).toBeLessThan(1);
    core.FS.writeFile('/a.mp4', concat([remuxer.audioInit(), ...chunks.map((c) => c.segment)]));
    const dec = run('-loglevel', 'error', '-i', '/a.mp4', '-f', 'null', '-');
    expect(dec.ret).toBe(0);
    // the log level is global inside the wasm instance, so set it back explicitly
    const probe = run('-loglevel', 'info', '-copyts', '-i', '/a.mp4', '-c', 'copy', '-f', 'framecrc', '-');
    const rate = plan.audioRate;
    expect(probe.lines.join('\n')).toMatch(new RegExp(`Audio: aac \\(LC\\).*${rate} Hz, stereo`));
    const pk = framecrc(probe.lines);
    const total = chunks.reduce((s, c) => s + c.mediaSec, 0);
    // packets cover the chunks plus per-chunk priming/pre-roll/flush frames that the append window trims
    expect((pk.length * 1024) / rate).toBeGreaterThan(total);
    expect((pk.length * 1024) / rate).toBeLessThan(total + chunks.length * 0.6);
  });

  it('restarts cleanly after a seek to a late window (past 4 GiB when the file is that big)', async () => {
    const r = await remuxer.produceWindow(late, false);
    expect(r.start).toBeCloseTo(plan.windows[late].start / plan.ticksPerSec + plan.offsetSec, 6);
    expect(r.frames).toBeGreaterThan(0);
    // a window carries its own audio, about its own length, whatever was produced before
    expect(r.audioChunks.length).toBeGreaterThanOrEqual(1);
    expect(r.audioChunks.reduce((sum, c) => sum + c.mediaSec, 0)).toBeGreaterThan(r.end - r.start - 0.5);
    expect(r.audioChunks.reduce((sum, c) => sum + c.mediaSec, 0)).toBeLessThanOrEqual(r.end - r.start + 1);
    expect(r.audioChunks[0].appendStart).toBeGreaterThanOrEqual(r.start - 1);
    // in flight: the read buffer, its video segment and its audio, nothing carried over
    expect(r.inFlightBytes).toBeLessThan(2 * r.bytesRead + 1e6);
  });

  it('gives a window the same bytes with the real encoder whether produced in sequence or alone after a jump', async () => {
    const fresh = new Remuxer(src, plan, sound);
    const alone = await fresh.produceWindow(first + 1);
    expect(fresh.prerollReads).toBe(1);
    const seq = results[1];
    expect(firstDifference(alone.videoSegment, seq.videoSegment)).toBe(-1);
    expect(alone.audioChunks.map((c) => [c.appendStart, c.appendEnd])).toEqual(seq.audioChunks.map((c) => [c.appendStart, c.appendEnd]));
    alone.audioChunks.forEach((c, i) => expect(firstDifference(c.segment, seq.audioChunks[i].segment)).toBe(-1));
  });
});
