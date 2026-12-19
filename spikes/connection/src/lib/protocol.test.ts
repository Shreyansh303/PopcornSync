import { describe, expect, it } from 'vitest';
import { BULK_HEADER_BYTES, MESSAGE_BYTES, parseControl, readBulkHeader, writeBulkHeader } from './protocol.ts';

describe('bulk header', () => {
  it('round-trips test id and sequence number in a 64 KiB message', () => {
    const buf = new ArrayBuffer(MESSAGE_BYTES);
    const view = new DataView(buf);
    writeBulkHeader(view, 0xdeadbeef, 123456);
    expect(readBulkHeader(buf)).toEqual({ testId: 0xdeadbeef, seq: 123456 });
    // The buffer is reused for every send; rewriting the header changes only the header.
    writeBulkHeader(view, 0xdeadbeef, 123457);
    expect(readBulkHeader(buf)?.seq).toBe(123457);
    expect(new Uint8Array(buf, BULK_HEADER_BYTES).every((b) => b === 0)).toBe(true);
  });

  it('rejects short or foreign messages', () => {
    expect(readBulkHeader(new ArrayBuffer(8))).toBeNull();
    expect(readBulkHeader(new ArrayBuffer(MESSAGE_BYTES))).toBeNull(); // no magic
  });
});

describe('parseControl', () => {
  it('accepts well-formed messages', () => {
    expect(parseControl('{"t":"ping","n":3,"ts":12.5,"vis":"hidden"}')).toEqual({ t: 'ping', n: 3, ts: 12.5, vis: 'hidden' });
    expect(parseControl('{"t":"start","id":9,"targetMbps":null,"durationS":120,"msgBytes":65536}')).toEqual({
      t: 'start',
      id: 9,
      targetMbps: null,
      durationS: 120,
      msgBytes: 65536,
    });
    expect(parseControl('{"t":"end","id":9,"sentMsgs":10,"sentBytes":655360,"reason":"completed"}')?.t).toBe('end');
  });

  it('rejects malformed input', () => {
    for (const bad of [
      'not json',
      '[1,2]',
      'null',
      '{"t":"ping","n":"3","ts":1,"vis":"visible"}',
      '{"t":"ping","n":3,"ts":1,"vis":"minimised"}',
      '{"t":"start","id":9,"targetMbps":-5,"durationS":120,"msgBytes":65536}',
      '{"t":"end","id":9,"sentMsgs":10,"sentBytes":1,"reason":"whatever"}',
      '{"t":"unknown"}',
      42,
    ]) {
      expect(parseControl(bad)).toBeNull();
    }
  });
});
