import { describe, expect, it } from 'vitest';
import type { SinkWindow } from '../media/mseSink.ts';
import { encodeStreamHeader } from '../media/streamHeader.ts';
import { WindowSource } from '../media/windowSource.ts';
import { FakeAacEncoder, MemorySource, buildSyntheticMkv } from '../test/synthMkv.ts';
import {
  HEADER_INDEX,
  MAX_AUDIO_CHUNKS,
  RESERVED_INDEX_FROM,
  StreamMismatchError,
  WireFormatError,
  decodeHeaderEnvelope,
  decodeWireWindow,
  encodeHeaderEnvelope,
  encodeWireWindow,
  makeStreamId,
} from './wire.ts';

const ID = '00112233445566778899aabbccddeeff';
const OTHER = 'ffeeddccbbaa99887766554433221100';
const seg = (n: number, fill: number) => new Uint8Array(n).fill(fill);

const sample = (): SinkWindow => ({
  start: 10.25,
  end: 14.25,
  videoSegment: seg(1000, 1),
  audioChunks: [
    { segment: seg(300, 2), appendStart: 9.9, appendEnd: 11.5 },
    { segment: seg(200, 3), appendStart: 11.5, appendEnd: 14.1 },
  ],
});

describe('wire window', () => {
  it('round-trips a window exactly', () => {
    const w = sample();
    const bytes = encodeWireWindow(7, ID, w);
    expect(bytes.length).toBe(48 + 2 * 20 + 1000 + 300 + 200);
    const got = decodeWireWindow(bytes, { streamId: ID, index: 7 });
    expect(got.index).toBe(7);
    expect(got.streamId).toBe(ID);
    expect(got.window).toEqual(w);
  });

  it('round-trips a window with no audio chunks', () => {
    const w = { ...sample(), audioChunks: [] };
    expect(decodeWireWindow(encodeWireWindow(0, ID, w), { streamId: ID }).window).toEqual(w);
  });

  it('carries only what a sink needs (extra fields of a WindowResult are not sent)', () => {
    const w = { ...sample(), index: 3, bytesRead: 123, readMs: 4 };
    expect(Object.keys(decodeWireWindow(encodeWireWindow(3, ID, w), { streamId: ID }).window).sort()).toEqual(['audioChunks', 'end', 'start', 'videoSegment']);
  });

  it('rejects a window of another stream, or with another index', () => {
    const bytes = encodeWireWindow(7, ID, sample());
    expect(() => decodeWireWindow(bytes, { streamId: OTHER })).toThrow(StreamMismatchError);
    expect(() => decodeWireWindow(bytes, { streamId: ID, index: 8 })).toThrow(WireFormatError);
  });

  it('refuses to encode what it could not decode', () => {
    expect(() => encodeWireWindow(HEADER_INDEX, ID, sample())).toThrow(RangeError);
    expect(() => encodeWireWindow(RESERVED_INDEX_FROM, ID, sample())).toThrow(RangeError);
    expect(() => encodeWireWindow(-1, ID, sample())).toThrow(RangeError);
    expect(() => encodeWireWindow(0, 'abc', sample())).toThrow();
    const many = { ...sample(), audioChunks: Array.from({ length: MAX_AUDIO_CHUNKS + 1 }, () => ({ segment: seg(1, 1), appendStart: 0, appendEnd: 1 })) };
    expect(() => encodeWireWindow(0, ID, many)).toThrow(RangeError);
  });

  describe('rejects malformed input', () => {
    const good = () => encodeWireWindow(7, ID, sample());
    const dv = (b: Uint8Array) => new DataView(b.buffer, b.byteOffset, b.byteLength);
    const cases: [string, (b: Uint8Array<ArrayBuffer>) => Uint8Array<ArrayBuffer>][] = [
      ['empty', () => new Uint8Array(0)],
      ['too short for the fixed part', (b) => b.slice(0, 47)],
      ['truncated by one byte', (b) => b.slice(0, b.length - 1)],
      ['one byte too long', (b) => { const o = new Uint8Array(b.length + 1); o.set(b); return o; }],
      ['wrong magic', (b) => ((b[0] = 0x41), b)],
      ['unknown version', (b) => ((b[4] = 2), b)],
      ['unknown flags', (b) => ((b[5] = 1), b)],
      ['chunk count past the table', (b) => (dv(b).setUint16(6, 60_000, true), b)],
      ['chunk count one too many', (b) => (dv(b).setUint16(6, 3, true), b)],
      ['reserved index', (b) => (dv(b).setUint32(8, HEADER_INDEX, true), b)],
      ['lowest reserved index', (b) => (dv(b).setUint32(8, RESERVED_INDEX_FROM, true), b)],
      ['end before start', (b) => (dv(b).setFloat64(36, 1, true), b)],
      ['NaN start', (b) => (dv(b).setFloat64(28, Number.NaN, true), b)],
      ['infinite end', (b) => (dv(b).setFloat64(36, Infinity, true), b)],
      ['empty video', (b) => (dv(b).setUint32(44, 0, true), b)],
      ['video length too large', (b) => (dv(b).setUint32(44, 0xffffffff, true), b)],
      ['audio length off by one', (b) => (dv(b).setUint32(48 + 16, 301, true), b)],
      ['audio chunk empty', (b) => (dv(b).setUint32(48 + 20 + 16, 0, true), b)],
      ['audio append end before start', (b) => (dv(b).setFloat64(48 + 8, 0, true), b)],
    ];
    for (const [name, mutate] of cases) {
      it(name, () => {
        expect(() => decodeWireWindow(mutate(good()), { streamId: ID })).toThrow(WireFormatError);
      });
    }
  });

  it('decodes a view into a larger buffer', () => {
    const bytes = encodeWireWindow(2, ID, sample());
    const big = new Uint8Array(bytes.length + 100);
    big.set(bytes, 50);
    expect(decodeWireWindow(big.subarray(50, 50 + bytes.length), { streamId: ID }).window).toEqual(sample());
  });
});

