// From HDR10 values (PQ, SMPTE ST 2084) to an ordinary screen.
//
// What Chrome does by itself is right on paper and useless for a dark scene: it puts white at 203 nits
// and encodes with the sRGB curve, so 0.05 nits, the middle of a night scene mastered for a TV in a dark
// room, becomes 1 of 255. Players made for movies use the same white but the curve that ordinary movies
// are made with (gamma 2.4, ITU-R BT.1886), which gives the shadows more steps, and roll the highlights
// off instead of cutting them (ITU-R BT.2390). So does this, and it gives the shadows one thing more: in
// a movie's ordinary version white is at 100 nits, so the same dark corner is twice as bright next to white.
// Dark parts get that, bright ones keep the white above. hdrPicture.ts does the same in a shader.

const M1 = 2610 / 16384;
const M2 = (2523 / 4096) * 128;
const C1 = 3424 / 4096;
const C2 = (2413 / 4096) * 32;
const C3 = (2392 / 4096) * 32;

/** The brightness that becomes white (ITU-R BT.2408). */
export const WHITE_NITS = 203;
/** The curve ordinary movies are made with. */
export const GAMMA = 2.4;
/** How much brighter the darkest parts get: white at 100 nits instead of 203. */
export const LIFT = WHITE_NITS / 100;
/** Where half of that is left (nits). */
export const LIFT_HALF = 8;
/** The brightest a movie gets, when it does not say. */
export const USUAL_PEAK = 1000;

export function toNits(code: number): number {
  const p = Math.max(0, code) ** (1 / M2);
  return 10_000 * (Math.max(0, p - C1) / (C2 - C3 * p)) ** (1 / M1);
}

export function toCode(nits: number): number {
  const y = (Math.max(0, nits) / 10_000) ** M1;
  return ((C1 + C2 * y) / (1 + C3 * y)) ** M2;
}

/** BT.2390: brightness stays as it is up to the knee; from there the movie's peak is brought to white. Codes in and out. */
export function rollOff(code: number, peakCode: number): number {
  const white = toCode(WHITE_NITS) / peakCode;
  if (white >= 1) return code;
  const knee = 1.5 * white - 0.5;
  const x = Math.min(1, code / peakCode);
  if (x <= knee) return code;
  const t = (x - knee) / (1 - knee);
  const y = (2 * t ** 3 - 3 * t ** 2 + 1) * knee + (t ** 3 - 2 * t ** 2 + t) * (1 - knee) + (3 * t ** 2 - 2 * t ** 3) * white;
  return y * peakCode;
}

/** The shadows' share of the lift; nits in and out. */
export const lift = (nits: number): number => nits * (1 + (LIFT - 1) / (1 + nits / LIFT_HALF));

/** A grey PQ value (0-1) on the screen (0-1). */
export const greyOnScreen = (code: number, peakNits = USUAL_PEAK): number => Math.min(1, toNits(rollOff(toCode(lift(toNits(code))), toCode(lift(peakNits)))) / WHITE_NITS) ** (1 / GAMMA);

/** From light in BT.2020 to light in the page's colours; rows. */
export const TO_SRGB = [1.66049, -0.58764, -0.07285, -0.12455, 1.1329, -0.00835, -0.01815, -0.10058, 1.11873];
export const TO_P3 = [1.34358, -0.28218, -0.0614, -0.0653, 1.07579, -0.01049, 0.00282, -0.0196, 1.01678];

/**
 * How bright this movie gets, from its init segment: MaxCLL ('clli'), else the mastering screen's peak
 * ('mdcv'), else the usual one. Never below white (nothing to roll off then).
 */
export function peakOf(init: Uint8Array): number {
  const find = (type: string) => {
    for (let i = 4; i + 28 <= init.length; i++) if ([...type].every((c, k) => init[i + k] === c.charCodeAt(0))) return i + 4;
    return -1;
  };
  const clli = find('clli');
  const maxCll = clli < 0 ? 0 : (init[clli] << 8) | init[clli + 1];
  const mdcv = find('mdcv'); // three primaries and white (16 bytes), then the peak in 0.0001 nits
  const screen = mdcv < 0 ? 0 : (((init[mdcv + 16] << 24) | (init[mdcv + 17] << 16) | (init[mdcv + 18] << 8) | init[mdcv + 19]) >>> 0) / 10_000;
  const peak = maxCll || screen || USUAL_PEAK;
  return Math.min(10_000, Math.max(WHITE_NITS, peak));
}

/** The shader's side of the numbers above. */
export const TONE_GLSL = `
const float M1 = ${M1}, M2 = ${M2}, C1 = ${C1}, C2 = ${C2}, C3 = ${C3};
vec3 toNits(vec3 code) { vec3 p = pow(max(code, 0.0), vec3(1.0 / M2)); return pow(max(p - C1, 0.0) / (C2 - C3 * p), vec3(1.0 / M1)) * 10000.0; }
float toCode(float nits) { float y = pow(nits / 10000.0, M1); return pow((C1 + C2 * y) / (1.0 + C3 * y), M2); }
float lift(float nits) { return nits * (1.0 + ${(LIFT - 1).toFixed(4)} / (1.0 + nits / ${LIFT_HALF.toFixed(1)})); }
float rollOff(float code, float peak, float white) {
  if (white >= 1.0) return code;
  float knee = 1.5 * white - 0.5, x = min(1.0, code / peak);
  if (x <= knee) return code;
  float t = (x - knee) / (1.0 - knee), t2 = t * t, t3 = t2 * t;
  return ((2.0 * t3 - 3.0 * t2 + 1.0) * knee + (t3 - 2.0 * t2 + t) * (1.0 - knee) + (3.0 * t2 - 2.0 * t3) * white) * peak;
}`;
