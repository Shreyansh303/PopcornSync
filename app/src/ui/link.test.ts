import { describe, expect, it } from 'vitest';
import { generateKey } from './key.ts';
import { buildInviteLink, parseHash, parsePasted } from './link.ts';
import { MAX_NAME, MAX_NOTE } from './text.ts';

const key = generateKey();
const hashOf = (link: string) => link.slice(link.indexOf('#'));

describe('invite link', () => {
  it('round trips names and notes, all after the #', () => {
    const link = buildInviteLink('https://example.test/app/', key, 'Zoë & “Al” #1+2', 'Bo & Co', 'Popcorn’s on me. 100% 🍿?');
    expect(link.startsWith('https://example.test/app/?ui=1#k=')).toBe(true);
    expect(link.indexOf('#')).toBe(link.lastIndexOf('#'));
    expect(parseHash(hashOf(link))).toEqual({ key, error: null, raw: key, name: 'Zoë & “Al” #1+2', you: 'Bo & Co', note: 'Popcorn’s on me. 100% 🍿?' });
  });

  it('leaves out what is empty', () => {
    expect(buildInviteLink('http://x.test/', key, '', '', '')).toBe(`http://x.test/?ui=1#k=${key}`);
  });

  it('sees no invite in an empty or unrelated hash', () => {
    for (const h of ['', '#', '#continue', '#a=1&b=2']) expect(parseHash(h)).toBeNull();
  });

  it('cuts long names and notes and drops control characters', () => {
    const p = parseHash(`#k=${key}&n=${'a'.repeat(500)}&m=${'🍿'.repeat(200)}`)!;
    expect(p.name).toHaveLength(MAX_NAME);
    expect([...p.note].length).toBeLessThanOrEqual(MAX_NOTE);
    expect(p.note).toMatch(/^(🍿)+$/u);
    for (const blank of ['\u200b', '\u3164\u3164', '\u2800', '\u200d']) expect(parseHash(`#k=${key}&n=${encodeURIComponent(blank)}`)!.name).toBe('');
    expect(parseHash(`#k=${key}&n=${encodeURIComponent('👩‍🚀 Zoë')}`)!.name).toBe('👩‍🚀 Zoë');
    expect(parseHash(`#k=${key}&n=%00A%0Al%1B%7F%E2%80%AEex%20&m=%0D%0A`)).toMatchObject({ name: 'Alex', note: '' });
  });

  it('survives broken percent-encoding', () => {
    for (const bad of ['%', '%2', '%zz', '%E0%A4%A', '%FF%FE', '%C3']) {
      const p = parseHash(`#k=${key}&n=Al${bad}ex&m=${bad}`)!;
      expect(p.key).toBe(key);
      expect(p.name).toContain('Al');
      expect(p.name).not.toContain('\ufffd');
    }
    expect(parseHash('#k=%E0%A4%A')!.key).toBeNull();
  });

  it('keeps markup as text', () => {
    expect(parseHash(`#k=${key}&n=%3Cimg%20onerror%3Dx%3E`)!.name).toBe('<img onerror=x>');
  });

  it('tells a missing key from a wrong one', () => {
    expect(parseHash('#n=Alex')).toMatchObject({ key: null, error: { error: 'empty' }, name: 'Alex' });
    expect(parseHash(`#k=${key.slice(0, 20)}`)).toMatchObject({ key: null, error: { error: 'short', n: 8 } });
    expect(parseHash('#k=__proto__&n=constructor')).toMatchObject({ key: null, name: 'constructor' });
  });

  it('takes the name and note along from a pasted link', () => {
    const link = buildInviteLink('https://example.test/', key, 'Alex', 'Sam', 'Friday?');
    expect(parsePasted(`  ${link}  `)).toMatchObject({ key, name: 'Alex', you: 'Sam', note: 'Friday?' });
    expect(parsePasted(`Look: ${link} ok`)).toMatchObject({ key, name: 'Alex', note: 'Friday?' });
    expect(parsePasted(key.toLowerCase())).toMatchObject({ key, name: '' });
    expect(parsePasted(`Room #1: ${link}`)).toMatchObject({ key, name: 'Alex', note: 'Friday?' });
    expect(parsePasted('nonsense')).toMatchObject({ key: null, error: { error: 'short' } });
  });
});
