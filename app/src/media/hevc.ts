// HEVC helpers: hvcC (HEVCDecoderConfigurationRecord), RFC 6381 codec string, SPS colour info, HDR SEI.

export interface HvcC {
  profileSpace: number;
  tierFlag: number;
  profileIdc: number;
  /** general_profile_compatibility_flags as stored (bit 31 = flag 0). */
  compatibilityFlags: number;
  /** The 6 bytes of general constraint indicator flags. */
  constraintFlags: Uint8Array;
  levelIdc: number;
  chromaFormat: number;
  bitDepthLuma: number;
  bitDepthChroma: number;
  lengthSize: number;
  arrays: { nalType: number; nalus: Uint8Array[] }[];
}

export function parseHvcC(b: Uint8Array): HvcC {
  if (b.length < 23) throw new Error(`hvcC too short (${b.length} bytes)`);
  if (b[0] !== 1) throw new Error(`hvcC configurationVersion ${b[0]} is not 1`);
  const compatibilityFlags = ((b[2] << 24) | (b[3] << 16) | (b[4] << 8) | b[5]) >>> 0;
  const arrays: HvcC['arrays'] = [];
  let p = 23;
  const numArrays = b[22];
  for (let i = 0; i < numArrays && p + 3 <= b.length; i++) {
    const nalType = b[p] & 0x3f;
    const n = (b[p + 1] << 8) | b[p + 2];
    p += 3;
    const nalus: Uint8Array[] = [];
    for (let j = 0; j < n && p + 2 <= b.length; j++) {
      const len = (b[p] << 8) | b[p + 1];
      p += 2;
      nalus.push(b.subarray(p, p + len));
      p += len;
    }
    arrays.push({ nalType, nalus });
  }
  return {
    profileSpace: b[1] >> 6,
    tierFlag: (b[1] >> 5) & 1,
    profileIdc: b[1] & 0x1f,
    compatibilityFlags,
    constraintFlags: b.slice(6, 12),
    levelIdc: b[12],
    chromaFormat: b[16] & 3,
    bitDepthLuma: (b[17] & 7) + 8,
    bitDepthChroma: (b[18] & 7) + 8,
    lengthSize: (b[21] & 3) + 1,
    arrays,
  };
}

function reverseBits32(v: number): number {
  let r = 0;
  for (let i = 0; i < 32; i++) {
    r = (r << 1) | (v & 1);
    v >>>= 1;
  }
  return r >>> 0;
}

/**
 * Codec string per ISO/IEC 14496-15 Annex E, e.g. "hvc1.2.4.L150.90":
 * profile space letter + profile idc, compatibility flags bit-reversed in hex, tier + level,
 * then the constraint bytes in hex with trailing zero bytes dropped.
 */
export function hevcCodecString(h: HvcC, sampleEntry: 'hvc1' | 'hev1' = 'hvc1'): string {
  const space = ['', 'A', 'B', 'C'][h.profileSpace] ?? '';
  const parts = [
    sampleEntry,
    `${space}${h.profileIdc}`,
    reverseBits32(h.compatibilityFlags).toString(16).toUpperCase(),
    `${h.tierFlag ? 'H' : 'L'}${h.levelIdc}`,
  ];
  const c = Array.from(h.constraintFlags);
  while (c.length && c[c.length - 1] === 0) c.pop();
  for (const x of c) parts.push(x.toString(16).toUpperCase().padStart(2, '0'));
  return parts.join('.');
}

// ---------------------------------------------------------------------------------------------
// Bitstream reading

