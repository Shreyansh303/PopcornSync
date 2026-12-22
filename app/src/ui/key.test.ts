import { describe, expect, it } from 'vitest';
import { ALPHABET, deriveRoom, formatKey, generateKey, isKey, KEY_LENGTH, keyFromSymbols, readKey } from './key.ts';

/** Repeatable symbols (xorshift), so that a failure can be run again. */
function symbols(seed: number): () => number[] {
  let x = seed;
  const next = () => {
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    return (x >>> 0) % 32;
  };
  return () => Array.from({ length: 26 }, next);
}

const replace = (key: string, at: number, c: string) => key.slice(0, at) + c + key.slice(at + 1);

describe('room key', () => {
  it('generates 28 base32 characters that read back, over many keys', () => {
    const seen = new Set<string>();
    for (let i = 0; i < 2000; i++) {
      const key = generateKey();
      expect(key).toHaveLength(KEY_LENGTH);
      expect(isKey(key)).toBe(true);
      expect([...key].every((c) => ALPHABET.includes(c))).toBe(true);
      expect(readKey(formatKey(key))).toEqual({ ok: true, key });
      seen.add(key);
    }
    expect(seen.size).toBe(2000);
  });

  it('draws the data characters from the whole alphabet, at every place', () => {
    const at = Array.from({ length: 26 }, () => new Set<string>());
    for (let i = 0; i < 3000; i++) [...generateKey()].slice(0, 26).forEach((c, p) => at[p].add(c));
    expect(at.map((s) => s.size)).toEqual(at.map(() => 32));
  });

  it('has no look-alike characters', () => {
    expect(ALPHABET).toHaveLength(32);
    expect(ALPHABET).not.toMatch(/[ILOU]/);
  });

  it('formats 7 groups of 4', () => {
    expect(formatKey(generateKey())).toMatch(/^([0-9A-Z]{4}-){6}[0-9A-Z]{4}$/);
  });

  it('catches every single wrong character', () => {
    const draw = symbols(1);
    for (let n = 0; n < 40; n++) {
      const key = keyFromSymbols(draw());
      for (let at = 0; at < KEY_LENGTH; at++) {
        for (const c of ALPHABET) if (c !== key[at]) expect(isKey(replace(key, at, c))).toBe(false);
      }
    }
  });

  it('catches every swap of neighbours', () => {
    const draw = symbols(2);
    for (let n = 0; n < 500; n++) {
      const key = keyFromSymbols(draw());
      for (let at = 0; at + 1 < KEY_LENGTH; at++) {
        if (key[at] === key[at + 1]) continue;
        expect(isKey(replace(replace(key, at, key[at + 1]), at + 1, key[at]))).toBe(false);
      }
    }
  });

  it('catches any two wrong characters', () => {
    // The code is linear, so what holds around one key holds around all of them.
    const key = keyFromSymbols(symbols(3)());
    const value = (c: string) => ALPHABET.indexOf(c);
    for (let i = 0; i < KEY_LENGTH; i++) {
      for (let j = i + 1; j < KEY_LENGTH; j++) {
        for (let a = 1; a < 32; a++) {
          for (let b = 1; b < 32; b++) {
            const bad = replace(replace(key, i, ALPHABET[value(key[i]) ^ a]), j, ALPHABET[value(key[j]) ^ b]);
            if (isKey(bad)) throw new Error(`accepted two errors at ${i} and ${j}`);
          }
        }
      }
    }
  }, 60_000);

  it('forgives case, spaces, dashes, look-alikes and punctuation around it', () => {
    let key = '';
    for (let n = 0; n < 500 && !(key.includes('0') && (key.match(/1/g)?.length ?? 0) >= 2); n++) key = generateKey();
    const messy = formatKey(key).toLowerCase().replace(/-/g, ' \u2013 ').replace(/0/g, 'o').replace('1', 'l').replace('1', 'I');
    expect(readKey(`  "${messy}". `)).toEqual({ ok: true, key });
    expect(readKey(key.replace(/0/g, 'O'))).toEqual({ ok: true, key });
  });

  it('reads a whole pasted link, with words around it', () => {
    const key = generateKey();
    const link = `https://example.github.io/PopcornSync/app/?ui=1#k=${key}&n=Alex%20B&m=hi`;
    for (const text of [link, `Here you go: ${link} see you`, `k=${formatKey(key)}`, `https://x.test/#n=Alex&k=${formatKey(key).replace(/-/g, '%2D')}`]) {
      expect(readKey(text)).toEqual({ ok: true, key });
    }
  });

  it('says what is wrong', () => {
    const key = generateKey();
    expect(readKey('')).toEqual({ ok: false, error: 'empty' });
    expect(readKey('  - ')).toEqual({ ok: false, error: 'empty' });
    expect(readKey('https://example.test/?ui=1')).toEqual({ ok: false, error: 'empty' });
    expect(readKey('https://example.test/?ui=1#n=Alex')).toEqual({ ok: false, error: 'empty' });
    expect(readKey(key.slice(0, -1))).toEqual({ ok: false, error: 'short', n: 1 });
    expect(readKey(key.slice(0, -5))).toEqual({ ok: false, error: 'short', n: 5 });
    expect(readKey(`${key}AB`)).toEqual({ ok: false, error: 'long', n: 2 });
    expect(readKey(replace(key, 3, key[3] === 'A' ? 'B' : 'A'))).toEqual({ ok: false, error: 'typo' });
    expect(readKey(replace(key, 3, 'U'))).toEqual({ ok: false, error: 'typo' });
    expect(readKey('%%%'.repeat(10))).toEqual({ ok: false, error: 'empty' });
  });

  it('derives the room name and passphrase apart, the same every time', async () => {
    const key = generateKey();
    const a = await deriveRoom(key);
    expect(await deriveRoom(key)).toEqual(a);
    expect(a.roomName).toMatch(/^[0-9a-f]{32}$/);
    expect(a.passphrase).toMatch(/^[0-9a-f]{64}$/);
    expect(a.passphrase.startsWith(a.roomName)).toBe(false);
    expect(a.roomName.includes(key)).toBe(false);
    expect((await deriveRoom(generateKey())).roomName).not.toBe(a.roomName);
  });
});
