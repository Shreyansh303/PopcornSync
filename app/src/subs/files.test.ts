import { describe, expect, it } from 'vitest';
import { bestOf, fileLabels, findSubtitle, languageName, languageOf, movieKey, moviesIn, type Picked } from './files.ts';

const f = (path: string): Picked<null> => ({ name: path.split('/').at(-1)!, dir: path.split('/').slice(0, -1).join('/'), file: null });
const find = (paths: string[], language = 'en') => {
  const files = paths.map(f);
  const s = findSubtitle(moviesIn(files)[0]!, files, language);
  return s ? (s.dir ? `${s.dir}/${s.name}` : s.name) : null;
};

describe('finding the subtitle file', () => {
  it('takes the same name first, ignoring case', () => {
    expect(find(['Film.mkv', 'Film.en.srt', 'FILM.SRT', 'other.srt'])).toBe('FILM.SRT');
  });
  it('then Movie.<lang>.srt: your language, then English', () => {
    const files = ['Film.mkv', 'Film.de.srt', 'Film.fr.srt', 'film.EN.srt', 'notes.srt'];
    expect(find(files, 'fr-FR')).toBe('Film.fr.srt');
    expect(find(files, 'ja')).toBe('film.EN.srt');
    expect(find(['Film.mkv', 'Film.fre.sdh.srt'])).toBe('Film.fre.sdh.srt');
    expect(find(['Film.mkv', 'Subs/Film.en.srt'])).toBe('Subs/Film.en.srt');
  });
  it('then the only .srt in the folder or in Subs / Subtitles', () => {
    expect(find(['Film.mkv', 'whatever.srt'])).toBe('whatever.srt');
    expect(find(['Film.mkv', 'SUBTITLES/2_English.srt'])).toBe('SUBTITLES/2_English.srt');
    expect(find(['A/Film.mkv', 'A/Subs/x.srt'])).toBe('A/Subs/x.srt');
  });
  it('never guesses', () => {
    expect(find(['Film.mkv', 'one.srt', 'two.srt'])).toBeNull();
    expect(find(['Film.mkv', 'one.srt', 'Subs/two.srt'])).toBeNull();
    expect(find(['Film.mkv', 'Extras/x.srt'])).toBeNull();
    expect(find(['Film.mkv', 'Subs/deeper/x.srt'])).toBeNull();
    // With two movies the only file may be the other one's.
    expect(find(['Alpha.mkv', 'Beta.mkv', 'Beta.srt'])).toBeNull();
  });
  it('lists the movies', () => {
    expect(moviesIn(['b.MKV', 'a.mp4', 'a.srt', 'x.txt'].map(f)).map((m) => m.name)).toEqual(['a.mp4', 'b.MKV']);
  });
});

describe('the language in a file name', () => {
  it('reads codes and English names, and leaves out what it does not know', () => {
    const of = (n: string) => languageName(languageOf(n));
    expect(of('Film.en.srt')).toBe('English');
    expect(of('Film.ENG.SDH.srt')).toBe('English');
    expect(of('Film.en.hi.srt')).toBe('English');
    expect(of('Film.hi.srt')).toBe('Hindi');
    expect(of('2_French.srt')).toBe('French');
    expect(of('English.srt')).toBe('English');
    expect(languageOf('Film.pt-br.srt')).toBe('pt-BR');
    // A region is two letters: the other side refuses a state with anything else.
    expect(languageOf('Film.en_12.srt')).toBe('en');
    for (const n of ['Film.srt', 'Film.2021.srt', 'The.Sub.srt', 'Film.zz.srt', 'subtitles.srt']) expect(languageOf(n), n).toBeNull();
  });
  it('tells movies apart by name and size', () => {
    expect(movieKey('a.mkv', 5)).toMatch(/^[0-9a-f]{32}$/);
    expect(movieKey('a.mkv', 5)).toBe(movieKey('a.mkv', 5));
    expect(new Set([movieKey('a.mkv', 5), movieKey('a.mkv', 6), movieKey('b.mkv', 5)]).size).toBe(3);
  });
});

describe('several files', () => {
  it('are called by their language, or by the end of their name where that says nothing or is not the only one', () => {
    const of = (...names: string[]) => fileLabels(names.map((name) => ({ name, language: languageOf(name) })));
    expect(of('Film.en.srt', 'Film.hi.srt')).toEqual(['English', 'Hindi']);
    expect(of('Film.en.srt', 'Film.en.sdh.srt', 'Film.fr.srt')).toEqual(['Film.en', 'Film.en.sdh', 'French']);
    expect(of('The.Quiet.Orchard.2019.2160p.WEB-DL.Forced.Commentary.srt')).toEqual(['…WEB-DL.Forced.Commentary']);
  });

  it('the best of them: the language in use, then this person’s, then English, then the first', () => {
    const files = [{ language: null }, { language: 'en' }, { language: 'pt-BR' }, { language: 'hi' }];
    expect(bestOf(files, 'hi', 'pt-PT')).toBe(files[3]);
    expect(bestOf(files, null, 'pt-PT')).toBe(files[2]);
    expect(bestOf(files, 'fr', 'de')).toBe(files[1]);
    expect(bestOf([files[0]!], 'fr', 'de')).toBe(files[0]);
    expect(bestOf([], null, 'en')).toBeNull();
  });
});