/** Removes emulation prevention bytes (00 00 03 -> 00 00). */
export function unescapeRbsp(nal: Uint8Array): Uint8Array {
  const out = new Uint8Array(nal.length);
  let o = 0;
  let zeros = 0;
  for (let i = 0; i < nal.length; i++) {
    const b = nal[i];
    if (zeros >= 2 && b === 3) {
      zeros = 0;
      continue;
    }
    out[o++] = b;
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return out.subarray(0, o);
}

/** Puts the emulation prevention bytes in: the opposite of unescapeRbsp(). */
export function escapeRbsp(rbsp: Uint8Array): Uint8Array {
  const out: number[] = [];
  let zeros = 0;
  for (const b of rbsp) {
    if (zeros >= 2 && b <= 3) {
      out.push(3);
      zeros = 0;
    }
    out.push(b);
    zeros = b === 0 ? zeros + 1 : 0;
  }
  return Uint8Array.from(out);
}

export class BitReader {
  private readonly buf: Uint8Array;
  private bit = 0;
  constructor(buf: Uint8Array) {
    this.buf = buf;
  }
  get bitsLeft(): number {
    return this.buf.length * 8 - this.bit;
  }
  /** Bits read so far. */
  get at(): number {
    return this.bit;
  }
  u(n: number): number {
    let v = 0;
    for (let i = 0; i < n; i++) {
      if (this.bit >= this.buf.length * 8) throw new Error('bitstream ended early');
      const byte = this.buf[this.bit >> 3];
      v = v * 2 + ((byte >> (7 - (this.bit & 7))) & 1);
      this.bit++;
    }
    return v;
  }
  skip(n: number): void {
    if (this.bit + n > this.buf.length * 8) throw new Error('bitstream ended early');
    this.bit += n;
  }
  ue(): number {
    let zeros = 0;
    while (this.u(1) === 0) {
      zeros++;
      if (zeros > 31) throw new Error('bad exp-golomb code');
    }
    return 2 ** zeros - 1 + (zeros ? this.u(zeros) : 0);
  }
  se(): number {
    const k = this.ue();
    return k & 1 ? (k + 1) / 2 : -(k / 2);
  }
}

export interface SpsInfo {
  width: number;
  height: number;
  bitDepthLuma: number;
  maxNumReorderPics: number;
  colourPrimaries?: number;
  transferCharacteristics?: number;
  matrixCoeffs?: number;
  fullRange?: boolean;
  /** Where the three colour bytes start: bits into the unescaped NAL. */
  colourAt?: number;
  sarWidth?: number;
  sarHeight?: number;
}

function skipProfileTierLevel(r: BitReader, maxSubLayersMinus1: number): void {
  r.skip(2 + 1 + 5 + 32 + 48 + 8); // general profile/tier/compat/constraints/level
  const subProfile: number[] = [];
  const subLevel: number[] = [];
  for (let i = 0; i < maxSubLayersMinus1; i++) {
    subProfile.push(r.u(1));
    subLevel.push(r.u(1));
  }
  if (maxSubLayersMinus1 > 0) for (let i = maxSubLayersMinus1; i < 8; i++) r.skip(2);
  for (let i = 0; i < maxSubLayersMinus1; i++) {
    if (subProfile[i]) r.skip(88);
    if (subLevel[i]) r.skip(8);
  }
}

function skipScalingListData(r: BitReader): void {
  for (let sizeId = 0; sizeId < 4; sizeId++) {
    for (let matrixId = 0; matrixId < 6; matrixId += sizeId === 3 ? 3 : 1) {
      if (!r.u(1)) {
        r.ue(); // scaling_list_pred_matrix_id_delta
      } else {
        const coefNum = Math.min(64, 1 << (4 + (sizeId << 1)));
        if (sizeId > 1) r.se();
        for (let i = 0; i < coefNum; i++) r.se();
      }
    }
  }
}

/** Parses an SPS NAL unit (with its 2-byte header) far enough to reach the VUI colour description. */
export function parseSps(nal: Uint8Array): SpsInfo {
  const r = new BitReader(unescapeRbsp(nal));
  r.skip(16); // NAL header
  r.skip(4); // sps_video_parameter_set_id
  const maxSubLayersMinus1 = r.u(3);
  r.skip(1);
  skipProfileTierLevel(r, maxSubLayersMinus1);
  r.ue(); // sps_seq_parameter_set_id
  const chromaFormatIdc = r.ue();
  if (chromaFormatIdc === 3) r.skip(1);
  let width = r.ue();
  let height = r.ue();
  if (r.u(1)) {
    const sub = chromaFormatIdc === 1 ? [2, 2] : chromaFormatIdc === 2 ? [2, 1] : [1, 1];
    const l = r.ue(), rt = r.ue(), t = r.ue(), b = r.ue();
    width -= sub[0] * (l + rt);
    height -= sub[1] * (t + b);
  }
  const bitDepthLuma = r.ue() + 8;
  r.ue(); // bit_depth_chroma_minus8
  const log2MaxPocLsb = r.ue() + 4;
  const subLayerOrderingInfo = r.u(1);
  let maxNumReorderPics = 0;
  for (let i = subLayerOrderingInfo ? 0 : maxSubLayersMinus1; i <= maxSubLayersMinus1; i++) {
    r.ue();
    maxNumReorderPics = r.ue(); // keep the value for the highest sub-layer
    r.ue();
  }
  r.ue(); r.ue(); r.ue(); r.ue(); r.ue(); r.ue(); // block sizes and transform depths
  if (r.u(1) && r.u(1)) skipScalingListData(r);
  r.skip(2); // amp_enabled_flag, sample_adaptive_offset_enabled_flag
  if (r.u(1)) {
    r.skip(8);
    r.ue();
    r.ue();
    r.skip(1);
  }
  const numStRps = r.ue();
  const numDeltaPocs: number[] = [];
  for (let i = 0; i < numStRps; i++) {
    let inter = 0;
    if (i !== 0) inter = r.u(1);
    if (inter) {
      r.skip(1); // delta_rps_sign
      r.ue(); // abs_delta_rps_minus1
      const ref = numDeltaPocs[i - 1];
      let k = 0;
      for (let j = 0; j <= ref; j++) {
        const used = r.u(1);
        const useDelta = used ? 1 : r.u(1);
        if (used || useDelta) k++;
      }
      numDeltaPocs.push(k);
    } else {
      const neg = r.ue();
      const pos = r.ue();
      for (let j = 0; j < neg + pos; j++) {
        r.ue();
        r.skip(1);
      }
      numDeltaPocs.push(neg + pos);
    }
  }
  if (r.u(1)) {
    const n = r.ue();
    for (let i = 0; i < n; i++) {
      r.skip(log2MaxPocLsb);
      r.skip(1);
    }
  }
  r.skip(2); // sps_temporal_mvp_enabled_flag, strong_intra_smoothing_enabled_flag
  const info: SpsInfo = { width, height, bitDepthLuma, maxNumReorderPics };
  if (!r.u(1)) return info; // no VUI
  if (r.u(1)) {
    const idc = r.u(8);
    if (idc === 255) {
      info.sarWidth = r.u(16);
      info.sarHeight = r.u(16);
    }
  }
  if (r.u(1)) r.skip(1); // overscan
  if (r.u(1)) {
    r.skip(3); // video_format
    info.fullRange = r.u(1) === 1;
    if (r.u(1)) {
      info.colourAt = r.at;
      info.colourPrimaries = r.u(8);
      info.transferCharacteristics = r.u(8);
      info.matrixCoeffs = r.u(8);
    }
  }
  return info;
}

// ---------------------------------------------------------------------------------------------
// HDR static metadata from SEI

export interface HdrSei {
  /** mastering_display_colour_volume payload, 24 bytes: same layout as the ISO 'mdcv' box. */
  masteringDisplay?: Uint8Array;
  /** content_light_level_info payload, 4 bytes: same layout as the ISO 'clli' box. */
  contentLightLevel?: Uint8Array;
}

export const NAL = { VPS: 32, SPS: 33, PPS: 34, PREFIX_SEI: 39 } as const;

export function nalType(nal: Uint8Array): number {
  return (nal[0] >> 1) & 0x3f;
}

/**
 * A sample without the parameter sets that the hvcC already has. In an 'hvc1' track they belong only
 * there, but many MKVs repeat them in every keyframe, and the decoder then takes the colour label of
 * those over the init segment's (see plainVideo.ts). One that is different is kept: the picture needs it.
 */
export function withoutRepeatedSets(sample: Uint8Array, known: Uint8Array[], lengthSize = 4): Uint8Array {
  const same = (a: Uint8Array, b: Uint8Array) => a.length === b.length && a.every((x, i) => x === b[i]);
  const keep: Uint8Array[] = [];
  let dropped = 0;
  let from = 0;
  for (let p = 0; p + lengthSize <= sample.length; ) {
    let len = 0;
    for (let i = 0; i < lengthSize; i++) len = len * 256 + sample[p + i];
    const end = p + lengthSize + len;
    if (len === 0 || end > sample.length) return sample; // not what it should be: leave it alone
    const nal = sample.subarray(p + lengthSize, end);
    const type = nalType(nal);
    if (type >= NAL.VPS && type <= NAL.PPS && known.some((k) => same(k, nal))) {
      if (p > from) keep.push(sample.subarray(from, p));
      from = end;
      dropped += end - p;
    }
    p = end;
  }
  if (!dropped) return sample;
  if (from < sample.length) keep.push(sample.subarray(from));
  const out = new Uint8Array(sample.length - dropped);
  let at = 0;
  for (const part of keep) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}

/** Splits a length-prefixed sample into NAL units. */
export function splitLengthPrefixed(sample: Uint8Array, lengthSize = 4): Uint8Array[] {
  const out: Uint8Array[] = [];
  let p = 0;
  while (p + lengthSize <= sample.length) {
    let len = 0;
    for (let i = 0; i < lengthSize; i++) len = len * 256 + sample[p + i];
    p += lengthSize;
    if (len === 0 || p + len > sample.length) break;
    out.push(sample.subarray(p, p + len));
    p += len;
  }
  return out;
}

export function parseHdrSei(nals: Uint8Array[], into: HdrSei = {}): HdrSei {
  for (const nal of nals) {
    if (nalType(nal) !== NAL.PREFIX_SEI) continue;
    const rbsp = unescapeRbsp(nal);
    let p = 2;
    while (p < rbsp.length && rbsp[p] !== 0x80) {
      let type = 0;
      while (rbsp[p] === 0xff) { type += 255; p++; }
      type += rbsp[p++];
      let size = 0;
      while (rbsp[p] === 0xff) { size += 255; p++; }
      size += rbsp[p++];
      if (p + size > rbsp.length) break;
      if (type === 137 && size >= 24 && !into.masteringDisplay) into.masteringDisplay = rbsp.slice(p, p + 24);
      if (type === 144 && size >= 4 && !into.contentLightLevel) into.contentLightLevel = rbsp.slice(p, p + 4);
      p += size;
    }
  }
  return into;
}

/** Human-readable mastering display values (chromaticity in 0.00002 units, luminance in 0.0001 cd/m2). */
export function describeMastering(m: Uint8Array): Record<string, number> {
  const dv = new DataView(m.buffer, m.byteOffset, m.byteLength);
  const c = (i: number) => +(dv.getUint16(i) * 0.00002).toFixed(4);
  return {
    gx: c(0), gy: c(2), bx: c(4), by: c(6), rx: c(8), ry: c(10), wx: c(12), wy: c(14),
    maxLuminance: dv.getUint32(16) / 10000,
    minLuminance: dv.getUint32(20) / 10000,
  };
}
