// Nostr relays used for signaling. trystero would pick 5 of its built-in list by a hash of the appId, and some of
// those are gone; a dead relay makes the browser log a WebSocket error on every reconnect attempt. So the app passes
// its own list. Both sides must share at least one relay that works; `?relays=wss://a,wss://b` on the page URL
// replaces the list (give both sides the same).
//
// Both use all of them at once. With a second list to fall back on, one side could move to it while the other, for
// whom the first works, waits there.
//
// Chosen on 2026-12-24: each delivered every message of five joinings and of a burst of 100, and stayed connected
// (bucket.coracle.social hung up in the burst: "rate-limited"). On six networks, so one outage takes a few at most.
// Changing the list: keep some, so that a page still open with the old one meets a page with the new one.

export const DEFAULT_RELAYS: readonly string[] = [
  'wss://relay.angor.io',
  'wss://nostr.overmind.lol',
  'wss://relay.guggero.org',
  'wss://relay.primal.net',
  'wss://relay.snort.social',
  'wss://nostr.sathoarder.com',
  'wss://nostrelay.circum.space',
  'wss://relay.ditto.pub',
];

const MAX_RELAYS = 10;

/**
 * Reads `relays` from a URL query string: comma-separated wss:// URLs. Returns null when the parameter
 * is absent, and the invalid entries so the page can say what it ignored.
 */
export function parseRelayParam(search: string): { urls: string[]; ignored: string[] } | null {
  const raw = new URLSearchParams(search).get('relays');
  if (raw === null) return null;
  const urls: string[] = [];
  const ignored: string[] = [];
  for (const part of raw.split(',').map((x) => x.trim()).filter(Boolean)) {
    let ok = false;
    try {
      const u = new URL(part);
      ok = u.protocol === 'wss:' && u.hostname !== '' && !u.username && !u.password;
    } catch {
      ok = false;
    }
    if (ok && !urls.includes(part) && urls.length < MAX_RELAYS) urls.push(part);
    else ignored.push(part);
  }
  return { urls, ignored };
}

/** The relay list to use: a valid `?relays=` list, else the default. */
export function chooseRelays(search: string): { urls: string[]; source: 'default' | 'url'; ignored: string[] } {
  const parsed = parseRelayParam(search);
  if (parsed && parsed.urls.length > 0) return { urls: parsed.urls, source: 'url', ignored: parsed.ignored };
  return { urls: [...DEFAULT_RELAYS], source: 'default', ignored: parsed?.ignored ?? [] };
}
