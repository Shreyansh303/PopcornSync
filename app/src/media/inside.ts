// What else a movie file holds: its sound tracks, to choose from, and its subtitles, read out as .srt.
// Subtitles are found by the file's index where it lists them (nearly always), else by going through it.
import type { Container, TextFrame } from './container.ts';
import type { ByteSource } from './byteSource.ts';
import type { MkvTrack } from './mkv.ts';
import { isUsableAudio } from './pipeline.ts';
import { languageCode, languageName } from '../subs/files.ts';

export interface SoundTrack {
  /** The track's number in the file. */
  id: number;
  label: string;
}

export interface InsideSub {
  id: number;
  /** As a file of its own would be called: subs/files.ts reads the language from it. */
  name: string;
  label: string;
  /** "en"; null when the file doesn't say. */
  language: string | null;
  /** Only the few lines in another language, or with sounds described: not what is used unasked. */
  special: boolean;
  /** Listed in the file's index: read in a moment. */
  indexed: boolean;
}

const TEXT_RE = /^S_(?:TEXT\/(?:UTF8|ASCII|ASS|SSA|WEBVTT)|ASS|SSA)$/;
export const TX3G = 'S_TX3G';
const isText = (t: MkvTrack): boolean => t.type === 17 && (TEXT_RE.test(t.codecId) || t.codecId === TX3G) && (!t.hasContentEncoding || Boolean(t.zlib)) && !t.encrypted;

const codeOf = (t: MkvTrack): string | null => (t.language && !/^(und|mis|mul|zxx)$/i.test(t.language) ? (languageCode(t.language.toLowerCase()) ?? t.language) : null);
const plain = (s: string | undefined): string => (s ?? '').replace(/[\u0000-\u001f\u007f/\\]+/g, ' ').trim().slice(0, 40);

function channelWords(n: number): string {
  return n === 1 ? 'mono' : n === 2 ? 'stereo' : n === 6 ? '5.1' : n === 7 ? '6.1' : n === 8 ? '7.1' : `${n} channels`;
}

/** Each called by its language; where that says too little, also by its own name, then by its channels, then counted. */
function labelled(tracks: MkvTrack[], more: ((t: MkvTrack) => string)[]): string[] {
  let labels = tracks.map((t, i) => languageName(codeOf(t)) ?? (plain(t.name) || `Track ${i + 1}`));
  const twice = (l: string) => labels.indexOf(l) !== labels.lastIndexOf(l);
  for (const word of [(t: MkvTrack) => plain(t.name), ...more]) {
    labels = labels.map((l, i) => {
      const w = word(tracks[i]!);
      return !twice(l) || !w || l.toLowerCase().includes(w.toLowerCase()) ? l : w.toLowerCase().includes(l.toLowerCase()) ? w : `${l}, ${w}`;
    });
  }
  return labels.map((l, i) => (twice(l) ? `${l} ${labels.slice(0, i + 1).filter((x) => x === l).length}` : l));
}

/** The sound tracks that can be played; none when there is nothing to choose. */
export function soundsIn(tracks: readonly MkvTrack[]): SoundTrack[] {
  const usable = tracks.filter(isUsableAudio);
  if (usable.length < 2) return [];
  const labels = labelled(usable, [(t) => channelWords(t.audio?.channels ?? 2)]);
  return usable.map((t, i) => ({ id: t.number, label: labels[i]! }));
}

/** The subtitles that are text. `pictures`: there are some, but only drawn ones, which this player can't show. */
export function subsIn(file: Container): { list: InsideSub[]; pictures: boolean } {
  const all = file.tracks.filter((t) => t.type === 17);
  const texts = all.filter((t) => file.readText && isText(t));
  const special = (t: MkvTrack) => Boolean(t.forced || t.hearing || /\b(sdh|cc|forced|signs|songs|commentary)\b/i.test(t.name ?? ''));
  const labels = labelled(texts, [(t) => (t.forced ? 'forced' : t.hearing ? 'SDH' : '')]);
  return {
    pictures: !texts.length && all.length > 0,
    list: texts.map((t, i) => {
      const language = codeOf(t);
      return { id: t.number, name: `${labels[i]!.replace(/\./g, ' ')}${language ? `.${language}` : ''}.srt`, label: labels[i]!, language, special: special(t), indexed: file.textIndexed?.(t) ?? false };
    }),
  };
}

