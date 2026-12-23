// The room key: 28 characters of Crockford base32 (no I, L, O or U), shown as 7 groups of 4.
// 26 characters are random (130 bits); the last 2 (10 bits) are a Reed-Solomon check over GF(32),
// which has minimum distance 3: any one wrong character and any two wrong characters (so any swap
// of two neighbours) fail the check.

export const ALPHABET = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';
export const KEY_LENGTH = 28;
const DATA_LENGTH = KEY_LENGTH - 2;

// GF(32) with the primitive polynomial x^5 + x^2 + 1.
const EXP: number[] = [];
const LOG: number[] = new Array<number>(32).fill(0);
for (let i = 0, x = 1; i < 31; i++) {
  EXP[i] = x;
  LOG[x] = i;
  x <<= 1;
  if (x & 32) x ^= 0b100101;
}
const mul = (a: number, b: number) => (a && b ? EXP[(LOG[a] + LOG[b]) % 31] : 0);
const div = (a: number, b: number) => (a ? EXP[(LOG[a] - LOG[b] + 31) % 31] : 0);

/** The two sums that are both zero for a valid key: of the symbols, and of symbol i times alpha^i. */
function syndromes(symbols: readonly number[]): [number, number] {
  let s0 = 0;
  let s1 = 0;
  symbols.forEach((c, i) => {
    s0 ^= c;
    s1 ^= mul(c, EXP[i]);
  });
  return [s0, s1];
}

/** 26 data symbols (0..31) to a whole key. */
export function keyFromSymbols(data: ArrayLike<number>): string {
  const symbols = Array.from(data).slice(0, DATA_LENGTH).map((c) => c & 31);
  const [s0, s1] = syndromes(symbols);
  const a = EXP[DATA_LENGTH];
  const b = EXP[DATA_LENGTH + 1];
  const last = div(s1 ^ mul(s0, a), a ^ b);
  symbols.push(s0 ^ last, last);
  return symbols.map((c) => ALPHABET[c]).join('');
}

export function generateKey(): string {
  // The low 5 bits of a random byte are uniform.
  return keyFromSymbols(crypto.getRandomValues(new Uint8Array(DATA_LENGTH)));
}

/** True for a key in its canonical form (28 upper case characters, no dashes, check correct). */
export function isKey(key: string): boolean {
  if (key.length !== KEY_LENGTH) return false;
  const symbols = [...key].map((c) => ALPHABET.indexOf(c));
  if (symbols.includes(-1)) return false;
  const [s0, s1] = syndromes(symbols);
  return s0 === 0 && s1 === 0;
}

export const formatKey = (key: string): string => key.match(/.{1,4}/g)?.join('-') ?? '';

export type KeyError = { error: 'empty' | 'typo' } | { error: 'short' | 'long'; n: number };
export type KeyResult = { ok: true; key: string } | ({ ok: false } & KeyError);

/** The key part of what was pasted: a whole link (or a message holding one), "k=...", or the key. */
function keyPart(input: string): string {
  const text = input.trim();
  const param = /(?:^|[#?&])k=([^&#\s]*)/i.exec(text);
  if (param) {
    try {
      return decodeURIComponent(param[1]);
    } catch {
      return param[1];
    }
  }
  return text.includes('://') ? '' : text; // a link without its key
}

/** Reads a typed or pasted key, forgiving case, spaces, dashes and the look-alikes O/0 and I/L/1. */
export function readKey(input: string): KeyResult {
  const key = keyPart(input)
    .replace(/[\s\p{Pd}\u2212\u00ad\u200b]/gu, '')
    .replace(/^[^0-9a-z]+|[^0-9a-z]+$/gi, '') // quotes, full stops and brackets around it
    .toUpperCase()
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1');
  if (!key) return { ok: false, error: 'empty' };
  if (key.length < KEY_LENGTH) return { ok: false, error: 'short', n: KEY_LENGTH - key.length };
  if (key.length > KEY_LENGTH) return { ok: false, error: 'long', n: key.length - KEY_LENGTH };
  return isKey(key) ? { ok: true, key } : { ok: false, error: 'typo' };
}

/** The meeting point of two rooms (crossing.ts): only who has both keys can work it out. The same for both orders. */
export async function deriveCrossing(a: string, b: string): Promise<{ roomName: string; passphrase: string }> {
  const both = [a, b].sort().join(' ');
  const [name, passphrase] = await Promise.all([labelled('popcornsync.crossing-name.v1', both), labelled('popcornsync.crossing-passphrase.v1', both)]);
  return { roomName: name.slice(0, 32), passphrase };
}

async function labelled(label: string, key: string): Promise<string> {
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(`${label}\u0000${key}`));
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/**
 * What joinRoom() gets for a key. The room name is public (it is on the relays) and the passphrase is
 * not; they are hashes with different labels, so the name tells nothing about the key or passphrase.
 */
export async function deriveRoom(key: string): Promise<{ roomName: string; passphrase: string }> {
  const [name, passphrase] = await Promise.all([labelled('popcornsync.room-name.v1', key), labelled('popcornsync.room-passphrase.v1', key)]);
  return { roomName: name.slice(0, 32), passphrase };
}
