// Names and notes come from links, storage and the other laptop: they are cut and cleaned on the way in.

export const MAX_NAME = 40;
export const MAX_NOTE = 120;

/** Control characters, bidirectional overrides, line separators and broken encoding are dropped. */
const UNWANTED = /[\p{Cc}\u061c\u200e\u200f\u2028\u2029\u202a-\u202e\u2066-\u2069\ufeff\ufffd\p{Cs}]/gu;

export function cleanText(value: unknown, max: number): string {
  if (typeof value !== 'string') return '';
  // By code points, so a character is never cut in half.
  return [...value.slice(0, max * 4).replace(UNWANTED, '').trim()].slice(0, max).join('').trim();
}
