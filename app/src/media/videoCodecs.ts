// What Chrome has to be told about a video besides its frames: the codec string, the sample entry of the
// MP4 it is put into, its size, colours, and how far frames are stored out of order. HEVC is in hevc.ts.
import { BitReader, unescapeRbsp } from './hevc.ts';

/** Pictures Chrome can decode, by their Matroska names. */
export const VIDEO_CODECS = ['V_MPEGH/ISO/HEVC', 'V_MPEG4/ISO/AVC', 'V_VP9', 'V_AV1'];

export interface Colour {
  primaries: number;
  transfer: number;
  matrix: number;
  fullRange: boolean;
}

export interface VideoSetup {
  /** The sample entry's name, and the box in it with the codec's own data. */
  entry: 'hvc1' | 'avc1' | 'vp09' | 'av01';
  config: { type: 'hvcC' | 'avcC' | 'vpcC' | 'av1C'; data: Uint8Array };
  codec: string;
  width: number;
  height: number;
  colour?: Colour;
  /** Frames that may be stored before one that is shown earlier. */
  reorder: number;
}

const hex2 = (n: number) => n.toString(16).toUpperCase().padStart(2, '0');
const dec2 = (n: number) => String(n).padStart(2, '0');

// H.264 ------------------------------------------------------------------------------------------

const HIGH_PROFILES = new Set([100, 110, 122, 244, 44, 83, 86, 118, 128, 138, 139, 134, 135]);
/** The decoded picture buffer by level, in macroblocks (Table A-1). */
const MAX_DPB_MBS: Record<number, number> = { 10: 396, 11: 900, 12: 2376, 13: 2376, 20: 2376, 21: 4752, 22: 8100, 30: 8100, 31: 18000, 32: 20480, 40: 32768, 41: 32768, 42: 34816, 50: 110400, 51: 184320, 52: 184320, 60: 696320, 61: 696320, 62: 696320 };

export interface AvcSps {
  width: number;
  height: number;
  bitDepth: number;
  chroma: number;
  reorder: number;
  colour?: Colour;
}

