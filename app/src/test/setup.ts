// Test setup: SHA-256 without real background work.
//
// The fake clock (net/fakeClock.ts) moves fake time forward once per turn of the real event loop.
// WebCrypto's digest runs on a thread pool and finishes some real time later, so on a slow machine
// (a CI runner) fake time can run ahead of it, and timeouts that real code would never hit fire first.
// Here SHA-256 is computed synchronously with node:crypto and returned as an already-settled promise, so
// test results don't depend on machine speed. Other algorithms still use WebCrypto. Real browsers are
// untouched: this file only runs under vitest.
import { createHash } from 'node:crypto';

const subtle = globalThis.crypto.subtle;
const realDigest = subtle.digest.bind(subtle);

function sha256(data: BufferSource): ArrayBuffer {
  const bytes = ArrayBuffer.isView(data)
    ? new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
    : new Uint8Array(data);
  const out = createHash('sha256').update(bytes).digest();
  const copy = new Uint8Array(out.byteLength);
  copy.set(out);
  return copy.buffer;
}

Object.defineProperty(subtle, 'digest', {
  configurable: true,
  value: (algorithm: AlgorithmIdentifier, data: BufferSource): Promise<ArrayBuffer> => {
    const name = typeof algorithm === 'string' ? algorithm : algorithm.name;
    return name.toUpperCase() === 'SHA-256' ? Promise.resolve(sha256(data)) : realDigest(algorithm, data);
  },
});
