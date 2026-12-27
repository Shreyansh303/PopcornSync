import { describe, expect, it } from 'vitest';
import { EMOJIS, emojify, emojiQuery, suggest } from './emoji.ts';

describe('emojis by name', () => {
  it('has one real emoji a line, and no name twice', () => {
    const real = new RegExp('^\\p{RGI_Emoji}$', 'v');
    expect(EMOJIS.filter((e) => !real.test(e.emoji) || !e.names.length)).toEqual([]);
    const names = EMOJIS.flatMap((e) => e.names);
    expect(names.filter((n, i) => names.indexOf(n) !== i || !/^[a-z0-9_+-]+$/.test(n))).toEqual([]);
    expect(new Set(EMOJIS.map((e) => e.emoji)).size).toBe(EMOJIS.length);
  });

  it('puts them in the place of their names', () => {
    expect(emojify('no way :sob: :SOB::joy:')).toBe('no way 😭 😭😂');
    expect(emojify('lol:skull:')).toBe('lol💀');
    expect(emojify(':+1: :-1: :100:')).toBe('👍 👎 💯');
  });

  it('leaves everything else alone', () => {
    for (const text of ['1:20:30', 'from 1:100:20 on', ':nothing:', ':)', ':D :P', 'note: this', 'a :: b', 'https://a.example/x:80', '']) expect(emojify(text)).toBe(text);
    expect(emojify('a:b:sob:')).toBe('a:b😭');
  });

  it('knows what is being written before the cursor', () => {
    expect(emojiQuery('no way :so')).toEqual({ at: 7, query: 'so' });
    expect(emojiQuery(':So')).toEqual({ at: 0, query: 'so' });
    for (const text of [':s', ':D', 'at 1:20', 'note:this', '::so', ':so ', 'so']) expect(emojiQuery(text)).toBeNull();
  });

  it('suggests the name itself first, then names that begin so, then the rest', () => {
    expect(suggest('so')[0]).toEqual({ emoji: '😭', name: 'sob' });
    expect(suggest('heart')[0]).toEqual({ emoji: '❤️', name: 'heart' });
    expect(suggest('cat')[0]!.name).toBe('cat');
    expect(suggest('thumbu')).toEqual([{ emoji: '👍', name: 'thumbup' }]);
    expect(suggest('heart')).toHaveLength(5);
    expect(suggest('so').map((s) => s.name)).toEqual(['sob', 'sos', 'soccer', 'loud_sound']);
    expect(suggest('hrug')[0]!.emoji).toBe('🤷');
    expect(suggest('qqq')).toEqual([]);
  });
});
