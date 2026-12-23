// "Copy details": every log and field filled with marked secrets, and none of them in the text.
import { describe, expect, it } from 'vitest';
import { detailsText, type DetailsInput } from './details.ts';
import { safeError } from './errors.ts';

const MARK = 'SECRET';
let n = 0;
const secret = () => `${MARK}-${++n} 203.0.113.${n % 250} 2001:db8::${n}`;
const origin = 'https://host.example';

/**
 * A stand-in for any object of the app that answers every field asked of it with a marked secret, or with
 * another such object; and lists some more fields of its own, secret names included.
 */
function loaded(depth = 0): unknown {
  const own: Record<string, unknown> = {
    key: secret(), passphrase: secret(), name: secret(), title: secret(), fileName: secret(), path: `C:\\Users\\${secret()}\\film.mkv`,
    text: secret(), message: secret(), candidate: secret(), address: secret(), micDevice: secret(), micError: secret(), lastError: secret(),
    degraded: secret(), room: secret(), urls: secret(), peerId: secret(), [secret()]: secret(),
  };
  return new Proxy(own, {
    get: (target, p) => (typeof p !== 'string' ? undefined : p in target ? target[p] : depth < 3 ? loaded(depth + 1) : secret()),
  });
}

/** The same, answering with strings at the first level: every listed field holds a secret. */
const strings = () => new Proxy({}, { get: (_t, p) => (typeof p === 'string' ? secret() : undefined) });

const LOG_KEYS = ['n', 'count', 'attempt', 'inMs', 'open', 'total', 'relayed', 'muted', 'deaf', 'role', 'phase', 'family', 'side', 'state', 'code', 'where', 'reason', 'how',
  'urls', 'room', 'peerId', 'message', 'text', 'chosen', 'error', 'event', 'type', 'priority', 'network', 'appId', '__proto__', 'constructor'];

function everything(source: () => unknown): DetailsInput {
  const error = Object.assign(new Error(secret()), {
    name: secret(),
    stack: `${secret()}: ${secret()}\n    at ${secret()} (${origin}/assets/index-Ab12Cd34.js:10:20)\n    at x (file:///C:/Users/${secret()}/a.js:1:1)\n    at y (${origin}/${secret()}.js:1:1)\n    at z (${origin}/assets/${secret()}:2:2)`,
  });
  const known = new TypeError(`Cannot read properties of undefined (reading '${secret()}')`);
  const element = new Error(`Video element error 3: ${secret()}`);
  return {
    time: new Date(0),
    userAgent: `Mozilla/5.0 (Windows NT 10.0; ${secret()}) AppleWebKit Chrome/147.0.1.2 Safari ${secret()}`,
    stage: 'watching',
    night: source(),
    network: {
      room: source(),
      log: ['attempt', 'status', 'joined', 'relay-list', 'error', 'voice-mic', secret()].map((type) => ({
        at: 5, time: secret(), type, data: Object.fromEntries([...LOG_KEYS, secret()].map((k) => [k, secret()])),
      })),
    },
    sync: source(),
    player: source(),
    voice: source(),
    chat: source(),
    errors: [error, known, element, secret(), { name: secret(), message: secret(), stack: 7 }].map((e) => safeError(e, 'error', origin, '2026-01-01T00:00:00.000Z')),
  };
}

describe('Copy details', () => {
  it.each([['nested objects', loaded], ['strings in every field', strings]])('has none of the secrets (%s)', (_, source) => {
    const text = detailsText(everything(source));
    expect(text).not.toContain(MARK);
    expect(text).not.toMatch(/203\.0\.113|2001:db8|Users|film|\.mkv/);
  });

  it('still says what helps: browser, system, stage, numbers, words from the lists, and where errors were', () => {
    const text = detailsText({
      ...everything(strings),
      night: { stage: 'watching', role: 'viewer', linked: true, movie: { title: 'A Secret Film', durationSec: 600, videoCodec: 'hvc1.2.4.L150.B0', audioCodec: 'ec-3' } },
      network: { room: { phase: 'connected', connection: { family: 'IPv6', relayed: false, local: { address: '2001:db8::1' } } }, log: [{ at: 1200, type: 'status', data: { phase: 'connected' } }] },
      chat: { count: 7, linked: true },
    });
    for (const line of ['browser=Chrome 147.0.1.2', 'system=Windows NT 10.0', 'stage=watching', 'role=viewer', 'movie.durationSec=600', 'movie.videoCodec=hvc1.2.4.L150.B0',
      'movie.audioCodec=ec-3', 'connection.family=IPv6', 'count=7', '1200 status phase=connected', 'TypeError: Cannot read properties of undefined', 'Video element error 3',
      'at index-Ab12Cd34.js:10:20']) expect(text).toContain(line);
    expect(text).not.toContain('Secret Film');
  });
});
