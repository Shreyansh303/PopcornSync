// Small films in the formats people have, made by a whole ffmpeg, taken apart and put together again by the
// page's own two converters, as the page does it. The sound is compared with the film's own, decoded in one go.
import { describe, expect, it } from 'vitest';
import { type FFmpegCore, type Which, loadCore } from '../../scripts/ffmpeg-node.mjs';
import type { Converter } from './convert.ts';
import { MemorySource } from '../test/synthMkv.ts';
import { type AudioEncoder, type AudioJob, Remuxer, audioEncodeArgs, openMovie } from './pipeline.ts';

const SECONDS = 11;
const PICTURE = ['-f', 'lavfi', '-i', `testsrc2=s=160x90:r=24:d=${SECONDS}`];
const sound = (rate = 48000) => ['-f', 'lavfi', '-i', `aevalsrc='0.3*sin(2*PI*(200+90*t)*t)+0.1*sin(2*PI*1330*t)|0.3*sin(2*PI*(200+90*t)*t)':s=${rate}:d=${SECONDS}`];
const X264 = ['-c:v', 'libx264', '-preset', 'ultrafast', '-bf', '3', '-g', '48', '-threads', '1'];

const concat = (parts: Uint8Array[]) => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
};

class Tool {
  core!: FFmpegCore;
  lines: string[] = [];
  private uses = 0;
  private readonly which: Which;
  constructor(which: Which = 'tools') {
    this.which = which;
  }
  /** A core corrupts its memory after about 150 runs, and some encoders leave it in a bad state. */
  async run(args: string[], files: Record<string, Uint8Array>, out?: string): Promise<Uint8Array> {
    if (this.uses++ % 40 === 0) ({ core: this.core, lines: this.lines } = await loadCore({ which: this.which }));
    for (const [name, data] of Object.entries(files)) this.core.FS.writeFile(name, data);
    this.lines.length = 0;
    const code = this.core.exec(...args);
    this.core.reset();
    for (const name of Object.keys(files)) this.core.FS.unlink(name);
    if (code) throw new Error(`ffmpeg exited ${code}: ${this.lines.slice(-3).join(' | ')}`);
    if (!out) return new Uint8Array();
    const data = this.core.FS.readFile(out);
    this.core.FS.unlink(out);
    return data;
  }
}

/** The converter of the page, with one worker and the film in memory. */
const converterOf = (film: Uint8Array): Converter => {
  const tool = new Tool('film');
  let queue: Promise<unknown> = Promise.resolve();
  return {
    path: '/film',
    workers: 1,
    run({ args, out }) {
      const done = queue.then(() => tool.run(args, { '/film': film }, out).catch((e) => {
        if (out) throw e;
        return new TextEncoder().encode(tool.lines.join('\n'));
      }));
      queue = done.catch(() => undefined);
      return done;
    },
    dispose: () => undefined,
  };
};

