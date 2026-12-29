// The few lines of a "forced" track: what is said in a language that is not the film's own, for those who
// watch without subtitles. Many films' normal track has these lines too; some leave them out, and then a
// person who reads along misses just them. Here they are put in, where they are missing.

export interface Line {
  start: number;
  end: number;
  text: string;
}

/** The same words this near are the same line. */
const NEAR_SEC = 3;
/** With this part of the forced lines there already, the normal track has them all, perhaps in other words. */
const HAS_THEM = 1 / 3;
/** A forced line gives way to the next normal one, if it was there for this long. */
const LEAST_SEC = 0.8;

const words = (s: string): string => s.replace(/<[^<>]*>|\{[^{}]*\}/g, '').toLowerCase().replace(/[^\p{L}\p{N}]+/gu, '');
/** "[speaking in another language]" says nothing of what is said. */
const isNote = (s: string): boolean => /^[-\s]*(\[[^\]]*\]|\([^)]*\))$/.test(s.replace(/<[^<>]*>/g, '').trim());

/** `normal` with the lines of `forced` it lacks. Both sorted by start. */
export function withForced(normal: readonly Line[], forced: readonly Line[]): Line[] {
  const said = normal.filter((l) => !isNote(l.text)).map((l) => ({ ...l, words: words(l.text) }));
  const same = (f: Line): boolean => {
    const w = words(f.text);
    return said.some((l) => w && l.words === w && Math.abs(l.start - f.start) < NEAR_SEC);
  };
  const covered = (f: Line): boolean => said.reduce((sec, l) => sec + Math.max(0, Math.min(l.end, f.end) - Math.max(l.start, f.start)), 0) >= (f.end - f.start) / 2;
  if (!forced.length || forced.filter((f) => same(f) || covered(f)).length >= forced.length * HAS_THEM) return [...normal];
  // Someone talking over a forced line does not say it: only the same words are left out.
  const missing = forced.filter((f) => !same(f));
  const cut = missing.map((f) => {
    const next = said.find((l) => l.start > f.start && l.start < f.end);
    return next && next.start - f.start >= LEAST_SEC ? { ...f, end: next.start } : f;
  });
  return [...normal, ...cut].sort((a, b) => a.start - b.start);
}