/** An H.264 SPS, with its NAL header byte. */
export function parseAvcSps(nal: Uint8Array): AvcSps {
  const r = new BitReader(unescapeRbsp(nal).subarray(1));
  const profile = r.u(8);
  const constraints = r.u(8);
  const level = r.u(8);
  r.ue();
  let chroma = 1;
  let bitDepth = 8;
  let separate = 0;
  if (HIGH_PROFILES.has(profile)) {
    chroma = r.ue();
    if (chroma === 3) separate = r.u(1);
    bitDepth = 8 + r.ue();
    r.ue();
    r.u(1);
    if (r.u(1)) {
      for (let i = 0; i < (chroma === 3 ? 12 : 8); i++) {
        if (!r.u(1)) continue;
        let last = 8;
        let next = 8;
        for (let j = 0; j < (i < 6 ? 16 : 64); j++) {
          if (next) next = (last + r.se() + 256) % 256;
          last = next || last;
        }
      }
    }
  }
  r.ue(); // log2_max_frame_num
  const pocType = r.ue();
  if (pocType === 0) r.ue();
  else if (pocType === 1) {
    r.u(1);
    r.se();
    r.se();
    const n = r.ue();
    for (let i = 0; i < n; i++) r.se();
  }
  r.ue(); // max_num_ref_frames
  r.u(1);
  const mbWidth = r.ue() + 1;
  const mapHeight = r.ue() + 1;
  const framesOnly = r.u(1);
  if (!framesOnly) r.u(1);
  r.u(1);
  const mbHeight = mapHeight * (2 - framesOnly);
  let width = mbWidth * 16;
  let height = mbHeight * 16;
  if (r.u(1)) {
    const cx = separate || chroma === 0 || chroma === 3 ? 1 : 2;
    const cy = (separate || chroma !== 1 ? 1 : 2) * (2 - framesOnly);
    width -= (r.ue() + r.ue()) * cx;
    height -= (r.ue() + r.ue()) * cy;
  }
  // Nothing said about the order: as many as the level's buffer holds, and none where the profile has none.
  const intraOnly = (profile === 44 || profile === 110 || profile === 122 || profile === 244) && (constraints & 0x10) !== 0;
  let reorder = pocType === 2 || profile === 66 || intraOnly ? 0 : Math.min(16, Math.floor((MAX_DPB_MBS[level] ?? 32768) / (mbWidth * mbHeight)));
  let colour: Colour | undefined;
  if (r.u(1)) {
    try {
      if (r.u(1) && r.u(8) === 255) r.skip(32);
      if (r.u(1)) r.u(1);
      if (r.u(1)) {
        r.u(3);
        const fullRange = r.u(1) === 1;
        if (r.u(1)) colour = { primaries: r.u(8), transfer: r.u(8), matrix: r.u(8), fullRange };
      }
      if (r.u(1)) {
        r.ue();
        r.ue();
      }
      if (r.u(1)) r.skip(65);
      const hrd = () => {
        const n = r.ue() + 1;
        r.skip(8);
        for (let i = 0; i < n; i++) {
          r.ue();
          r.ue();
          r.u(1);
        }
        r.skip(20);
      };
      const nalHrd = r.u(1);
      if (nalHrd) hrd();
      const vclHrd = r.u(1);
      if (vclHrd) hrd();
      if (nalHrd || vclHrd) r.u(1);
      r.u(1);
      if (r.u(1)) {
        r.u(1);
        r.ue();
        r.ue();
        r.ue();
        r.ue();
        reorder = Math.min(16, r.ue());
      }
    } catch {
      // Cut short: what was read so far stands.
    }
  }
  return { width, height, bitDepth, chroma, reorder, colour };
}

/** `config` is an avcC box's content, as MKV and MP4 both carry it. */
export function avcSetup(config: Uint8Array): VideoSetup {
  if (config.length < 8 || config[0] !== 1) throw new Error('H.264 without a usable avcC.');
  const len = (config[6] << 8) | config[7];
  if (!(config[5] & 31) || 8 + len > config.length) throw new Error('H.264 without an SPS.');
  const sps = parseAvcSps(config.subarray(8, 8 + len));
  return { entry: 'avc1', config: { type: 'avcC', data: config }, codec: `avc1.${hex2(config[1])}${hex2(config[2])}${hex2(config[3])}`, width: sps.width, height: sps.height, colour: sps.colour, reorder: sps.reorder };
}

/** The NAL units of a frame stored with start codes between them (Annex B). */
export function splitStartCodes(b: Uint8Array): Uint8Array[] {
  const out: Uint8Array[] = [];
  let from = -1;
  for (let i = 0; i + 2 < b.length; i++) {
    if (b[i] || b[i + 1] || b[i + 2] !== 1) continue;
    if (from >= 0) out.push(b.subarray(from, i));
    from = i + 3;
    i += 2;
  }
  if (from >= 0) out.push(b.subarray(from));
  // Zeros at the end belong to the next start code.
  return out.map((n) => {
    let end = n.length;
    while (end && !n[end - 1]) end--;
    return n.subarray(0, end);
  }).filter((n) => n.length);
}

/** The same frame the way MP4 has it: each unit with its length in front. */
export function withLengths(frame: Uint8Array): Uint8Array<ArrayBuffer> {
  const units = splitStartCodes(frame);
  const out = new Uint8Array(units.reduce((n, u) => n + 4 + u.length, 0));
  let at = 0;
  for (const u of units) {
    new DataView(out.buffer).setUint32(at, u.length);
    out.set(u, at + 4);
    at += 4 + u.length;
  }
  return out;
}