/** What is used unasked, like a file beside the movie: this person's language, then English, then the only one that doesn't say. */
export function ownSubtitle(list: readonly InsideSub[], language: string): InsideSub | null {
  const whole = list.filter((s) => !s.special && s.indexed);
  for (const wanted of [language.slice(0, 2).toLowerCase(), 'en']) {
    const hit = whole.find((s) => s.language?.slice(0, 2).toLowerCase() === wanted);
    if (hit) return hit;
  }
  return whole.length === 1 && list.length === 1 && whole[0]!.language === null ? whole[0]! : null;
}

/** One track as an .srt file. `progress`: 0 to 1. */
export async function readSubtitle(file: Container, src: ByteSource, id: number, progress: (done: number) => void, signal: AbortSignal): Promise<Uint8Array<ArrayBuffer>> {
  const track = file.tracks.find((t) => t.number === id);
  if (!track || !file.readText || !isText(track)) throw new Error('no such subtitles');
  const frames = await file.readText(src, track, progress, signal);
  const cues = await Promise.all(frames.map(async (f) => ({ start: f.time / file.ticksPerSec, end: f.end === null ? null : f.end / file.ticksPerSec, text: textOf(track.codecId, await inflated(f, track)) })));
  return toSrt(cues);
}

async function inflated(f: TextFrame, track: MkvTrack): Promise<Uint8Array> {
  if (!track.zlib) return f.data;
  const out = new Blob([f.data as Uint8Array<ArrayBuffer>]).stream().pipeThrough(new DecompressionStream('deflate'));
  return new Uint8Array(await new Response(out).arrayBuffer().catch(() => new ArrayBuffer(0)));
}

const utf8 = (b: Uint8Array): string => new TextDecoder().decode(b).replace(/\0+$/, '');

export function textOf(codecId: string, data: Uint8Array): string {
  if (codecId === TX3G) {
    const text = data.subarray(2, 2 + ((data[0]! << 8) | data[1]!));
    return (text[0] === 0xfe && text[1] === 0xff ? new TextDecoder('utf-16be').decode(text) : utf8(text));
  }
  const text = utf8(data);
  if (codecId === 'S_TEXT/WEBVTT') return text.replace(/<(?!\/?[ibu]>)[^<>]*>/g, '');
  if (codecId === 'S_TEXT/UTF8' || codecId === 'S_TEXT/ASCII') return text;
  // ASS and SSA: eight fields, then the text. Drawings (\p1) are no text.
  const said = text.split(',').slice(8).join(',');
  if (/\{[^{}]*\\p[1-9]/.test(said)) return '';
  return said
    .replace(/\\N|\\n/g, '\n')
    .replace(/\\h/g, ' ')
    .replace(/\{([^{}]*)\}/g, (_, codes: string) => [...codes.matchAll(/\\([ibu])(\d*)(?=\\|$)/g)].map((m) => (m[2] === '0' ? `</${m[1]}>` : `<${m[1]}>`)).join(''));
}

/** A line without an end stays until the next, at most this long. */
const LONGEST_SEC = 6;

const stamp = (sec: number): string => {
  const ms = Math.max(0, Math.round(sec * 1000));
  const two = (n: number, w = 2) => String(Math.floor(n)).padStart(w, '0');
  return `${two(ms / 3_600_000)}:${two((ms / 60_000) % 60)}:${two((ms / 1000) % 60)},${two(ms % 1000, 3)}`;
};

export function toSrt(cues: { start: number; end: number | null; text: string }[]): Uint8Array<ArrayBuffer> {
  const sorted = [...cues].sort((a, b) => a.start - b.start);
  const seen = new Set<string>();
  let out = '';
  let n = 0;
  sorted.forEach((c, i) => {
    // The parser takes an empty line, or an arrow, for the next one's beginning.
    const text = c.text.replace(/\r/g, '').replace(/-->/g, '→').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');
    const end = c.end ?? Math.min(c.start + LONGEST_SEC, sorted.slice(i + 1).find((x) => x.start > c.start)?.start ?? Infinity);
    if (!text || end <= c.start) return;
    const cue = `${stamp(c.start)} --> ${stamp(end)}\n${text}\n\n`;
    // Styled files draw the same words several times over each other.
    if (seen.has(cue)) return;
    seen.add(cue);
    out += `${++n}\n${cue}`;
  });
  return new TextEncoder().encode(out);
}
