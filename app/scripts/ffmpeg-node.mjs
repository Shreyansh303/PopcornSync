// Loads a single-thread ffmpeg core in Node: the page's own two (converter/), or 'tools', the whole
// @ffmpeg/core, which the site does not use. It makes the checks' films and looks at what came out.
// The cores are built for a Web Worker, so this shims the few worker globals it touches
// (self, FileReaderSync) and backs WORKERFS "File" objects with fs.readSync on byte ranges.
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath, pathToFileURL } from 'node:url';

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
globalThis.FileReaderSync = class {
  readAsArrayBuffer(slice) {
    const buf = Buffer.alloc(slice.size);
    const n = fs.readSync(slice.fd, buf, 0, slice.size, slice.start);
    readStats.calls++; readStats.bytes += n; readStats.maxPos = Math.max(readStats.maxPos, slice.start + n);
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + n);
  }
};

const own = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../converter');
const FILES = { tools: path.join(coreDir, 'dist/esm/ffmpeg-core'), sound: path.join(own, 'sound'), film: path.join(own, 'film') };

export async function loadCore({ log = false, which = 'tools' } = {}) {
  const js = pathToFileURL(`${FILES[which]}.js`).href;
  globalThis.self.location = { href: js };
  const { default: createFFmpegCore } = await import(js);
  const wasmBinary = fs.readFileSync(`${FILES[which]}.wasm`);
  const t0 = performance.now();
  const core = await createFFmpegCore({ wasmBinary });
  const lines = [];
  core.setLogger(({ message }) => { lines.push(message); if (log) console.log(message); });
  return { core, lines, loadMs: performance.now() - t0 };
}
