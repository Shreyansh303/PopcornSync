// Several sound tracks and subtitles inside a file: small films made by the app's own ffmpeg core.
import { beforeAll, describe, expect, it } from 'vitest';
import { loadCore } from '../../scripts/ffmpeg-node.mjs';
import { MemorySource } from '../test/synthMkv.ts';
import { parseSrt } from '../subs/srt.ts';
import { openContainer } from './container.ts';
import { ownSubtitle, readSubtitle, soundsIn, subsIn, textOf, toSrt, TX3G } from './inside.ts';
import { chooseTracks, openMovie } from './pipeline.ts';

const enc = new TextEncoder();
const lines = (word: string) => Array.from({ length: 6 }, (_, i) => `${i + 1}\n00:00:0${i},250 --> 00:00:0${i},900\n<i>${word}</i> ${i}\nsecond, line\n`).join('\n');
const ASS = `[Script Info]\nScriptType: v4.00+\n\n[V4+ Styles]\nFormat: Name, Fontname, Fontsize\nStyle: Default,Arial,20\n\n[Events]\nFormat: Layer, Start, End, Style, Name, MarginL, MarginR, MarginV, Effect, Text\n` +
  'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,{\\an8\\i1}Up there{\\i0}, look\\Nhere\n' +
  'Dialogue: 0,0:00:01.00,0:00:02.00,Default,,0,0,0,,At the same time\n' +
  'Dialogue: 0,0:00:03.00,0:00:04.00,Default,,0,0,0,,{\\p1}m 0 0 l 100 0{\\p0}\n';
