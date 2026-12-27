// licences.txt, which every build puts beside the page: the licences of all that the site is made of. What comes
// from npm is taken from package-lock.json, so nothing new can be shipped without its licence: the build stops.
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (file) => fs.readFileSync(path.join(root, file), 'utf8').replaceAll('\r\n', '\n').trim();
const RELEASE = 'https://github.com/Shreyansh303/PopcornSync/releases/tag/converter-1';
/** Packages that come without the text of their licence. */
const MISSING = { '@ffmpeg/ffmpeg': 'converter/licences/ffmpeg.wasm.txt', '@ffmpeg/types': 'converter/licences/ffmpeg.wasm.txt' };

function licenceOf(name) {
  const file = MISSING[name] ?? fs.readdirSync(path.join(root, 'node_modules', name)).filter((f) => /^licen[cs]e/i.test(f)).map((f) => `node_modules/${name}/${f}`)[0];
  if (!file) throw new Error(`${name} goes into the site, but has no licence text (scripts/notices.mjs)`);
  return read(file);
}

export function licences() {
  const { packages } = JSON.parse(read('package-lock.json'));
  const parts = [['PopcornSync', `Copyright (C) 2026 Shreyansh Jain\nThe source code: https://github.com/Shreyansh303/PopcornSync\nUnder the GNU Affero General Public License, version 3 only. The name, the logo and the mascot are not part of it.\n\n${read('../LICENSE')}`]];
  for (const [at, p] of Object.entries(packages)) {
    if (!at || p.dev) continue;
    const name = at.slice(at.lastIndexOf('node_modules/') + 13);
    parts.push([`${name} ${p.version}`, licenceOf(name)]);
  }
  parts.push(
    ['The converter (sound.js, sound.wasm, film.js, film.wasm)', [
      'FFmpeg 5.1.10 (https://ffmpeg.org), built as WebAssembly with the command line tool and the bindings of ffmpeg.wasm 12.15.',
      'Copyright (c) 2000-2026 the FFmpeg developers.',
      'sound.js and sound.wasm are under the GNU Lesser General Public License, version 2.1 or later.',
      'film.js and film.wasm also contain x264 (copyright (c) 2003-2023 the x264 project) and zlib, and are under the GNU General Public License, version 2 or later.',
      'This software is based in part on the work of the Independent JPEG Group.',
      `The complete source code and the script that builds them: ${RELEASE}`,
    ].join('\n')],
    ['ffmpeg.wasm, in the converter', read('converter/licences/ffmpeg.wasm.txt')],
    ['zlib, in the converter', read('converter/licences/zlib.txt')],
    ['Emscripten, in the converter', read('converter/licences/emscripten.txt')],
    ['musl, in the converter', read('converter/licences/musl.txt')],
    ['GNU Lesser General Public License 2.1', read('converter/licences/LGPL-2.1.txt')],
    ['GNU General Public License 2', read('converter/licences/GPL-2.0.txt')],
  );
  const line = '='.repeat(78);
  return parts.map(([title, text]) => `${line}\n${title}\n${line}\n\n${text}\n`).join('\n\n');
}

export const notices = () => ({
  name: 'notices',
  generateBundle() {
    this.emitFile({ type: 'asset', fileName: 'licences.txt', source: licences() });
  },
  configureServer(server) {
    server.middlewares.use('/licences.txt', (_req, res) => {
      res.setHeader('Content-Type', 'text/plain; charset=utf-8');
      res.end(licences());
    });
  },
});