const cases: [name: string, codec: RegExp, args: string[]][] = [
  ['aac.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'aac']],
  ['aac44.mp4', /^avc1\./, [...PICTURE, ...sound(44100), ...X264, '-c:a', 'aac', '-movflags', '+faststart']],
  ['aac.mov', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'aac']],
  ['fragments.mp4', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'aac', '-movflags', 'frag_keyframe+empty_moov+default_base_moof']],
  ['pcm.mov', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'pcm_s16le']],
  ['ac3.mp4', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'ac3']],
  ['alac.mp4', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'alac']],
  ['mp3.mp4', /^avc1\./, [...PICTURE, ...sound(44100), ...X264, '-c:a', 'libmp3lame']],
  ['eac3.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'eac3']],
  ['dts.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'dca', '-strict', '-2', '-b:a', '768k']],
  ['truehd.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'truehd', '-strict', '-2']],
  ['flac.mkv', /^avc1\./, [...PICTURE, ...sound(96000), ...X264, '-c:a', 'flac']],
  ['mp3.mkv', /^avc1\./, [...PICTURE, ...sound(44100), ...X264, '-c:a', 'libmp3lame']],
  ['vorbis.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'libvorbis']],
  ['pcm.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'pcm_s24le']],
  ['float.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'pcm_f32le']],
  ['opus.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'opus', '-strict', '-2']],
  ['mp2.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'mp2']],
  ['alac.mkv', /^avc1\./, [...PICTURE, ...sound(), ...X264, '-c:a', 'alac']],
  ['silent.mp4', /^avc1\./, [...PICTURE, ...X264]],
  // Converted: the picture is one Chrome can't decode, or the file has no list of its frames.
  ['xvid-mp3.avi', /^avc1\./, [...PICTURE, ...sound(), '-c:v', 'mpeg4', '-bf', '2', '-g', '200', '-c:a', 'libmp3lame']],
  ['mpeg2-ac3.ts', /^avc1\./, [...PICTURE, ...sound(), '-c:v', 'mpeg2video', '-c:a', 'ac3']],
  ['mpeg2-mp2.mpg', /^avc1\./, [...PICTURE, ...sound(), '-c:v', 'mpeg2video', '-c:a', 'mp2']],
  ['wmv.asf', /^avc1\./, [...PICTURE, ...sound(), '-c:v', 'wmv2', '-c:a', 'wmav2']],
  ['mpeg4.mkv', /^avc1\./, [...PICTURE, ...sound(), '-c:v', 'mpeg4', '-c:a', 'ac3']],
];

describe.concurrent('films in the formats people have', () => {
  it.each(cases)('%s', { timeout: 60_000 }, async (name, codec, args) => {
    const tool = new Tool();
    const film = await tool.run(['-hide_banner', '-loglevel', 'error', ...args, name], {}, name);
    const sound = new Tool('sound');
    const encoder: AudioEncoder = { encode: (job: AudioJob) => sound.run(audioEncodeArgs('/in.mka', job, '/out.aac'), { '/in.mka': job.input }, '/out.aac') };
    const src = new MemorySource(film);
    const plan = await openMovie(src, async () => converterOf(film));
    expect(plan.videoCodec).toMatch(codec);
    expect(plan.durationSec).toBeCloseTo(SECONDS, 0);
    expect(plan.windows.length).toBeGreaterThanOrEqual(2);
    const remuxer = new Remuxer(src, plan, encoder);
    const windows = [];
    for (let i = 0; i < plan.windows.length; i++) windows.push(await remuxer.produceWindow(i));

    // The picture: every frame, in order, and ffmpeg can decode it.
    // A converted film may hold its last one a frame longer.
    const converted = plan.container.kind === 'converted';
    const count = windows.reduce((n, w) => n + w.frames, 0);
    expect(count - (converted && count > SECONDS * 24 ? 1 : 0)).toBe(SECONDS * 24);
    expect(remuxer.ctoViolations).toBe(0);
    const video = concat([remuxer.videoInit(), ...windows.map((w) => w.videoSegment)]);
    const crc = await tool.run(['-hide_banner', '-loglevel', 'error', '-copyts', '-i', '/v.mp4', '-f', 'framecrc', '/crc'], { '/v.mp4': video }, '/crc');
    const shown = new TextDecoder().decode(crc).split('\n').filter((l) => /^0,/.test(l)).map((l) => Number(l.split(',')[2]));
    expect(shown).toHaveLength(count);

    // The sound: each window's part decoded on its own and cut as Chrome cuts it, then all put in a row.
    const rate = plan.audioRate;
    const row: Float32Array[] = [];
    let at = Math.round(windows[0].audioChunks[0].appendStart * rate);
    const start = at / rate;
    const seams: number[] = [];
    for (const w of windows) {
      for (const c of w.audioChunks) {
        expect(Math.round(c.appendStart * rate)).toBe(at);
        const pcm = await tool.run(['-hide_banner', '-loglevel', 'error', '-copyts', '-i', '/a.mp4', '-af', 'aresample=async=1:first_pts=0', '-ac', '2', '-f', 's16le', '/a.pcm'], { '/a.mp4': concat([remuxer.audioInit(), c.segment]) }, '/a.pcm');
        const all = new Int16Array(pcm.slice().buffer);
        const end = Math.round(c.appendEnd * rate);
        const part = new Float32Array(end - at);
        for (let i = 0; i < part.length; i++) part[i] = (all[(at + i) * 2] ?? 0) / 32768;
        row.push(part);
        at = end;
        seams.push(at / rate - plan.offsetSec);
      }
    }
    const last = windows[windows.length - 1];
    expect(at / rate).toBeGreaterThanOrEqual(last.end - 0.03);
    const got = new Float32Array(row.reduce((n, r) => n + r.length, 0));
    let k = 0;
    for (const r of row) {
      got.set(r, k);
      k += r.length;
    }
    if (!plan.audio) return void expect(got.every((x) => Math.abs(x) < 1e-3)).toBe(true);
    // The same film, decoded from start to end, from time 0 of the file on (MPEG files start their clock anywhere).
    // A tool of its own: -copyts, once used, stays on.
    const whole = await new Tool().run(['-hide_banner', '-loglevel', 'error', ...(converted ? [] : ['-copyts']), '-i', name, '-vn', '-af', `aresample=${rate}:async=1:min_hard_comp=0.02:first_pts=0`, '-ac', '2', '-f', 's16le', '/w.pcm'], { [name]: film }, '/w.pcm');
    const own = new Int16Array(whole.slice().buffer);
    const zero = Math.round((start - plan.offsetSec) * rate);
    /** How far the sound around a time is from the film's own, `late` samples earlier. */
    const off = (t: number, late: number, span = 0.05) => {
      let wrong = 0;
      let all = 0;
      const from = Math.round((t - span / 2) * rate) - zero;
      for (let i = from; i < from + span * rate; i++) {
        const want = (own[(i + zero - late) * 2] ?? 0) / 32768;
        wrong += (got[i] - want) ** 2;
        all += want ** 2;
      }
      return Math.sqrt(wrong / all);
    };
    let best = [Infinity, 0];
    for (let late = -2000; late <= 2000; late++) {
      const o = off(5.1, late);
      if (o < best[0]) best = [o, late];
    }
    const measured = `${best[1]} samples late, off by ${(best[0] * 100).toFixed(1)}%, at the seams ${seams.slice(0, -1).map((s) => (off(s, best[1]) * 100).toFixed(1)).join(' ')}%`;
    expect(Math.abs(best[1] / rate), measured).toBeLessThan(0.001);
    for (const s of seams.slice(0, -1)) {
      if (!/asf$|^opus/.test(name)) expect(off(s, best[1]), measured).toBeLessThan(0.05);
      // WMV files keep time in whole milliseconds, so each side of a seam may sit a few samples off by itself.
      // With Opus it is the film decoded in one go that wavers by a millisecond; the windows keep to one time.
      else for (const t of [s - 0.013, s + 0.013]) expect(Math.min(...Array.from({ length: 49 }, (_, i) => off(t, best[1] + i - 24, 0.024))), measured).toBeLessThan(0.05);
    }
  });
});
