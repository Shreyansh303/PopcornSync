// An HDR10 video's init segment with another colour label: "ordinary sRGB" instead of "BT.2020, PQ".
// Chrome converts a PQ video to an ordinary screen exactly as the numbers say (203 nits is white), and
// a night scene mastered for a TV in a dark room (half the picture under 0.05 nits) comes out as
// 0 or 1 of 255, black. With this label Chrome leaves the numbers alone, and the page does the
// conversion itself (hdrPicture.ts). The picture data is not touched.
import { listBoxes } from './mp4.ts';
import { escapeRbsp, NAL, parseSps, unescapeRbsp } from './hevc.ts';

/** BT.709 primaries, sRGB transfer: what the page's own pixels are, so nothing is converted. */
const PRIMARIES = 1;
const TRANSFER = 13;

const name = (b: Uint8Array, at: number) => String.fromCharCode(b[at], b[at + 1], b[at + 2], b[at + 3]);
const u32 = (b: Uint8Array, at: number) => ((b[at] << 24) | (b[at + 1] << 16) | (b[at + 2] << 8) | b[at + 3]) >>> 0;
const u16 = (b: Uint8Array, at: number) => (b[at] << 8) | b[at + 1];

function concat(parts: Uint8Array[]): Uint8Array {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0));
  let at = 0;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

function boxOf(type: string, body: Uint8Array): Uint8Array {
  const n = body.length + 8;
  return concat([Uint8Array.of(n >>> 24, n >>> 16, n >>> 8, n, ...[...type].map((c) => c.charCodeAt(0))), body]);
}

/** The SPS with the plain label; as it was when it carries none. */
export function plainSps(nal: Uint8Array): Uint8Array {
  const at = parseSps(nal).colourAt;
  if (at === undefined) return nal;
  const bits = unescapeRbsp(nal).slice();
  [PRIMARIES, TRANSFER].forEach((value, i) => {
    for (let k = 0; k < 8; k++) {
      const bit = at + i * 8 + k;
      const mask = 0x80 >> (bit & 7);
      if ((value >> (7 - k)) & 1) bits[bit >> 3] |= mask;
      else bits[bit >> 3] &= ~mask;
    }
  });
  return escapeRbsp(bits);
}

function plainHvcC(b: Uint8Array): Uint8Array {
  const parts = [b.subarray(0, 23)];
  let p = 23;
  for (let i = 0; i < b[22]; i++) {
    const type = b[p] & 0x3f;
    const n = u16(b, p + 1);
    parts.push(b.subarray(p, p + 3));
    p += 3;
    for (let j = 0; j < n; j++) {
      const len = u16(b, p);
      const nal = b.subarray(p + 2, p + 2 + len);
      const out = type === NAL.SPS ? plainSps(nal) : nal;
      parts.push(Uint8Array.of(out.length >> 8, out.length), out);
      p += 2 + len;
    }
  }
  parts.push(b.subarray(p));
  return concat(parts);
}

/** Boxes with boxes in them on the way to the sample entry, and the bytes before the first one. */
const INSIDE: Record<string, number> = { moov: 0, trak: 0, mdia: 0, minf: 0, stbl: 0, stsd: 8, hvc1: 78, hev1: 78 };

function rewrite(b: Uint8Array): Uint8Array {
  const parts: Uint8Array[] = [];
  for (let p = 0; p + 8 <= b.length; ) {
    const size = u32(b, p);
    if (size < 8 || p + size > b.length) throw new Error('unexpected box size in the init segment');
    const type = name(b, p + 4);
    const body = b.subarray(p + 8, p + size);
    if (type in INSIDE) parts.push(boxOf(type, concat([body.subarray(0, INSIDE[type]), rewrite(body.subarray(INSIDE[type]))])));
    else if (type === 'hvcC') parts.push(boxOf(type, plainHvcC(body)));
    else if (type === 'colr') {
      const c = body.slice(); // 'nclx', primaries, transfer, matrix, range
      c.set([0, PRIMARIES, 0, TRANSFER], 4);
      parts.push(boxOf(type, c));
    } else if (type !== 'mdcv' && type !== 'clli') parts.push(b.subarray(p, p + size)); // the brightness of the mastering screen goes with the PQ label
    p += size;
  }
  return concat(parts);
}

/** The same init segment, labelled as ordinary video. HEVC only: other codecs carry the label in the picture data as well. */
export function plainInit(init: Uint8Array): Uint8Array<ArrayBuffer> {
  if (!listBoxes(init).some((b) => b.type === 'hvcC')) throw new Error('not HEVC');
  return new Uint8Array(rewrite(init));
}
