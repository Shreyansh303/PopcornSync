// Reading .srt files: the text encodings in the wild, a forgiving parser, and a fast lookup of the
// cues to show at a given time. Pure logic, no DOM. A bad cue is skipped; the rest are kept.

export const MAX_SRT_BYTES = 5 * 1024 * 1024;
export const MAX_CUES = 20_000;

export interface Span {
  text: string;
  i?: true;
  b?: true;
  u?: true;
}

export interface Cue {
  /** Seconds. */
  start: number;
  end: number;
  /** Styled runs of text; line breaks are "\n" inside them. Text only, never markup. */
  spans: Span[];
}

export type SrtProblem = 'too-big' | 'too-many' | 'unreadable';

export const SRT_PROBLEMS: Record<SrtProblem, string> = {
  'too-big': 'That subtitle file is over 5 MB. Choose a smaller one.',
  'too-many': 'That subtitle file has more than 20,000 subtitles. Choose another one.',
  unreadable: 'No subtitles could be read from that file. Choose an .srt file.',
};

// Windows-1252 differs from Latin-1 only in 0x80-0x9F (done here: not every runtime's decoder does it).
const CP1252 = '€\u0081‚ƒ„…†‡ˆ‰Š‹Œ\u008dŽ\u008f\u0090‘’“”•–—˜™š›œ\u009džŸ';

/** UTF-8 with or without a BOM, UTF-16 with a BOM, else Windows-1252 when the bytes are not valid UTF-8. */
export function decodeSubtitle(bytes: Uint8Array): string {
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return new TextDecoder('utf-16le').decode(bytes);
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return new TextDecoder('utf-16be').decode(bytes);
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes); // drops a UTF-8 BOM
  } catch {
    let out = '';
    for (let i = 0; i < bytes.length; i += 8192) {
      out += String.fromCharCode(...bytes.subarray(i, i + 8192)).replace(/[\u0080-\u009f]/g, (c) => CP1252[c.charCodeAt(0) - 0x80]!);
    }
    return out;
  }
}

const TIME = String.raw`(\d+)\s*:\s*(\d{1,2})\s*:\s*(\d{1,2})\s*[,.:]\s*(\d{1,3})`;
const TIMING_RE = new RegExp(String.raw`^\s*${TIME}\s*-->\s*${TIME}`);
/** A line meant as a timing line, right or broken; "A --> B" in a subtitle's text is not one. */
const ARROW_RE = /^\s*(\d+\s*:.*)?-->/;
const NUMBER_RE = /^\s*\d+\s*$/;

function seconds(h: string, m: string, s: string, ms: string): number | null {
  if (Number(m) > 59 || Number(s) > 59) return null;
  return Number(h) * 3600 + Number(m) * 60 + Number(s) + Number(ms.padEnd(3, '0')) / 1000;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: '\u00a0', '#39': "'" };

