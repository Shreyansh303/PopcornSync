import { describe, expect, it } from 'vitest';
import { CueIndex, decodeSubtitle, MAX_CUES, MAX_SRT_BYTES, parseSrt, readSrt, styleSpans, type Cue } from './srt.ts';

const enc = (s: string) => new TextEncoder().encode(s);
const utf16 = (s: string, big: boolean) => {
  const b = new Uint8Array(2 + s.length * 2);
  const v = new DataView(b.buffer);
  v.setUint16(0, 0xfeff, !big);
  [...s].forEach((c, i) => v.setUint16(2 + i * 2, c.charCodeAt(0), !big));
  return b;
};
const flat = (cues: Cue[]) => cues.map((c) => [c.start, c.end, c.spans.map((s) => s.text).join('')]);
const block = (n: number | '', from: string, to: string, text: string) => `${n}\n${from} --> ${to}\n${text}\n`;
const PLAIN = `1\n00:00:01,000 --> 00:00:02,500\nHello\n\n2\n00:00:03,000 --> 00:00:04,000\nTwo\nlines\n`;
const PLAIN_CUES = [[1, 2.5, 'Hello'], [3, 4, 'Two\nlines']];

describe('encodings', () => {
  const text = 'Café – “déjà” €';
  it('reads UTF-8 with and without a BOM, and UTF-16 both ways', () => {
    expect(decodeSubtitle(enc(text))).toBe(text);
    expect(decodeSubtitle(enc('\ufeff' + text))).toBe(text);
    expect(decodeSubtitle(utf16(text, false))).toBe(text);
    expect(decodeSubtitle(utf16(text, true))).toBe(text);
  });
  it('reads Windows-1252 when the bytes are not UTF-8', () => {
    // C a f é(E9) space –(96) space “(93) d é j à(E0) ”(94) space €(80)
    const bytes = new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x96, 0x20, 0x93, 0x64, 0xe9, 0x6a, 0xe0, 0x94, 0x20, 0x80]);
    expect(decodeSubtitle(bytes)).toBe(text);
  });
  it('a UTF-16 file parses', () => {
    expect(flat(parseSrt(decodeSubtitle(utf16(PLAIN, false))))).toEqual(PLAIN_CUES);
  });
});

describe('parsing', () => {
  it('takes CRLF, LF and CR', () => {
    for (const nl of ['\r\n', '\n', '\r']) expect(flat(parseSrt(PLAIN.replace(/\n/g, nl)))).toEqual(PLAIN_CUES);
  });
  it('takes missing and wrong numbers', () => {
    expect(flat(parseSrt(PLAIN.replace(/^\d\n/gm, '')))).toEqual(PLAIN_CUES);
    expect(flat(parseSrt(PLAIN.replace(/^\d\n/gm, '77\n')))).toEqual(PLAIN_CUES);
  });
  it('takes missing and extra blank lines', () => {
    expect(flat(parseSrt(PLAIN.replace(/\n\n/g, '\n')))).toEqual(PLAIN_CUES);
    expect(flat(parseSrt(PLAIN.replace(/\n/g, '\n\n\n')))).toEqual(PLAIN_CUES);
  });
  it('keeps a line that is only a number', () => {
    const a = '00:00:01,000 --> 00:00:02,000\n1984\n\n00:00:03,000 --> 00:00:04,000\n42\n';
    expect(flat(parseSrt(a))).toEqual([[1, 2, '1984'], [3, 4, '42']]);
    const b = block(1, '00:00:01,000', '00:00:02,000', '1984') + '\n' + block(2, '00:00:03,000', '00:00:04,000', 'x');
    expect(flat(parseSrt(b))).toEqual([[1, 2, '1984'], [3, 4, 'x']]);
  });
  it('takes a dot before milliseconds, long hours and position hints', () => {
    const s = '100:00:01.5 --> 100:00:02.25 X1:10 X2:20\nlate\n';
    expect(flat(parseSrt(s))).toEqual([[360001.5, 360002.25, 'late']]);
  });
  it('sorts cues and keeps overlaps', () => {
    const s = block(1, '00:00:05,000', '00:00:09,000', 'b') + '\n' + block(2, '00:00:01,000', '00:00:07,000', 'a');
    expect(flat(parseSrt(s))).toEqual([[1, 7, 'a'], [5, 9, 'b']]);
  });
  it('an arrow in the text is text', () => {
    const cues = parseSrt('1\n00:00:01,000 --> 00:00:02,000\nA --> B\nsecond &amp; last\n');
    expect(cues.map((c) => c.spans.map((s) => s.text).join(''))).toEqual(['A --> B\nsecond & last']);
  });
  it('skips bad and empty cues and keeps the rest', () => {
    const s = [
      block(1, '00:00:01,000', '00:00:02,000', 'good'),
      block(2, '00:00:xx,000', '00:00:04,000', 'broken time'),
      block(3, '00:00:05,000', '00:00:05,000', 'no length'),
      block(4, '00:00:09,000', '00:00:08,000', 'backwards'),
      block(5, '00:99:00,000', '00:99:01,000', 'no such minute'),
      block(6, '00:00:10,000', '00:00:11,000', ''),
      block(7, '00:00:12,000', '00:00:13,000', '<i></i>{\\an8}'),
      block(8, '00:00:14,000', '00:00:15,000', 'also good'),
    ].join('\n');
    expect(flat(parseSrt(s))).toEqual([[1, 2, 'good'], [14, 15, 'also good']]);
  });
  it('keeps i, b and u, drops other tags and codes, and leaves the rest as text', () => {
    expect(styleSpans('{\\an8}<font color="red"><i>one</i></font> <B>two <u>three</u></B>')).toEqual([
      { text: 'one', i: true },
      { text: ' ' },
      { text: 'two ', b: true },
      { text: 'three', b: true, u: true },
    ]);
    expect(styleSpans('I <3 you > <script>alert(1)</script>').map((s) => s.text).join('')).toBe('I <3 you > alert(1)');
  });
});

