// The subtitle blocks of a Matroska file: by its index where it lists them, else by walking through it.
import type { ByteSource } from './byteSource.ts';
import type { TextFrame } from './container.ts';
import { ID, children, readElementHeader, readUint, readVint } from './ebml.ts';
import type { CuePoint, MkvInfo } from './mkv.ts';

const BLOCK_DURATION = 0x9b;
const AT_ONCE = 24;
const PEEK = 2048;
const CHUNK = 4 * 1024 * 1024;

const own = (info: MkvInfo, track: number): CuePoint[] => info.cues.filter((c) => c.track === track);

export const isIndexed = (info: MkvInfo, track: number): boolean => {
  const cues = own(info, track);
  return cues.length > 0 && cues.every((c) => c.relativePos !== undefined);
};

/** A SimpleBlock or BlockGroup at `h` of `buf`, if it is the track's. `cluster`: its cluster's time. */
function blockOf(buf: Uint8Array, h: { id: number; dataStart: number; size: number }, track: number, cluster: number): TextFrame | null {
  let [from, to] = [h.dataStart, h.dataStart + h.size];
  let duration: number | null = null;
  if (h.id === ID.BlockGroup) {
    let found = false;
    for (const c of children(buf, from, to)) {
      if (c.id === ID.Block) {
        [from, to] = [c.dataStart, c.dataStart + c.size];
        found = true;
      } else if (c.id === BLOCK_DURATION) duration = readUint(buf, c.dataStart, c.size);
    }
    if (!found) return null;
  } else if (h.id !== ID.SimpleBlock) return null;
  const n = readVint(buf, from);
  if (!n || n.value !== track || from + n.length + 3 > to) return null;
  const at = from + n.length;
  const time = cluster + (((buf[at]! << 24) >> 16) | buf[at + 1]!);
  return { time, end: duration === null ? null : time + duration, data: buf.slice(at + 3, to) };
}

export async function readText(src: ByteSource, info: MkvInfo, track: number, progress: (done: number) => void, signal: AbortSignal): Promise<TextFrame[]> {
  return isIndexed(info, track) ? byIndex(src, info, track, progress, signal) : walk(src, info, track, progress, signal);
}

async function byIndex(src: ByteSource, info: MkvInfo, track: number, progress: (done: number) => void, signal: AbortSignal): Promise<TextFrame[]> {
  const cues = own(info, track);
  const clusters = new Map<number, Promise<{ data: number; time: number }>>();
  const clusterAt = (pos: number) => {
    let c = clusters.get(pos);
    if (!c) {
      clusters.set(pos, (c = src.read(pos, 256).then((b) => {
        const h = readElementHeader(b, 0);
        if (!h || h.id !== ID.Cluster) throw new Error('the index points to the wrong place');
        for (let p = h.dataStart; p < b.length; ) {
          const e = readElementHeader(b, p);
          if (!e || e.size < 0) break;
          if (e.id === ID.Timestamp) return { data: pos + h.dataStart, time: readUint(b, e.dataStart, e.size) };
          p = e.dataStart + e.size;
        }
        throw new Error('a cluster without a time');
      })));
    }
    return c;
  };
  const found = new Map<number, TextFrame>();
  let next = 0;
  const worker = async () => {
    while (next < cues.length) {
      signal.throwIfAborted();
      const cue = cues[next++]!;
      const cluster = await clusterAt(cue.clusterPos);
      let at = cluster.data + cue.relativePos!;
      let buf = await src.read(at, PEEK);
      // Lines at the same moment may share one entry of the index: they are stored one after the other.
      for (let p = 0; ; ) {
        const h = readElementHeader(buf, p);
        if (!h || h.size < 0 || h.size > CHUNK) break;
        if (h.dataStart + h.size > buf.length) {
          if (p > 0) break;
          buf = await src.read(at, h.dataStart + h.size);
          if (h.dataStart + h.size > buf.length) break;
        }
        const f = blockOf(buf, h, track, cluster.time);
        if (!f) break;
        found.set(at + p, f);
        p = h.dataStart + h.size;
      }
      progress(next / cues.length);
    }
  };
  await Promise.all(Array.from({ length: AT_ONCE }, worker));
  return [...found].sort((a, b) => a[0] - b[0]).map(([, f]) => f);
}

async function walk(src: ByteSource, info: MkvInfo, track: number, progress: (done: number) => void, signal: AbortSignal): Promise<TextFrame[]> {
  const out: TextFrame[] = [];
  const { firstClusterPos: from, clustersEnd: end } = info;
  let buf = new Uint8Array(0);
  let at = 0;
  const peek = async (pos: number, n: number) => {
    if (pos < at || pos + n > at + buf.length) {
      signal.throwIfAborted();
      buf = await src.read(pos, Math.min(Math.max(CHUNK, n), end - pos));
      at = pos;
      progress((pos - from) / (end - from));
    }
    return buf.subarray(pos - at, pos - at + n);
  };
  let cluster = 0;
  for (let pos = from; pos >= 0 && pos < end; ) {
    const h = readElementHeader(await peek(pos, 16), 0);
    if (!h) break;
    const data = pos + h.dataStart;
    if (h.id === ID.Cluster) {
      pos = data; // into it
      continue;
    }
    if (h.size < 0 || data + h.size > end) break;
    if (h.id === ID.Timestamp) cluster = readUint(await peek(data, h.size), 0, h.size);
    else if (h.id === ID.BlockGroup || h.id === ID.SimpleBlock) {
      const start = await peek(data, Math.min(32, h.size));
      // Whose it is: looked at before a whole picture is read for nothing.
      const block = h.id === ID.SimpleBlock ? { dataStart: 0 } : [...headers(start)].find((c) => c.id === ID.Block);
      const n = block && readVint(start, block.dataStart);
      if (!n || n.value === track) {
        const f = blockOf(await peek(data, h.size), { id: h.id, dataStart: 0, size: h.size }, track, cluster);
        if (f) out.push(f);
      }
    }
    pos = data + h.size;
  }
  return out;
}

/** The headers of the elements that begin in `b`, also of one that goes on past its end. */
function* headers(b: Uint8Array) {
  for (let p = 0; p < b.length; ) {
    const h = readElementHeader(b, p);
    if (!h || h.size < 0) return;
    yield h;
    p = h.dataStart + h.size;
  }
}
