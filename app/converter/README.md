# The converter

FFmpeg 5.1.10 as WebAssembly, built for this page alone. Chrome can't play the sound of most films, and nothing at all of old ones.

| File | What it is for | Who gets it | Licence |
| --- | --- | --- | --- |
| `sound.js`, `sound.wasm` | A film's sound to AAC (`src/media/ffmpegAudio.ts`) | Whoever picks a movie | LGPL 2.1 or later |
| `film.js`, `film.wasm` | AVI, WMV, MPEG and other films Chrome has no decoder for, to H.264 (`src/media/ffmpegConvert.ts`) | Whoever picks one of those | GPL 2 or later (it contains x264) |

`sound` is 2 MB (1 MB on the way, compressed), `film` 14.5 MB (5.2 MB). They replace `@ffmpeg/core`, one file of 32 MB (10 MB) with everything. Compared with it, in Node:

- The sound that comes out is the same to the byte for AAC, AC-3, E-AC-3, DTS, MLP, FLAC, ALAC, PCM, Vorbis, Opus, MP3, MP2 and WMA, in the same time. So is a converted AVI.
- `film` reads every kind of file and every codec that one does, but for network streams.
- `sound` did 1500 runs in a row, where `@ffmpeg/core` broke after 147: the stack is bigger.

That one is still what the tests make their films with, so it is a development dependency.

## Building

The files here are copies of the ones in the release [`converter-1`](https://github.com/Shreyansh303/PopcornSync/releases/tag/converter-1), which also has the complete source of everything in them. `.github/workflows/converter.yml` made it: it runs [`build.sh`](build.sh) in a pinned Emscripten image, and every source is one exact commit. To change something:

1. Change `build.sh`, and the release's name in the workflow (`converter-2`), in `scripts/notices.mjs`, in `credits.html` and in the two README files.
2. Push to a branch called `converter`, or start the workflow by hand.
3. Copy the four files from the new release here, and compare them with its `sha256.txt`.
4. `npm test` (`formats.test.ts` compares the sound of every kind of film with the original), then `node scripts/formats-check.mjs` in Chrome.

If `pipeline.ts` or `convert.ts` asks for a filter or a format it did not use before, it has to be added to `build.sh` first: these builds have nothing to spare.

## Licences

`licences/` has the texts. The build puts them into `licences.txt` on the site (`scripts/notices.mjs`).