describe('limits', () => {
  it('refuses a file over 5 MB, too many cues, and nothing readable', () => {
    expect(readSrt(new Uint8Array(MAX_SRT_BYTES + 1))).toEqual({ ok: false, problem: 'too-big' });
    const many = (n: number) => enc('00:00:01,000 --> 00:00:02,000\nx\n\n'.repeat(n));
    expect(readSrt(many(MAX_CUES + 1))).toEqual({ ok: false, problem: 'too-many' });
    expect(readSrt(many(MAX_CUES)).ok).toBe(true);
    for (const junk of ['', 'hello', '1\n00:00:01 --> nonsense\nx']) expect(readSrt(enc(junk))).toEqual({ ok: false, problem: 'unreadable' });
  });
});

describe('CueIndex', () => {
  const cue = (start: number, end: number): Cue => ({ start, end, spans: [{ text: `${start}` }] });
  it('matches a plain search over thousands of overlapping cues', () => {
    let seed = 7;
    const r = () => (seed = (seed * 48271) % 2147483647) / 2147483647;
    const cues = Array.from({ length: 5000 }, () => {
      const start = Math.floor(r() * 9000);
      return cue(start, start + 1 + Math.floor(r() * (r() < 0.01 ? 3000 : 5)));
    }).sort((a, b) => a.start - b.start);
    const index = new CueIndex(cues);
    for (let i = 0; i < 500; i++) {
      const t = i % 2 ? Math.floor(r() * 9100) : r() * 9100;
      expect(index.at(t)).toEqual(cues.filter((c) => c.start <= t && t < c.end));
    }
  });
  it('shows from start up to, not including, end', () => {
    const index = new CueIndex([cue(1, 2)]);
    expect([0.999, 1, 1.999, 2].map((t) => index.at(t).length)).toEqual([0, 1, 1, 0]);
    expect(new CueIndex([]).at(0)).toEqual([]);
  });
});

describe('a file made to be slow', () => {
  it('unclosed codes do not take forever', () => {
    const t = performance.now();
    expect(readSrt(new TextEncoder().encode(`1\n00:00:01,000 --> 00:00:02,000\n${'{\\'.repeat(200_000)}x\n`)).ok).toBe(true);
    expect(performance.now() - t).toBeLessThan(2000);
  });
});
