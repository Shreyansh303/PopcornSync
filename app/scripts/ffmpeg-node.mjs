// Loads the single-thread @ffmpeg/core build in Node for measurements.
// The core is built for a Web Worker, so this shims the few worker globals it touches
// (self, FileReaderSync) and backs WORKERFS "File" objects with fs.readSync on byte ranges.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { pathToFileURL } from 'node:url';

const require = createRequire(import.meta.url);
// require.resolve('@ffmpeg/core') gives dist/umd/ffmpeg-core.js; the package root is two levels up.
const coreDir = path.resolve(path.dirname(require.resolve('@ffmpeg/core')), '..', '..');

export const readStats = { calls: 0, bytes: 0, maxPos: 0 };

class NodeFileSlice {
  constructor(fd, start, end) { this.fd = fd; this.start = start; this.end = end; this.size = Math.max(0, end - start); }
}

export class NodeFile {
  constructor(filePath, name) {
    this.fd = fs.openSync(filePath, 'r');
    this.size = fs.fstatSync(this.fd).size;
    this.name = name;
    this.lastModifiedDate = new Date();
  }
  slice(start, end) { return new NodeFileSlice(this.fd, start, Math.min(end ?? this.size, this.size)); }
}

globalThis.self = globalThis;
globalThis.self.location = { href: pathToFileURL(path.join(coreDir, 'dist/esm/ffmpeg-core.js')).href };
globalThis.FileReaderSync = class {
  readAsArrayBuffer(slice) {
    const buf = Buffer.alloc(slice.size);
    const n = fs.readSync(slice.fd, buf, 0, slice.size, slice.start);
    readStats.calls++; readStats.bytes += n; readStats.maxPos = Math.max(readStats.maxPos, slice.start + n);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + n);
  }
};

export async function loadCore({ log = false } = {}) {
  const { default: createFFmpegCore } = await import(pathToFileURL(path.join(coreDir, 'dist/esm/ffmpeg-core.js')).href);
  const wasmBinary = fs.readFileSync(path.join(coreDir, 'dist/esm/ffmpeg-core.wasm'));
  const t0 = performance.now();
  const core = await createFFmpegCore({ wasmBinary });
  const lines = [];
  core.setLogger(({ message }) => { lines.push(message); if (log) console.log(message); });
  return { core, lines, loadMs: performance.now() - t0 };
}