/** Keeps <i>, <b>, <u>; drops other tags and {\an8}-style codes. What is not a tag stays text. */
export function styleSpans(raw: string): Span[] {
  const text = raw.replace(/\{\\[^{}]*\}/g, '');
  const depth = { i: 0, b: 0, u: 0 };
  const spans: Span[] = [];
  const push = (t: string) => {
    if (!t) return;
    const span: Span = { text: t.replace(/&(amp|lt|gt|quot|apos|nbsp|#39);/g, (_, e: string) => ENTITIES[e]!) };
    if (depth.i) span.i = true;
    if (depth.b) span.b = true;
    if (depth.u) span.u = true;
    spans.push(span);
  };
  let from = 0;
  for (const m of text.matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)(?:\s[^<>]*)?\/?>/g)) {
    push(text.slice(from, m.index));
    from = m.index + m[0].length;
    const tag = m[2]!.toLowerCase();
    if (tag === 'i' || tag === 'b' || tag === 'u') depth[tag] = Math.max(0, depth[tag] + (m[1] ? -1 : 1));
    else if (tag === 'br') push('\n');
  }
  push(text.slice(from));
  return spans;
}

/** All readable cues, sorted by start (file order for equal starts). Stops past MAX_CUES + 1. */
export function parseSrt(text: string): Cue[] {
  const lines = text.replace(/^\ufeff/, '').split(/\r\n|\n|\r/);
  const cues: Cue[] = [];
  let open: { start: number; end: number } | null = null;
  let body: { text: string; afterBlank: boolean }[] = [];
  let blank = false;
  let number: number | null = null;
  // `atTiming`: the next timing line follows, so a last line of digits may be its number.
  const close = (atTiming: boolean) => {
    const last = body.at(-1);
    let next: number | null = null;
    if (atTiming && last && NUMBER_RE.test(last.text)) {
      const n = Number(last.text);
      if (!open || last.afterBlank || (number !== null && n === number + 1)) {
        next = n;
        body.pop();
      }
    }
    if (open && open.end > open.start) {
      const spans = styleSpans(body.map((l) => l.text.trim()).join('\n'));
      if (spans.some((s) => s.text.trim())) cues.push({ ...open, spans });
    }
    number = next;
    open = null;
    body = [];
    blank = false;
  };
  for (const line of lines) {
    if (ARROW_RE.test(line)) {
      close(true);
      if (cues.length > MAX_CUES) break;
      const m = TIMING_RE.exec(line);
      if (!m) continue; // a broken timing line: its text is skipped with it
      const start = seconds(m[1]!, m[2]!, m[3]!, m[4]!);
      const end = seconds(m[5]!, m[6]!, m[7]!, m[8]!);
      if (start !== null && end !== null) open = { start, end };
    } else if (!line.trim()) blank = true;
    else {
      // Before the first timing line, or after a broken one, only the next cue's number matters.
      body.push({ text: line, afterBlank: blank });
      blank = false;
    }
  }
  close(false);
  return cues.sort((a, b) => a.start - b.start);
}

export type SrtResult = { ok: true; cues: Cue[] } | { ok: false; problem: SrtProblem };

export function readSrt(bytes: Uint8Array): SrtResult {
  if (bytes.length > MAX_SRT_BYTES) return { ok: false, problem: 'too-big' };
  const cues = parseSrt(decodeSubtitle(bytes));
  if (cues.length > MAX_CUES) return { ok: false, problem: 'too-many' };
  return cues.length ? { ok: true, cues } : { ok: false, problem: 'unreadable' };
}

/** The cues showing at a time, in start order: O(log n + hits), with any overlaps. */
export class CueIndex {
  readonly cues: readonly Cue[];
  /** A binary tree over the cues (sorted by start) holding the latest end below each node. */
  private readonly maxEnd: Float64Array;
  private readonly leaves: number;

  constructor(cues: readonly Cue[]) {
    this.cues = cues;
    let n = 1;
    while (n < cues.length) n *= 2;
    this.leaves = n;
    this.maxEnd = new Float64Array(2 * n).fill(-Infinity);
    cues.forEach((c, i) => (this.maxEnd[n + i] = c.end));
    for (let i = n - 1; i > 0; i--) this.maxEnd[i] = Math.max(this.maxEnd[2 * i]!, this.maxEnd[2 * i + 1]!);
  }

  /** Shown from start up to, not including, end. */
  at(t: number): Cue[] {
    let lo = 0;
    let hi = this.cues.length;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (this.cues[mid]!.start <= t) lo = mid + 1;
      else hi = mid;
    }
    const out: Cue[] = [];
    const walk = (node: number, from: number, size: number) => {
      if (from >= lo || this.maxEnd[node]! <= t) return;
      if (size === 1) out.push(this.cues[from]!);
      else {
        walk(2 * node, from, size / 2);
        walk(2 * node + 1, from + size / 2, size / 2);
      }
    };
    walk(1, 0, this.leaves);
    return out;
  }
}
