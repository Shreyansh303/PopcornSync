import { describe, expect, it } from 'vitest';
import {
  CHUNK_PAYLOAD_BYTES,
  chunkCountFor,
  decodeFrame,
  encodeControl,
  encodeFrame,
  FRAME_HEADER_BYTES,
  MAX_CONTROL_CHARS,
  MAX_FRAME_BYTES,
  MAX_WINDOW_BYTES,
  parseControl,
  sha256Hex,
  type FrameHeader,
} from './protocol.ts';

const header = (over: Partial<FrameHeader> = {}): FrameHeader => ({
  session: 0xdeadbeef,
  requestId: 7,
  windowIndex: 1234,
  chunkIndex: 0,
  chunkCount: 1,
  totalLength: 5,
  ...over,
});

/** Overwrites one u32 field of an encoded frame (offsets as in the README). */
function patchU32(buf: ArrayBuffer, offset: number, value: number): ArrayBuffer {
  new DataView(buf).setUint32(offset, value, true);
  return buf;
}

describe('bulk frames', () => {
  it('round-trips header and payload', () => {
    const payload = new Uint8Array([1, 2, 3, 4, 5]);
    const buf = encodeFrame(header(), payload);
    expect(buf.byteLength).toBe(FRAME_HEADER_BYTES + 5);
    const r = decodeFrame(buf);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(r.header).toEqual(header());
    expect([...r.payload]).toEqual([1, 2, 3, 4, 5]);
  });

  it('round-trips full-size and last chunks of a big window', () => {
    const total = 3 * CHUNK_PAYLOAD_BYTES + 100;
    const count = chunkCountFor(total);
    expect(count).toBe(4);
    const full = encodeFrame(header({ totalLength: total, chunkCount: count, chunkIndex: 1 }), new Uint8Array(CHUNK_PAYLOAD_BYTES).fill(9));
    expect(full.byteLength).toBe(MAX_FRAME_BYTES);
    expect(decodeFrame(full).ok).toBe(true);
    const last = encodeFrame(header({ totalLength: total, chunkCount: count, chunkIndex: 3 }), new Uint8Array(100));
    expect(decodeFrame(last).ok).toBe(true);
    // An empty window is one empty chunk.
    expect(decodeFrame(encodeFrame(header({ totalLength: 0, chunkCount: 1 }), new Uint8Array(0))).ok).toBe(true);
  });

  it('refuses to build a frame over 64 KiB', () => {
    expect(() => encodeFrame(header(), new Uint8Array(CHUNK_PAYLOAD_BYTES + 1))).toThrow(RangeError);
  });

  it('rejects malformed frames and enforces the limits', () => {
    const ok = () => encodeFrame(header(), new Uint8Array(5));
    const reason = (data: unknown) => {
      const r = decodeFrame(data);
      return r.ok ? 'ok' : r.reason;
    };
    expect(reason('text')).toBe('not binary');
    expect(reason(new ArrayBuffer(10))).toBe('too short');
    expect(reason(new ArrayBuffer(MAX_FRAME_BYTES + 1))).toBe('too long');
    const badMagic = ok();
    new DataView(badMagic).setUint16(0, 0x1234, true);
    expect(reason(badMagic)).toBe('bad magic');
    const badVersion = ok();
    new DataView(badVersion).setUint8(2, 2);
    expect(reason(badVersion)).toBe('frame version 2');
    const flags = ok();
    new DataView(flags).setUint8(3, 1);
    expect(reason(flags)).toBe('unknown flags');
    expect(reason(patchU32(ok(), 8, 0))).toBe('request id 0');
    expect(reason(patchU32(ok(), 12, 0x80000000))).toBe('window index out of range');
    // Total length over 64 MiB: refused before anything is allocated.
    expect(reason(patchU32(ok(), 24, MAX_WINDOW_BYTES + 1))).toBe('window too large');
    expect(reason(patchU32(ok(), 24, 0xffffffff))).toBe('window too large');
    // Chunk count must match the length; chunk index must be in range; payload must be the right size.
    expect(reason(patchU32(ok(), 20, 2))).toBe('chunk count does not match length');
    expect(reason(patchU32(patchU32(ok(), 24, CHUNK_PAYLOAD_BYTES * 2), 20, 2))).toBe('payload length does not match');
    expect(reason(patchU32(ok(), 16, 1))).toBe('chunk index out of range');
    expect(reason(patchU32(ok(), 24, 6))).toBe('payload length does not match');
  });
});

