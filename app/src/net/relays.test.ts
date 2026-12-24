import { describe, expect, it } from 'vitest';
import { chooseRelays, DEFAULT_RELAYS, parseRelayParam } from './relays.ts';

describe('relay list', () => {
  it('defaults to the fixed list, without the relays that failed', () => {
    const r = chooseRelays('');
    expect(r.source).toBe('default');
    expect(r.urls).toEqual([...DEFAULT_RELAYS]);
    expect(r.urls).not.toContain('wss://nostr.chaima.info');
    expect(r.urls).not.toContain('wss://bucket.coracle.social');
    expect(new Set(r.urls).size).toBeGreaterThanOrEqual(8);
  });

  it('takes a comma-separated ?relays= list', () => {
    const r = chooseRelays('?relays=wss://a.example/,%20wss://b.example:7447/path');
    expect(r).toEqual({ urls: ['wss://a.example/', 'wss://b.example:7447/path'], source: 'url', ignored: [] });
  });

  it('ignores anything that is not a plain wss URL, and duplicates', () => {
    const p = parseRelayParam('?relays=ws://plain.example,https://x.example,wss://user:pw@c.example,nonsense,wss://d.example,wss://d.example');
    expect(p?.urls).toEqual(['wss://d.example']);
    expect(p?.ignored).toEqual(['ws://plain.example', 'https://x.example', 'wss://user:pw@c.example', 'nonsense', 'wss://d.example']);
  });

  it('falls back to the default when the parameter has no usable URL', () => {
    const r = chooseRelays('?relays=ws://nope.example');
    expect(r.source).toBe('default');
    expect(r.ignored).toEqual(['ws://nope.example']);
    expect(parseRelayParam('?other=1')).toBeNull();
  });
});
