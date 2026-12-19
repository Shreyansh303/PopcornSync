// Nostr relays used for signaling. trystero would pick 5 of its built-in list by a hash of the appId;
// one of those (wss://nostr.chaima.info) was unreachable when this spike was built, and a dead relay
// makes the browser log a WebSocket error on every reconnect attempt. So the spike passes its own list:
// the 4 reachable ones of trystero's pick plus one large public relay. Both sides must share at least
// one relay; `?relays=wss://a,wss://b` on the page URL replaces the list (give both sides the same).

export const DEFAULT_RELAYS: readonly string[] = [
  'wss://relay.angor.io',
  'wss://bucket.coracle.social',
  'wss://nostr.overmind.lol',
  'wss://relay.guggero.org',
  'wss://relay.primal.net',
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
