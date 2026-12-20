import { describe, expect, it } from 'vitest';
import { BitReader, NAL, hevcCodecString, nalType, parseHdrSei, parseHvcC, parseSps, splitLengthPrefixed, unescapeRbsp } from './hevc.ts';

const hex = (s: string) => new Uint8Array(s.match(/../g)!.map((b) => parseInt(b, 16)));

// hvcC of a real 4K HDR10 Main 10 stream (one VPS, SPS and PPS; no SEI), as stored in MKV CodecPrivate.
const UHD_HDR10_HVCC = hex(
  '01022000000090000000000096f000fcfdfafa00000f03a00001001840010c01ffff022000000300900000030000030096959409a10001002c420101022000000300900000030000030096a001e020021c4d96565924cae6a1220120800001f480002ee004a2000100074401c172b46240',
);

/** Builds a minimal hvcC header (no NAL arrays) for codec-string cases. */
function hvccHeader(profileSpace: number, tier: number, profile: number, compat: number, constraints: number[], level: number) {
  const b = new Uint8Array(23);
  b[0] = 1;
  b[1] = (profileSpace << 6) | (tier << 5) | profile;
  b[2] = compat >>> 24; b[3] = (compat >>> 16) & 0xff; b[4] = (compat >>> 8) & 0xff; b[5] = compat & 0xff;
  b.set(constraints, 6);
  b[12] = level;
  b[21] = 3;
  return b;
}

describe('hvcC and codec string', () => {
  it('parses a 4K HDR10 hvcC', () => {
    const h = parseHvcC(UHD_HDR10_HVCC);
    expect(h.profileIdc).toBe(2); // Main 10
    expect(h.tierFlag).toBe(0);
    expect(h.levelIdc).toBe(150); // level 5.0
    expect(h.lengthSize).toBe(4);
    expect(h.bitDepthLuma).toBe(10);
    expect(h.arrays.map((a) => a.nalType)).toEqual([NAL.VPS, NAL.SPS, NAL.PPS]);
  });

  it('derives the codec string of a 4K HDR10 stream', () => {
    expect(hevcCodecString(parseHvcC(UHD_HDR10_HVCC))).toBe('hvc1.2.4.L150.90');
    expect(hevcCodecString(parseHvcC(UHD_HDR10_HVCC), 'hev1')).toBe('hev1.2.4.L150.90');
  });

  it('matches the ISO/IEC 14496-15 example for Main profile', () => {
    // profile 1, compatibility flags 1 and 2 set, progressive + frame-only constraint byte 0xB0, level 3.1
    expect(hevcCodecString(parseHvcC(hvccHeader(0, 0, 1, 0x60000000, [0xb0, 0, 0, 0, 0, 0], 93)))).toBe('hvc1.1.6.L93.B0');
  });

  it('encodes profile space, high tier, bit-reversed flags and keeps inner zero constraint bytes', () => {
    const s = hevcCodecString(parseHvcC(hvccHeader(1, 1, 2, 0x20000000, [0x90, 0x00, 0x01, 0, 0, 0], 120)));
    expect(s).toBe('hvc1.A2.4.H120.90.00.01');
  });

  it('omits the constraint part when all constraint bytes are zero', () => {
    expect(hevcCodecString(parseHvcC(hvccHeader(0, 0, 1, 0x40000000, [0, 0, 0, 0, 0, 0], 60)))).toBe('hvc1.1.2.L60');
  });
});

describe('SPS', () => {
  it('reads size, bit depth, reordering and HDR10 colour description from a 4K HDR10 SPS', () => {
    const sps = parseHvcC(UHD_HDR10_HVCC).arrays.find((a) => a.nalType === NAL.SPS)!.nalus[0];
    const info = parseSps(sps);
    expect(info.width).toBe(3840);
    expect(info.height).toBe(2160);
    expect(info.bitDepthLuma).toBe(10);
    expect(info.colourPrimaries).toBe(9); // BT.2020
    expect(info.transferCharacteristics).toBe(16); // SMPTE ST 2084 (PQ)
    expect(info.matrixCoeffs).toBe(9); // BT.2020 non-constant
    expect(info.fullRange).toBe(false);
    expect(info.maxNumReorderPics).toBeGreaterThan(0);
    expect(info.maxNumReorderPics).toBeLessThan(8);
  });
});

describe('bit reading', () => {
  it('reads exp-Golomb codes', () => {
    // 1 | 010 | 011 | 00100 | 00101  -> ue 0, 1, 2, 3, se(4) = -2
    const r = new BitReader(new Uint8Array([0b10100110, 0b01000010, 0b10000000]));
    expect([r.ue(), r.ue(), r.ue(), r.ue(), r.se()]).toEqual([0, 1, 2, 3, -2]);
  });

  it('removes emulation prevention bytes', () => {
    expect(Array.from(unescapeRbsp(new Uint8Array([0, 0, 3, 1, 0, 0, 3, 0, 5])))).toEqual([0, 0, 1, 0, 0, 0, 5]);
  });
});

describe('HDR SEI', () => {
  it('extracts mastering display and content light level payloads', () => {
    const mdcv = [0x84, 0xd0, 0x3e, 0x80, 0x33, 0xc2, 0x86, 0xc4, 0x1d, 0x4c, 0x0b, 0xb8, 0x3d, 0x13, 0x40, 0x42, 0x00, 0x98, 0x96, 0x80, 0x00, 0x00, 0x00, 0x32];
    const clli = [0x03, 0xe8, 0x01, 0x90];
    // prefix SEI NAL header 0x4e01, then type 137 size 24, type 144 size 4, rbsp trailing bits
    const nal = new Uint8Array([0x4e, 0x01, 137, 24, ...mdcv, 144, 4, ...clli, 0x80]);
    expect(nalType(nal)).toBe(NAL.PREFIX_SEI);
    const sample = new Uint8Array(4 + nal.length);
    new DataView(sample.buffer).setUint32(0, nal.length);
    sample.set(nal, 4);
    const sei = parseHdrSei(splitLengthPrefixed(sample));
    expect(Array.from(sei.masteringDisplay!)).toEqual(mdcv);
    expect(Array.from(sei.contentLightLevel!)).toEqual(clli);
  });
});
