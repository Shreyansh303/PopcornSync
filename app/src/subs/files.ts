// Which .srt goes with which movie, among the files a page was given (a folder, a multiple selection or
// a drop), and the language a file name tells. Pure logic.

export interface Picked<F = File> {
  name: string;
  /** Folders below the chosen one, "" for the top. */
  dir: string;
  file: F;
}

const MOVIE_RE = /\.(mkv|mp4|m4v|mov|webm|avi|divx|wmv|asf|mpg|mpeg|vob|ts|m2ts|mts|flv|ogv|3gp)$/i;
const SRT_RE = /\.srt$/i;
/** Subtitles, .srt or not: never looked into as a movie. */
const SUBS_RE = /\.(srt|vtt|ass|ssa|sub|idx|sup|smi|ttml)$/i;
const SUBS_DIR_RE = /^(subs|subtitles)$/i;

export const isMovieName = (name: string): boolean => MOVIE_RE.test(name);
export const isSrtName = (name: string): boolean => SRT_RE.test(name);
export const isSubsName = (name: string): boolean => SUBS_RE.test(name);
export const isSubsDir = (name: string): boolean => SUBS_DIR_RE.test(name);

export const moviesIn = <F>(files: Picked<F>[]): Picked<F>[] => files.filter((f) => isMovieName(f.name)).sort((a, b) => a.name.localeCompare(b.name));

const stem = (name: string) => name.replace(/\.[^.]*$/, '').toLowerCase();
const join = (dir: string, sub: string) => (dir ? `${dir}/${sub}` : sub);
/** Whether `dir` is the movie's folder or a Subs/Subtitles folder in it. */
function near(dir: string, movieDir: string): boolean {
  if (dir === movieDir) return true;
  const last = dir.split('/').at(-1)!;
  return isSubsDir(last) && dir === join(movieDir, last);
}

/** What follows the movie's name in "Movie.en.srt" or "Movie.en.sdh.srt"; null when the file is named otherwise. */
function suffixAfter(srt: string, movie: string): string[] | null {
  const s = stem(srt);
  const m = stem(movie);
  if (!s.startsWith(`${m}.`)) return null;
  const tokens = s.slice(m.length + 1).split('.');
  return tokens.length <= 3 && tokens.every((t) => /^[a-z][a-z_-]{1,11}$/.test(t)) ? tokens : null;
}

/**
 * The subtitle file for a movie: "Movie.srt", then "Movie.<lang>.srt" (this person's language, then
 * English, then the first by name), then the only .srt around. Null rather than a guess.
 */
export function findSubtitle<F>(movie: Picked<F>, files: Picked<F>[], language = 'en'): Picked<F> | null {
  const srts = files
    .filter((f) => isSrtName(f.name) && near(f.dir, movie.dir))
    // The movie's own folder first, then by name.
    .sort((a, b) => Number(a.dir !== movie.dir) - Number(b.dir !== movie.dir) || a.name.localeCompare(b.name));
  const exact = srts.find((f) => stem(f.name) === stem(movie.name));
  if (exact) return exact;
  const tagged = srts.filter((f) => suffixAfter(f.name, movie.name)?.some((t) => languageCode(t)));
  if (tagged.length) {
    const rank = (f: Picked<F>) => {
      const code = languageOf(f.name);
      return code === language.slice(0, 2).toLowerCase() ? 0 : code === 'en' ? 1 : 2;
    };
    return tagged.sort((a, b) => rank(a) - rank(b) || Number(suffixAfter(a.name, movie.name)!.length) - Number(suffixAfter(b.name, movie.name)!.length))[0]!;
  }
  // "The only one" says nothing when there are other movies it could belong to.
  return srts.length === 1 && moviesIn(files.filter((f) => f.dir === movie.dir)).length <= 1 ? srts[0]! : null;
}

/** Of files chosen together for a movie already open: the language in use, then this person's, English, the first. */
export function bestOf<T extends { language: string | null }>(files: T[], inUse: string | null, language: string): T | null {
  const wanted = [inUse, language, 'en'].filter((l) => l !== null).map((l) => l.slice(0, 2).toLowerCase());
  for (const w of wanted) {
    const hit = files.find((f) => f.language?.slice(0, 2) === w);
    if (hit) return hit;
  }
  return files[0] ?? null;
}

