import { describe, expect, it } from 'vitest';
import { parseChatMessage, type ChatMessage } from './messages.ts';
import { hmacSha256, sealOf, sha256 } from './seal.ts';

const hex = (b: Uint8Array) => [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
const some = (n: number) => crypto.getRandomValues(new Uint8Array(n));

describe('the seal on a message', () => {
  it('is the SHA-256 and HMAC that the browser has, at every length around a block', async () => {
    expect(hex(sha256(new TextEncoder().encode('abc')))).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
    for (let n = 0; n < 200; n++) {
      const [data, key] = [some(n), some(1 + (n % 100))];
      expect(hex(sha256(data)), `${n} bytes`).toBe(hex(new Uint8Array(await crypto.subtle.digest('SHA-256', data))));
      const k = await crypto.subtle.importKey('raw', key, { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
      expect(hex(hmacSha256(key, data)), `${n} bytes with a key of ${key.length}`).toBe(hex(new Uint8Array(await crypto.subtle.sign('HMAC', k, data))));
    }
    const long = some(5000);
    expect(hex(sha256(long))).toBe(hex(new Uint8Array(await crypto.subtle.digest('SHA-256', long))));
  });

  it('is the same after the way over and back, and another one when anything is changed', () => {
    const m: ChatMessage = { id: '1'.repeat(32), from: 'a'.repeat(16), seq: 7, ts: 1_700_000_000_000, text: 'Kya baat hai 🍿 “so” \ud83c', at: 0.1 + 0.2, movie: 'The Long Road' };
    const seal = sealOf('s', m);
    expect(seal).toMatch(/^[0-9a-f]{32}$/);
    const back = parseChatMessage(JSON.parse(JSON.stringify({ ...m, seal })))!;
    expect(back.seal).toBe(seal);
    expect(sealOf('s', back)).toBe(seal);
    const others = [{ id: '2'.repeat(32) }, { from: 'b'.repeat(16) }, { seq: 8 }, { ts: 1 }, { text: 'no' }, { at: null }, { movie: undefined }];
    for (const change of others) expect(sealOf('s', { ...m, ...change }), JSON.stringify(change)).not.toBe(seal);
    expect(sealOf('t', m)).not.toBe(seal);
  });
});
