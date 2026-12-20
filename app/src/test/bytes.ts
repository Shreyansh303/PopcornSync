/** -1 when equal, else the first differing offset (the shorter length when one is a prefix). Fast enough for ~10 MB windows, unlike toEqual. */
export function firstDifference(a: Uint8Array, b: Uint8Array): number {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) if (a[i] !== b[i]) return i;
  return a.length === b.length ? -1 : n;
}