describe('header envelope and stream id', () => {
  const header = async () => {
    const ws = await WindowSource.open(new MemorySource(buildSyntheticMkv()), new FakeAacEncoder());
    return encodeStreamHeader(await ws.header());
  };

  it('round-trips the header with its stream id', async () => {
    const encoded = await header();
    const id = await makeStreamId(encoded);
    expect(id).toMatch(/^[0-9a-f]{32}$/);
    const got = await decodeHeaderEnvelope(encodeHeaderEnvelope(id, encoded));
    expect(got.streamId).toBe(id);
    expect(got.encoded).toEqual(encoded);
    expect(got.header.windows).toHaveLength(3);
  });

  it('gives every opening of the same file its own id, with the same content half', async () => {
    const encoded = await header();
    const a = await makeStreamId(encoded);
    const b = await makeStreamId(encoded);
    expect(a).not.toBe(b);
    expect(a.slice(0, 16)).toBe(b.slice(0, 16));
    const other = new Uint8Array(encoded);
    other[other.length - 1] ^= 1;
    expect((await makeStreamId(other)).slice(0, 16)).not.toBe(a.slice(0, 16));
  });

  it('rejects an envelope whose id does not match its header, and malformed envelopes', async () => {
    const encoded = await header();
    await expect(decodeHeaderEnvelope(encodeHeaderEnvelope(ID, encoded))).rejects.toThrow(StreamMismatchError);
    const good = encodeHeaderEnvelope(await makeStreamId(encoded), encoded);
    await expect(decodeHeaderEnvelope(good.slice(0, 20))).rejects.toThrow(WireFormatError);
    await expect(decodeHeaderEnvelope(good.slice(0, good.length - 1))).rejects.toThrow(WireFormatError);
    const v2 = good.slice();
    v2[4] = 2;
    await expect(decodeHeaderEnvelope(v2)).rejects.toThrow(WireFormatError);
    const res = good.slice();
    res[6] = 1;
    await expect(decodeHeaderEnvelope(res)).rejects.toThrow(WireFormatError);
    // A window is not a header.
    await expect(decodeHeaderEnvelope(encodeWireWindow(0, ID, sample()))).rejects.toThrow(WireFormatError);
  });
});

describe('reserved indexes', () => {
  it('keep the net dev test transfer below the streaming range', async () => {
    const { DEV_TEST_INDEX, DEV_TEST_MAX_WINDOWS, devTestIndexes } = await import('../net/devTest.ts');
    const range = devTestIndexes(DEV_TEST_MAX_WINDOWS);
    expect(Math.max(...range)).toBe(DEV_TEST_INDEX);
    expect(Math.max(...range)).toBeLessThan(RESERVED_INDEX_FROM);
    expect(Math.min(...range)).toBeGreaterThan(1e9); // far above any movie's window count
  });
});
