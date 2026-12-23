import { describe, expect, it } from 'vitest';
import { buildSyntheticMkv, FakeAacEncoder, MemorySource, SYNTH } from '../test/synthMkv.ts';
import { escapeRbsp, NAL, parseHvcC, parseSps, splitLengthPrefixed, unescapeRbsp, withoutRepeatedSets } from './hevc.ts';
import { openMovie, Remuxer } from './pipeline.ts';
import { plainInit, plainSps } from './plainVideo.ts';

const find = (b: Uint8Array, type: string) => {
  for (let i = 0; i + 4 <= b.length; i++) if ([...type].every((c, k) => b[i + k] === c.charCodeAt(0))) return i + 4;
  return -1;
};
/** Every box with its path, checking that the sizes add up. */
function boxes(b: Uint8Array, path = '', from = 0, to = b.length): string[] {
  const inside: Record<string, number> = { moov: 0, trak: 0, mdia: 0, minf: 0, stbl: 0, stsd: 8, hvc1: 78 };
  const out: string[] = [];
  for (let p = from; p < to; ) {
    const size = new DataView(b.buffer, b.byteOffset).getUint32(p);
    const type = String.fromCharCode(...b.subarray(p + 4, p + 8));
    if (size < 8 || p + size > to) throw new Error(`bad size of ${path}/${type}`);
    out.push(`${path}/${type}`);
    if (type in inside) out.push(...boxes(b, `${path}/${type}`, p + 8 + inside[type], p + size));
    p += size;
  }
  return out;
}
const lp = (...nals: Uint8Array[]) => Uint8Array.from(nals.flatMap((n) => [0, 0, n.length >> 8, n.length & 255, ...n]));

async function movie() {
  const src = new MemorySource(buildSyntheticMkv(SYNTH.windows));
  const plan = await openMovie(src);
  const remuxer = new Remuxer(src, plan, new FakeAacEncoder());
  await remuxer.produceWindow(0);
  return { plan, init: remuxer.videoInit() };
}

describe('the plain label', () => {
  it('changes what the SPS says of colour and nothing else', async () => {
    const { plan } = await movie();
    const sps = plan.hvcC!.arrays.find((a) => a.nalType === NAL.SPS)!.nalus[0];
    const before = parseSps(sps);
    const after = parseSps(plainSps(sps));
    expect([before.colourPrimaries, before.transferCharacteristics, before.matrixCoeffs]).toEqual([9, 16, 9]);
    expect(after).toEqual({ ...before, colourPrimaries: 1, transferCharacteristics: 13 });
    const [a, b] = [unescapeRbsp(sps), unescapeRbsp(plainSps(sps))];
    expect(b.length).toBe(a.length);
    expect([...a].filter((x, i) => x !== b[i]).length).toBeLessThanOrEqual(3);
  });

  it('relabels the init segment: colr and SPS, without the mastering screen, every box still whole', async () => {
    const { init } = await movie();
    const plain = plainInit(init);
    expect(boxes(plain)).toEqual(boxes(init).filter((p) => !/mdcv|clli/.test(p)));
    const colr = find(plain, 'colr');
    expect([...plain.subarray(colr, colr + 11)]).toEqual([...'nclx'].map((c) => c.charCodeAt(0)).concat([0, 1, 0, 13, 0, 9, 0]));
    const at = find(plain, 'hvcC');
    const sps = parseHvcC(plain.subarray(at)).arrays.find((a) => a.nalType === NAL.SPS)!.nalus[0];
    expect(parseSps(sps).transferCharacteristics).toBe(13);
    expect(plainInit(plain)).toEqual(plain);
  });

  it('leaves the original as it is: the other laptop gets it', async () => {
    const { init } = await movie();
    const copy = init.slice();
    plainInit(init);
    expect(init).toEqual(copy);
  });

  it('puts emulation prevention back in', () => {
    for (const bytes of [[0, 0, 0], [0, 0, 1, 0, 0, 2], [0, 0, 3, 5], [0, 0, 0, 0, 0, 0, 1], [1, 0, 0, 4]]) {
      const escaped = escapeRbsp(Uint8Array.from(bytes));
      expect([...unescapeRbsp(escaped)]).toEqual(bytes);
      for (let i = 0; i + 2 < escaped.length; i++) expect(escaped[i] === 0 && escaped[i + 1] === 0 && escaped[i + 2] < 3).toBe(false);
    }
  });
});

describe('parameter sets repeated in a keyframe', () => {
  const vps = Uint8Array.of(NAL.VPS << 1, 1, 7), sps = Uint8Array.of(NAL.SPS << 1, 1, 8, 8), pps = Uint8Array.of(NAL.PPS << 1, 1, 9);
  const sei = Uint8Array.of(NAL.PREFIX_SEI << 1, 1, 5), slice = Uint8Array.of(19 << 1, 1, 1, 2, 3, 4);

  it('go, and the rest stays in order', () => {
    const out = withoutRepeatedSets(lp(vps, sps, pps, sei, slice), [vps, sps, pps]);
    expect(splitLengthPrefixed(out)).toEqual([sei, slice]);
    expect(splitLengthPrefixed(withoutRepeatedSets(lp(sei, vps, sps, pps, slice, sps), [vps, sps, pps]))).toEqual([sei, slice]);
  });
  it('stay when they say something new', () => {
    const other = Uint8Array.of(NAL.PPS << 1, 1, 10);
    expect(splitLengthPrefixed(withoutRepeatedSets(lp(vps, sps, other, slice), [vps, sps, pps]))).toEqual([other, slice]);
  });
  it('a sample without any, or one that is not whole, comes back itself', () => {
    const plain = lp(sei, slice);
    expect(withoutRepeatedSets(plain, [vps, sps, pps])).toBe(plain);
    const cut = lp(vps, slice).subarray(0, 12);
    expect(withoutRepeatedSets(cut, [vps, sps, pps])).toBe(cut);
  });
});