/** An avcC from the parameter sets in a keyframe with start codes, or null. */
export function avcConfigFrom(frame: Uint8Array): Uint8Array | null {
  const units = splitStartCodes(frame);
  const sps = units.find((u) => (u[0] & 31) === 7);
  const pps = units.filter((u) => (u[0] & 31) === 8);
  if (!sps || !pps.length) return null;
  const len = (u: Uint8Array) => [u.length >> 8, u.length & 255, ...u];
  return Uint8Array.from([1, sps[1], sps[2], sps[3], 0xff, 0xe1, ...len(sps), pps.length, ...pps.flatMap(len)]);
}

// VP9 --------------------------------------------------------------------------------------------

/** VP9 needs no data of its own, so it is read off the first keyframe. */
export function vp9Setup(frame: Uint8Array, size: { width: number; height: number }, frameRate: number, colour?: Colour): VideoSetup {
  const r = new BitReader(frame);
  if (r.u(2) !== 2) throw new Error('Not a VP9 frame.');
  const low = r.u(1);
  const profile = low + 2 * r.u(1);
  if (profile === 3) r.u(1);
  if (r.u(1) || r.u(1)) throw new Error('The first VP9 frame is not a keyframe.');
  r.u(2);
  if (r.u(24) !== 0x498342) throw new Error('Not a VP9 keyframe.');
  const bitDepth = profile >= 2 ? (r.u(1) ? 12 : 10) : 8;
  const space = r.u(3);
  let fullRange = false;
  let sub = 1; // 4:2:0
  if (space !== 7) {
    fullRange = r.u(1) === 1;
    if (profile & 1) sub = r.u(1) ? (r.u(1) ? 1 : 2) : 3;
  } else {
    fullRange = true;
    sub = 3;
  }
  // [primaries, transfer, matrix] for VP9's own colour spaces: 601, 709, 170M, 240M, 2020.
  const known: Record<number, [number, number, number]> = { 1: [6, 6, 6], 2: [1, 1, 1], 3: [6, 6, 6], 4: [7, 7, 7], 5: [9, 14, 9], 7: [1, 13, 0] };
  const own = known[space];
  const c = colour ?? (own ? { primaries: own[0], transfer: own[1], matrix: own[2], fullRange } : undefined);
  const rate = size.width * size.height * frameRate;
  const level = ([[829440, 10], [2764800, 11], [4608000, 20], [9216000, 21], [20736000, 30], [36864000, 31], [83558400, 40], [160432128, 41], [311951360, 50], [588251136, 51], [1176502272, 52]] as const).find(([max]) => rate <= max)?.[1] ?? 60;
  const data = Uint8Array.of(1, 0, 0, 0, profile, level, (bitDepth << 4) | (sub << 1) | (fullRange ? 1 : 0), c?.primaries ?? 2, c?.transfer ?? 2, c?.matrix ?? 2, 0, 0);
  return { entry: 'vp09', config: { type: 'vpcC', data }, codec: `vp09.${dec2(profile)}.${level}.${dec2(bitDepth)}`, ...size, colour: c, reorder: 0 };
}

// AV1 --------------------------------------------------------------------------------------------

/** `config` is an av1C box's content, as MKV and MP4 both carry it. */
export function av1Setup(config: Uint8Array, size: { width: number; height: number }, colour?: Colour): VideoSetup {
  if (config.length < 4 || config[0] !== 0x81) throw new Error('AV1 without a usable av1C.');
  const profile = config[1] >> 5;
  const level = config[1] & 31;
  const tier = config[2] >> 7;
  const high = (config[2] >> 6) & 1;
  const twelve = (config[2] >> 5) & 1;
  const bitDepth = high ? (profile === 2 && twelve ? 12 : 10) : 8;
  return { entry: 'av01', config: { type: 'av1C', data: config }, codec: `av01.${profile}.${dec2(level)}${tier ? 'H' : 'M'}.${dec2(bitDepth)}`, ...size, colour, reorder: 0 };
}
