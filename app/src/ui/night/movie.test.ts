import { describe, expect, it } from 'vitest';
import { buildSyntheticMkv, MemorySource } from '../../test/synthMkv.ts';
import { lengthWords, probe } from './movie.ts';

const run = (bytes: Uint8Array, name = 'film.mkv') => probe(new MemorySource(bytes), name);

/** A BlockAdditionMapping with a Dolby Vision configuration record: dvcC, the profile and what the base layer is. */
const dolbyVision = (profile: number, compatibility: number) => {
  const record = [1, 0, profile << 1, 0, compatibility << 4];
  const type = [0x41, 0xe7, 0x84, 0x64, 0x76, 0x63, 0x43];
  const data = [0x41, 0xed, 0x80 | record.length, ...record];
  return new Uint8Array([0x41, 0xe4, 0x80 | (type.length + data.length), ...type, ...data]);
};

describe('what a file is checked for', () => {
  it('passes HEVC with E-AC-3, and says it is HDR', async () => {
    expect(await run(buildSyntheticMkv())).toMatchObject({ ok: true, hdr: true, channels: 6, inside: { sounds: [], sound: 2, subs: [], pictures: false } });
  });

  it('refuses Dolby Vision without a base layer Chrome can show, and passes the kind that has one', async () => {
    expect(await run(buildSyntheticMkv(3, { videoExtra: dolbyVision(5, 0) }))).toMatchObject({ ok: false, reason: 'dv', width: 3840, height: 2160, channels: 6, durationSec: 12 });
    expect(await run(buildSyntheticMkv(3, { videoExtra: dolbyVision(8, 1) }))).toMatchObject({ ok: true });
  });

  it('names what else is wrong', async () => {
    expect(await run(buildSyntheticMkv(3, { videoCodec: 'V_MPEG4/ISO/ASP' }))).toMatchObject({ ok: false, reason: 'format' });
    expect(await run(buildSyntheticMkv(3, { audioCodec: 'A_REAL/COOK' }))).toMatchObject({ ok: false, reason: 'audio' });
    expect(await run(new TextEncoder().encode('0000ftypisom'), 'film.mp4')).toMatchObject({ ok: false, reason: 'unreadable' });
    expect(await run(new TextEncoder().encode('CD001, a disc'), 'film.iso')).toMatchObject({ ok: false, reason: 'format' });
    expect(await run(new TextEncoder().encode('zeros'), 'film.mkv')).toMatchObject({ ok: false, reason: 'unreadable' });
    expect(await run(buildSyntheticMkv().subarray(0, 100))).toMatchObject({ ok: false, reason: 'unreadable' });
    expect(await probe({ size: 10, read: () => Promise.reject(new Error('gone')) }, 'film.mkv')).toMatchObject({ ok: false, reason: 'unreadable' });
  });

  it('words a length in hours and minutes', () => {
    expect(lengthWords(7080)).toEqual({ h: 1, min: 58 });
    expect(lengthWords(20)).toEqual({ h: 0, min: 1 });
  });
});
