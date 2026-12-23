// A tiny Matroska file around some audio frames, so that ffmpeg gets every kind of sound the same way:
// AC-3, DTS, TrueHD, AAC, Opus, FLAC, MP3, PCM ... with its codec data and exact times. One block per
// cluster, in microseconds: the block's own time field is too short for them.
export interface AudioFormat {
  /** As Matroska calls it: A_EAC3, A_AAC, A_OPUS ... */
  codecId: string;
  codecPrivate?: Uint8Array;
  sampleRate: number;
  channels: number;
  bitDepth?: number;
}

export interface TimedAudio {
  /** Seconds from the start of the little file, never negative. */
  at: number;
  data: Uint8Array;
}

const TICK_NS = 1000;

function idBytes(id: number): number[] {
  const out: number[] = [];
  for (let v = id; v > 0; v = Math.floor(v / 256)) out.unshift(v & 255);
  return out;
}

/** A size in 8 bytes, or shorter where that is enough. */
function sizeBytes(n: number): number[] {
  if (n < 0x7f) return [0x80 | n];
  return [0x08, (n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];
}

function el(id: number, ...parts: Uint8Array[]): Uint8Array<ArrayBuffer> {
  const n = parts.reduce((a, p) => a + p.length, 0);
  const head = [...idBytes(id), ...sizeBytes(n)];
  const out = new Uint8Array(head.length + n);
  out.set(head);
  let at = head.length;
  for (const p of parts) {
    out.set(p, at);
    at += p.length;
  }
  return out;
}

const uint = (id: number, v: number) => el(id, Uint8Array.from(v ? idBytes(v) : [0]));
const text = (id: number, s: string) => el(id, new TextEncoder().encode(s));
function float(id: number, v: number): Uint8Array {
  const b = new Uint8Array(8);
  new DataView(b.buffer).setFloat64(0, v);
  return el(id, b);
}

/** Opus says how much to leave out at the start of a movie; in the middle of one there is nothing to leave out. */
function privateOf(f: AudioFormat): Uint8Array | undefined {
  if (f.codecId !== 'A_OPUS' || !f.codecPrivate || f.codecPrivate.length < 12) return f.codecPrivate;
  const p = f.codecPrivate.slice();
  p[10] = p[11] = 0;
  return p;
}

export function wrapAudio(f: AudioFormat, frames: readonly TimedAudio[]): Uint8Array<ArrayBuffer> {
  const priv = privateOf(f);
  const header = el(0x1a45dfa3, uint(0x4286, 1), uint(0x42f7, 1), uint(0x42f2, 4), uint(0x42f3, 8), text(0x4282, 'matroska'), uint(0x4287, 4), uint(0x4285, 2));
  const info = el(0x1549a966, uint(0x2ad7b1, TICK_NS), text(0x4d80, 'p'), text(0x5741, 'p'));
  const audio = el(0xe1, float(0xb5, f.sampleRate), uint(0x9f, f.channels), ...(f.bitDepth ? [uint(0x6264, f.bitDepth)] : []));
  const track = el(0xae, uint(0xd7, 1), uint(0x73c5, 1), uint(0x83, 2), text(0x86, f.codecId), ...(priv?.length ? [el(0x63a2, priv)] : []), audio);
  const clusters = frames.map((x) => el(0x1f43b675, uint(0xe7, Math.max(0, Math.round(x.at * (1e9 / TICK_NS)))), el(0xa3, Uint8Array.of(0x81, 0, 0, 0x80), x.data)));
  return new Uint8Array([header, el(0x18538067, info, el(0x1654ae6b, track), ...clusters)].reduce<Uint8Array>((a, b) => {
    const out = new Uint8Array(a.length + b.length);
    out.set(a);
    out.set(b, a.length);
    return out;
  }, new Uint8Array(0)));
}
