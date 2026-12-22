// From HDR10 values (PQ, SMPTE ST 2084) to an ordinary screen.
//
// What Chrome does by itself is right on paper and useless for a dark scene: it puts white at 203 nits
// and encodes with the sRGB curve, so 0.05 nits, the middle of a night scene mastered for a TV in a dark
// room, becomes 1 of 255. This is what VLC does instead (checked against its picture of the same frame):
// John Hable's filmic curve with 100 nits as 1, and gamma 2.2. Shadows keep their steps, the middle stays
// about where Chrome has it, highlights are rolled off softly. hdrPicture.ts does the same in a shader.

const M1 = 2610 / 16384;
const M2 = (2523 / 4096) * 128;
const C1 = 3424 / 4096;
const C2 = (2413 / 4096) * 32;
const C3 = (2392 / 4096) * 32;

/** The brightness that goes into the curve as 1. */
export const UNIT_NITS = 100;
/** What comes out as white, in that unit. */
export const WHITE = 11.2;
export const GAMMA = 2.2;

export function toNits(code: number): number {
  const p = Math.max(0, code) ** (1 / M2);
  return 10_000 * (Math.max(0, p - C1) / (C2 - C3 * p)) ** (1 / M1);
}

export function toCode(nits: number): number {
  const y = (Math.max(0, nits) / 10_000) ** M1;
  return ((C1 + C2 * y) / (1 + C3 * y)) ** M2;
}

/** Hable's curve ("Uncharted 2"): a toe, a straight part, a shoulder. */
export const filmic = (x: number): number => (x * (0.15 * x + 0.05) + 0.004) / (x * (0.15 * x + 0.5) + 0.06) - 0.02 / 0.3;

/** A grey PQ value (0-1) on the screen (0-1). */
export const greyOnScreen = (code: number): number => Math.min(1, Math.max(0, filmic(toNits(code) / UNIT_NITS) / filmic(WHITE))) ** (1 / GAMMA);

/** From light in BT.2020 to light in the page's colours; rows. */
export const TO_SRGB = [1.66049, -0.58764, -0.07285, -0.12455, 1.1329, -0.00835, -0.01815, -0.10058, 1.11873];
export const TO_P3 = [1.34358, -0.28218, -0.0614, -0.0653, 1.07579, -0.01049, 0.00282, -0.0196, 1.01678];

/** The shader's side of the numbers above. */
export const TONE_GLSL = `
const float M1 = ${M1}, M2 = ${M2}, C1 = ${C1}, C2 = ${C2}, C3 = ${C3};
vec3 toUnits(vec3 code) { vec3 p = pow(max(code, 0.0), vec3(1.0 / M2)); return pow(max(p - C1, 0.0) / (C2 - C3 * p), vec3(1.0 / M1)) * ${(10_000 / UNIT_NITS).toFixed(1)}; }
vec3 filmic(vec3 x) { return ((x * (0.15 * x + 0.05) + 0.004) / (x * (0.15 * x + 0.5) + 0.06) - 0.02 / 0.3) * ${(1 / filmic(WHITE)).toFixed(6)}; }`;
