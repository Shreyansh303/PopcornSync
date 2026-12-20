// The dev panel's "send a test transfer": an extension of protocol v1 (four message types) that moves
// `count` windows of random bytes through the normal request path (all requested at once, served back
// to back) and reports back that each arrived intact.
//
//   sender:   dev.test-offer { tag, bytes, count }                  ->
//   receiver: req (indexes DEV_TEST_INDEX - count + 1 .. DEV_TEST_INDEX) ->
//   sender:   frames + window-done, per window                      ->
//   receiver: dev.test-result { tag, ok, bytes, ms, maxGapMs, reason }
//
// While a test runs, the sender also sends dev.ping { ts } every 100 ms and the other side answers
// dev.pong { ts }, for a finer control round trip measurement than the link's 1 s ping.

import { MAX_WINDOW_BYTES, MAX_WINDOW_INDEX, type ExtensionValidator } from './protocol.ts';

/** Top of the test transfer's index range: below the indexes reserved for streaming (stream/wire.ts uses the very top for the header). */
export const DEV_TEST_INDEX = MAX_WINDOW_INDEX - 256;
/** Most windows in one test transfer (the receiver's outstanding request limit). */
export const DEV_TEST_MAX_WINDOWS = 64;
/** Window size the panel uses for a test transfer. */
export const DEV_TEST_WINDOW_BYTES = 32 * 1024 * 1024;

/** The window indexes of a test transfer of `count` windows. */
export const devTestIndexes = (count: number): number[] => Array.from({ length: count }, (_, i) => DEV_TEST_INDEX - count + 1 + i);

const isU32 = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= 0xffffffff;

export const DEV_EXTENSIONS: ReadonlyMap<string, ExtensionValidator> = new Map<string, ExtensionValidator>([
  ['dev.test-offer', (m) => isU32(m.tag) && isU32(m.bytes) && m.bytes <= MAX_WINDOW_BYTES && isU32(m.count) && m.count >= 1 && m.count <= DEV_TEST_MAX_WINDOWS],
  ['dev.ping', (m) => typeof m.ts === 'number' && Number.isFinite(m.ts)],
  ['dev.pong', (m) => typeof m.ts === 'number' && Number.isFinite(m.ts)],
  [
    'dev.test-result',
    (m) =>
      isU32(m.tag) &&
      typeof m.ok === 'boolean' &&
      typeof m.bytes === 'number' &&
      Number.isSafeInteger(m.bytes) &&
      m.bytes >= 0 &&
      typeof m.ms === 'number' &&
      Number.isFinite(m.ms) &&
      (m.maxGapMs === undefined || (typeof m.maxGapMs === 'number' && Number.isFinite(m.maxGapMs))) &&
      (m.reason === undefined || (typeof m.reason === 'string' && m.reason.length <= 200)),
  ],
]);

/** n random bytes (getRandomValues fills at most 64 KiB per call). */
export function randomWindow(n: number): Uint8Array<ArrayBuffer> {
  const out = new Uint8Array(n);
  for (let i = 0; i < n; i += 65536) crypto.getRandomValues(out.subarray(i, Math.min(n, i + 65536)));
  return out;
}