describe('control messages', () => {
  it('parses every core message', () => {
    const msgs = [
      { t: 'hello', client: 'a1b2c3d4e5f60718', name: 'Ann', role: 'host', sid: 42 },
      { t: 'hello-ack', client: 'a1b2c3d4e5f60718', name: 'Bo', role: 'viewer', sid: 43 },
      { t: 'ping', n: 1, ts: 12.5 },
      { t: 'pong', n: 1, ts: 12.5 },
      { t: 'req', items: [{ id: 1, index: 0 }, { id: 2, index: 1 }], urgent: true },
      { t: 'cancel', ids: [1, 2], all: false },
      { t: 'cancel', ids: [], all: true },
      { t: 'window-done', id: 1, index: 0, bytes: 10, sha256: 'a'.repeat(64) },
      { t: 'progress', bytes: 25_000_000_000 },
      { t: 'error', code: 'not-found', message: 'no such window', id: 3 },
      { t: 'room-full' },
      { t: 'turned-away', client: 'c1c2c3c4c5c6c7c8', name: 'Cy' },
      { t: 'bye' },
    ] as const;
    for (const m of msgs) {
      const r = parseControl(encodeControl(m));
      expect(r.kind, m.t).toBe('core');
      if (r.kind === 'core') expect(r.msg).toEqual({ v: 1, ...m });
    }
  });

  it('drops malformed messages with a reason and never throws', () => {
    const bad: unknown[] = [
      42,
      new ArrayBuffer(4),
      'not json {',
      'x'.repeat(MAX_CONTROL_CHARS + 1),
      '[]',
      'null',
      '{"t":"ping","n":1,"ts":1}', // no version
      '{"v":"1","t":"ping","n":1,"ts":1}',
      '{"v":1}',
      '{"v":1,"t":"PING"}',
      '{"v":1,"t":"ping","n":-1,"ts":1}',
      '{"v":1,"t":"ping","n":1,"ts":"x"}',
      '{"v":1,"t":"hello","client":"zz","name":"A","role":"host","sid":1}',
      '{"v":1,"t":"hello","client":["a1b2c3d4"],"name":"A","role":"host","sid":1}', // not a string
      '{"v":1,"t":"hello","client":"a1b2c3d4","name":"A","role":"admin","sid":1}',
      `{"v":1,"t":"hello","client":"a1b2c3d4","name":"${'n'.repeat(65)}","role":"host","sid":1}`,
      '{"v":1,"t":"hello","client":"a1b2c3d4","name":"A","role":"host","sid":0}',
      '{"v":1,"t":"turned-away","client":["c1c2c3c4"],"name":"Cy"}',
      '{"v":1,"t":"req","items":[],"urgent":false}',
      '{"v":1,"t":"req","items":[{"id":0,"index":1}],"urgent":false}',
      '{"v":1,"t":"req","items":[{"id":1,"index":1.5}],"urgent":false}',
      '{"v":1,"t":"req","items":[{"id":1,"index":1}]}',
      `{"v":1,"t":"req","items":${JSON.stringify(Array.from({ length: 257 }, (_, i) => ({ id: i + 1, index: i })))},"urgent":false}`,
      '{"v":1,"t":"cancel","ids":[],"all":false}',
      '{"v":1,"t":"cancel","ids":["1"],"all":false}',
      '{"v":1,"t":"window-done","id":1,"index":0,"bytes":10,"sha256":"xyz"}',
      `{"v":1,"t":"window-done","id":1,"index":0,"bytes":${MAX_WINDOW_BYTES + 1},"sha256":"${'a'.repeat(64)}"}`,
      '{"v":1,"t":"error","code":1,"message":"m"}',
      '{"v":1,"t":"progress","bytes":-1}',
      '{"v":1,"t":"progress","bytes":1.5}',
      '{"v":1,"t":"sync","pos":1}', // unknown (no extension registered)
      '{"v":1,"t":"__proto__"}',
    ];
    for (const b of bad) {
      let r: ReturnType<typeof parseControl> | undefined;
      expect(() => (r = parseControl(b))).not.toThrow();
      expect(r!.kind, String(b).slice(0, 80)).toBe('drop');
    }
  });

  it('reports a version mismatch instead of ignoring it', () => {
    expect(parseControl('{"v":2,"t":"hello","whatever":true}')).toEqual({ kind: 'version', theirs: 2 });
    expect(parseControl('{"v":0,"t":"ping"}')).toEqual({ kind: 'version', theirs: 0 });
  });

  it('accepts registered extension types and validates them', () => {
    const ext = new Map([['chat', (m: Record<string, unknown>) => typeof m.text === 'string']]);
    expect(parseControl('{"v":1,"t":"chat","text":"hi"}', ext)).toEqual({ kind: 'ext', msg: { v: 1, t: 'chat', text: 'hi' } });
    expect(parseControl('{"v":1,"t":"chat","text":5}', ext).kind).toBe('drop');
    const throwing = new Map([['boom', () => { throw new Error('x'); }]]);
    expect(parseControl('{"v":1,"t":"boom"}', throwing).kind).toBe('drop');
  });
});

describe('sha256Hex', () => {
  it('matches the known digest of "abc"', async () => {
    expect(await sha256Hex(new TextEncoder().encode('abc') as Uint8Array<ArrayBuffer>)).toBe('ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad');
  });
});