const INPUTS = ['-f', 'lavfi', '-i', 'testsrc2=s=160x90:r=24:d=8', '-f', 'lavfi', '-i', 'sine=f=300:d=8', '-f', 'lavfi', '-i', 'sine=f=600:d=8', '-i', 'en.srt', '-i', 'hi.srt', '-i', 'x.ass'];
const MADE = ['-map', '0', '-map', '1', '-map', '2', '-map', '3', '-map', '4', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-threads', '1', '-c:a', 'aac'];
const NAMED = ['-metadata:s:a:0', 'language=hin', '-metadata:s:a:1', 'language=eng', '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=hin'];

const films: Record<string, Uint8Array> = {};
beforeAll(async () => {
  const { core, lines: said } = await loadCore();
  core.FS.writeFile('en.srt', enc.encode(lines('hello')));
  core.FS.writeFile('hi.srt', enc.encode(lines('नमस्ते')));
  core.FS.writeFile('x.ass', enc.encode(ASS));
  core.FS.writeFile('few.srt', enc.encode('1\n00:00:06,500 --> 00:00:07,500\nWho is that?\n'));
  const make = (name: string, args: string[]) => {
    if (core.exec('-hide_banner', '-loglevel', 'error', ...INPUTS, ...args, name)) throw new Error(said.slice(-3).join(' | '));
    core.reset();
    films[name] = core.FS.readFile(name);
  };
  make('two.mkv', [...MADE, '-map', '5', ...NAMED, '-c:s', 'copy', '-metadata:s:s:2', 'language=eng', '-metadata:s:s:2', 'title=Signs']);
  const few = ['-i', 'few.srt', '-map', '0', '-map', '1', '-map', '3', '-map', '4', '-map', '6', '-c:v', 'libx264', '-preset', 'ultrafast', '-g', '48', '-threads', '1', '-c:a', 'aac', '-c:s', 'copy'];
  make('forced.mkv', [...few, '-metadata:s:s:0', 'language=eng', '-metadata:s:s:1', 'language=hin', '-metadata:s:s:2', 'language=eng', '-disposition:s:2', 'forced']);
  make('two.mp4', [...MADE, ...NAMED, '-c:s', 'mov_text']);
}, 60_000);

const read = async (film: string | Uint8Array, id: number) => {
  const src = new MemorySource(typeof film === 'string' ? films[film]! : film);
  const seen: number[] = [];
  const srt = await readSubtitle(await openContainer(src), src, id, (p) => seen.push(p), new AbortController().signal);
  expect(Math.max(...seen)).toBeLessThanOrEqual(1);
  return parseSrt(new TextDecoder().decode(srt)).map((c) => [c.start, c.end, c.spans.map((s) => (s.i ? `<${s.text}>` : s.text)).join('')]);
};
/** `late`: ffmpeg moves everything in an MKV, the picture too, by the 23 ms its AAC starts early. */
const expected = (word: string, late = 0) => Array.from({ length: 6 }, (_, i) => [expect.closeTo(i + 0.25 + late, 5), expect.closeTo(i + 0.9 + late, 5), `<${word}> ${i}\nsecond, line`]);
const LATE = 0.023;

describe('what else a film holds', () => {
  it.each(['two.mkv', 'two.mp4'])('%s: both sounds by their language, and either can be played', async (film) => {
    const src = new MemorySource(films[film]!);
    const file = await openContainer(src);
    const sounds = soundsIn(file.tracks);
    expect(sounds.map((s) => s.label)).toEqual(['Hindi', 'English']);
    expect((await openMovie(src)).audio!.number).toBe(sounds[0]!.id);
    expect((await openMovie(src, undefined, sounds[1]!.id)).audio!.number).toBe(sounds[1]!.id);
    expect(chooseTracks(file.tracks, 99).audio!.number).toBe(sounds[0]!.id); // not in this file
  });

  it('two.mkv: subtitles by the index', async () => {
    const { list, pictures } = subsIn(await openContainer(new MemorySource(films['two.mkv']!)));
    expect(pictures).toBe(false);
    expect(list.map((s) => [s.label, s.name, s.language, s.special, s.indexed])).toEqual([
      ['English', 'English.en.srt', 'en', false, true], ['Hindi', 'Hindi.hi.srt', 'hi', false, true], ['English, Signs', 'English, Signs.en.srt', 'en', true, true],
    ]);
    expect(await read('two.mkv', list[0]!.id)).toEqual(expected('hello', LATE));
    expect(await read('two.mkv', list[1]!.id)).toEqual(expected('नमस्ते', LATE));
    expect(await read('two.mkv', list[2]!.id)).toEqual([[1 + LATE, 2 + LATE, '<Up there>, look\nhere'], [1 + LATE, 2 + LATE, 'At the same time']]);
  });

  it('without an index: the same, by going through the file', async () => {
    const film = films['two.mkv']!.slice();
    const at = film.findLastIndex((b, i) => b === 0x1c && film[i + 1] === 0x53 && film[i + 2] === 0xbb && film[i + 3] === 0x6b);
    expect(at).toBeGreaterThan(0);
    film.set([0xec, 0x20, 0x00, 0x00], at); // the index becomes empty room: the pictures are then found by walking, too
    const cut = film.slice(0, at);
    const { list } = subsIn(await openContainer(new MemorySource(cut)));
    expect(list.map((s) => s.indexed)).toEqual([false, false, false]);
    expect(ownSubtitle(list, 'en')).toBeNull(); // not unasked: it can take minutes
    expect(await read(cut, list[1]!.id)).toEqual(expected('नमस्ते', LATE));
  });

  it('two.mp4: gaps between the lines stay gaps', async () => {
    const { list } = subsIn(await openContainer(new MemorySource(films['two.mp4']!)));
    expect(list.map((s) => s.label)).toEqual(['English', 'Hindi']);
    expect((await read('two.mp4', list[1]!.id)).map((c) => c.slice(0, 2))).toEqual(expected('').map((c) => c.slice(0, 2)));
    expect((await read('two.mp4', list[1]!.id))[2]![2]).toBe('नमस्ते 2\nsecond, line');
  });

  it('uses the person’s language, then English, and never the ones for signs', async () => {
    const { list } = subsIn(await openContainer(new MemorySource(films['two.mkv']!)));
    expect(ownSubtitle(list, 'hi-IN')!.label).toBe('Hindi');
    expect(ownSubtitle(list, 'fr')!.language).toBe('en');
    expect(ownSubtitle(list.slice(1), 'fr')).toBeNull();
  });

  it('a track without the forced lines of its language gets them, others do not', async () => {
    const { list } = subsIn(await openContainer(new MemorySource(films['forced.mkv']!)));
    expect(list.map((s) => [s.label, s.special])).toEqual([['English', false], ['Hindi', false], ['English, forced', true]]);
    const who = [6.5 + LATE, 7.5 + LATE, 'Who is that?'];
    expect(await read('forced.mkv', list[0]!.id)).toEqual([...expected('hello', LATE), who]);
    expect(await read('forced.mkv', list[1]!.id)).toEqual(expected('नमस्ते', LATE));
    expect(await read('forced.mkv', list[2]!.id)).toEqual([who]);
  });

  it('stops when told to', async () => {
    const src = new MemorySource(films['two.mkv']!);
    const file = await openContainer(src);
    const stop = new AbortController();
    stop.abort();
    await expect(readSubtitle(file, src, subsIn(file).list[0]!.id, () => {}, stop.signal)).rejects.toThrow();
  });

  it('text of each kind', () => {
    expect(textOf(TX3G, Uint8Array.of(0, 2, 0x68, 0x69, 0, 0, 0, 12))).toBe('hi');
    expect(textOf('S_TEXT/WEBVTT', enc.encode('<c.yellow>Hi</c> <i>you</i>'))).toBe('Hi <i>you</i>');
    expect(textOf('S_TEXT/ASS', enc.encode('1,0,Default,,0,0,0,,{\\be1\\i1}a{\\i0}, {\\pos(1,2)}b'))).toBe('<i>a</i>, b');
    const srt = new TextDecoder().decode(toSrt([{ start: 5, end: null, text: 'b' }, { start: 1, end: null, text: 'a --> x\n\n2' }, { start: 1, end: null, text: 'a --> x\n\n2' }, { start: 7, end: 7, text: 'c' }]));
    expect(srt).toBe('1\n00:00:01,000 --> 00:00:05,000\na → x\n2\n\n2\n00:00:05,000 --> 00:00:07,000\nb\n\n');
  });
});