const THREE_LETTER: Record<string, string> = {
  eng: 'en', fre: 'fr', fra: 'fr', ger: 'de', deu: 'de', spa: 'es', ita: 'it', por: 'pt', rus: 'ru', jpn: 'ja', kor: 'ko', chi: 'zh', zho: 'zh',
  hin: 'hi', ara: 'ar', dut: 'nl', nld: 'nl', swe: 'sv', nor: 'no', dan: 'da', fin: 'fi', pol: 'pl', tur: 'tr', gre: 'el', ell: 'el', heb: 'he',
  cze: 'cs', ces: 'cs', hun: 'hu', rum: 'ro', ron: 'ro', ukr: 'uk', vie: 'vi', tha: 'th', ind: 'id', may: 'ms', msa: 'ms', tam: 'ta', tel: 'te',
  mal: 'ml', ben: 'bn', urd: 'ur', per: 'fa', fas: 'fa',
};
const WORDS: Record<string, string> = {
  english: 'en', french: 'fr', german: 'de', spanish: 'es', italian: 'it', portuguese: 'pt', russian: 'ru', japanese: 'ja', korean: 'ko',
  chinese: 'zh', hindi: 'hi', arabic: 'ar', dutch: 'nl', swedish: 'sv', norwegian: 'no', danish: 'da', finnish: 'fi', polish: 'pl', turkish: 'tr',
  greek: 'el', hebrew: 'he', tamil: 'ta', telugu: 'te', bengali: 'bn', urdu: 'ur', thai: 'th',
};

/** The display name of a language code, or null when it is not one. */
export function languageName(code: string | null): string | null {
  if (!code) return null;
  try {
    return new Intl.DisplayNames(['en'], { type: 'language', fallback: 'none' }).of(code) ?? null;
  } catch {
    return null;
  }
}

const NAME_LETTERS = 26;
/** What to call each file in a list: its language, or the end of its name when that says nothing or is not the only one. */
export function fileLabels(files: { name: string; language: string | null }[]): string[] {
  const languages = files.map((f) => languageName(f.language));
  return files.map((f, i) => {
    const language = languages[i]!;
    if (language && languages.indexOf(language) === languages.lastIndexOf(language)) return language;
    const letters = [...f.name.replace(SRT_RE, '')];
    return letters.length > NAME_LETTERS ? `…${letters.slice(1 - NAME_LETTERS).join('').replace(/^[\s._-]+/, '')}` : letters.join('');
  });
}

/** "en", "eng", "english", "pt-br" -> the code; null when unknown. */
export function languageCode(token: string): string | null {
  const [head = '', region] = token.split(/[-_]/);
  const code = WORDS[head] ?? THREE_LETTER[head] ?? (head.length === 2 && languageName(head) ? head : null);
  if (!code) return null;
  return region && /^[a-z]{2}$/.test(region) ? `${code}-${region.toUpperCase()}` : code;
}

/** The language code a subtitle file's name ends in ("Movie.en.srt", "2_English.srt"), or null. */
export function languageOf(name: string): string | null {
  if (!isSrtName(name)) return null;
  const tokens = stem(name).split(/[.\s()[\]]+|_(?=[a-z]{4,})/).filter(Boolean);
  // A bare "en.srt" or "English.srt" counts; after a movie's name only the last words do.
  while (tokens.length > 1 && /^(sdh|cc|forced|full)$/.test(tokens.at(-1)!)) tokens.pop();
  // "Movie.en.hi.srt": "hi" after a language means "for the hearing impaired".
  if (tokens.length > 2 && tokens.at(-1) === 'hi' && languageCode(tokens.at(-2)!)) tokens.pop();
  return tokens.length ? languageCode(tokens.at(-1)!) : null;
}

/** Identifies a movie for "is this the same movie again" (name and size), without saying its name. */
export function movieKey(name: string, size: number): string {
  let a = 0x811c9dc5;
  let b = 0x050c5d1f;
  for (let i = 0; i < name.length; i++) {
    a = Math.imul(a ^ name.charCodeAt(i), 0x01000193);
    b = Math.imul(b ^ name.charCodeAt(i), 0x01000197);
  }
  const hex = (n: number) => (n >>> 0).toString(16).padStart(8, '0');
  return hex(a) + hex(b) + Math.max(0, Math.floor(size)).toString(16).padStart(16, '0');
}
