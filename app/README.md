# PopcornSync app

The real app: a website for watching a movie together. This step has the media pipeline carried over
from the player test (`spikes/player`) and a plain shell around it. Rooms, streaming and sync come later.

Vite + React + TypeScript (strict), plain CSS, no CDN: everything, including the ffmpeg.wasm core, is
bundled into `dist/`.

## Run it

Node 20 or later (the Node-side tests need Node 22.18 or later).

```sh
npm ci
npm run dev          # http://localhost:5173
npm run build        # tsc --noEmit, then vite build into dist/
npm run preview      # serves dist/ on http://localhost:4173
npm test             # vitest
npm run typecheck
```

### Tests with and without a movie

Without a movie, the unit tests run on a small synthetic MKV and the real-file tests are skipped with a
message. With `MOVIE_PATH` pointing at any local MKV with HEVC video and E-AC-3 or AC-3 audio, the
real-file tests run too (they check structure and invariants, not one file's numbers):

```sh
MOVIE_PATH="/path/to/movie.mkv" npm test
```

### Build for a subpath

`BASE_PATH` sets the Vite base (default `./`). GitHub Pages serves the app at `/PopcornSync/app/`:

```sh
BASE_PATH=/PopcornSync/app/ npm run build
```

In Git Bash on Windows add `MSYS_NO_PATHCONV=1` (`MSYS_NO_PATHCONV=1 BASE_PATH=/PopcornSync/app/ npm run build`),
or Git Bash rewrites the value into a Windows path. Rebuild without `BASE_PATH` for local use afterwards.

### Local test hook

When `MOVIE_PATH` is set, the dev and preview servers also serve that one file at `/__movie` with HTTP
Range support. Open the page with `?movie=/__movie` to get a **Play test movie** button that reads it
over HTTP instead of from a file picker. Off unless `MOVIE_PATH` is set, local only (`vite --host` would
expose the file to the network).

```sh
MOVIE_PATH="/path/to/movie.mkv" npm run preview   # open http://localhost:4173/?movie=/__movie
```

## The stream header and the order of calls

The host (the side that has the MKV) and the viewer (the side that plays) only share a **stream header**
and then window bytes. `StreamHeader` (`media/streamHeader.ts`) holds: `version`, `videoCodec` and
`audioCodec` (e.g. `hvc1.2.4.L150.90`, `mp4a.40.2`), `offsetSec` (MSE timeline = movie time + offset),
`durationSec`, `width`, `height`, `frameRate`, `bitrate`, `colour` (primaries, transfer, matrix, range; or
null), `windows` (`startSec`, `durationSec`, `sourceBytes` per window, in movie seconds) and the two init
segments `initVideo` and `initAudio` as bytes. `encodeStreamHeader` / `decodeStreamHeader` turn it into
one binary buffer (magic, lengths, JSON, then the init bytes) and back.

Host: `WindowSource.open(src, encoder)` -> `header()` -> send the encoded header -> `produce(n, continuous)`
for each window the viewer asks for, sending `videoSegment` and each audio chunk (`segment`,
`appendStart`, `appendEnd`). `header()` produces window 0 itself (the init segments carry HDR metadata read
from it) and returns that same result from the next `produce(0, false)`, so callers never see a "not ready"
state. Use `continuous = false` for the first window and after any jump, `true` for the window right after the
previous one.

Viewer: `decodeStreamHeader` -> `checkSupport(header)` -> `new MseSink(video, header, options)` -> `open()` ->
`appendInit()` -> `appendWindow(window, sink.generation)` for each window received. Ask for more when
`needsData(producedEnd)` is true; `onSeekOutsideBuffer(movieSec)` says which time to request next
(`windowIndexAtSec(header.windows, sec)`); call `windowAppended()` after each current window.
`LocalPlayer` is exactly this, with the two sides in one page.

## What the page does

- Title PopcornSync, a placeholder for the room, and **Play a local movie**: pick an `.mkv` and it plays
  in the page, with the diagnostics panel and **Copy report** from the player test.
- On Safari (Mac, iPad including iPadOS's desktop-style user agent, iPhone) it first shows "PopcornSync
  works best in Chrome. Open this link in Chrome:" with the link, a Copy link button and a small
  Continue anyway link.

## Module layout (`src/`)

| Path | Role |
| --- | --- |
| `media/byteSource.ts` | `ByteSource` (read a byte range): `BlobByteSource` for a File, `HttpByteSource` for the test hook. |
| `media/ebml.ts`, `mkv.ts`, `demux.ts` | EBML and Matroska parsing: header, Tracks, Cues, clusters read by byte range. |
| `media/hevc.ts`, `aac.ts`, `mp4.ts`, `remux.ts` | hvcC, SPS and HDR SEI, ADTS, fMP4 boxes and sample runs. |
| `media/planner.ts` | Keyframe-aligned windows (about 4 s) and the buffer ahead/behind math. Pure. |
| `media/pipeline.ts` | DOM-free `openMovie` and `Remuxer`: windows in, fMP4 segments out. |
| `media/recyclingEncoder.ts`, `ffmpegAudio.ts` | The ffmpeg.wasm audio encoder: one worker recycled every 60 runs, with watchdogs. |
| `media/capabilities.ts` | `checkSupport(header)`: what the browser says it can decode (isTypeSupported, decodingInfo, display). Needs only a stream header. |
| `media/windowSource.ts` | **Window source** (no DOM): `WindowSource.open(src, encoder)` gives `windows` (the window table), `header()` (the stream header, below) and `produce(n, continuous)` (window N: a video segment starting with `moof` plus AAC chunks with append windows). Out-of-range indexes throw `WindowRangeError`. |
| `media/streamHeader.ts` | The `StreamHeader` type, its binary encoding (`encodeStreamHeader` / `decodeStreamHeader`), MIME type helpers and the window lookup by time. |
| `media/mseSink.ts` | **MSE sink**: `new MseSink(video, header, options)` (no MKV needed) appends the header's init segments and window bytes into a `<video>` (`open`, `appendInit()`, `appendWindow`), keeps about 30 s ahead and 10 s behind (`needsData`, `evict`), retries on quota errors, and reports seeks outside the buffer (`onSeekOutsideBuffer`) with a generation counter so stale data is dropped. It never produces data. |
| `media/localPlayer.ts` | **Local-file mode**: `LocalPlayer` wires a `WindowSource` straight to an `MseSink` (browser support check, pump loop, diagnostics report). |
| `media/errors.ts` | `PlayerError` (kind, message, detail). |
| `browserCheck.ts`, `SafariNote.tsx` | Pure Safari detection (unit tested) and the note. |
| `views/` | `LocalMovieView` (the test view) and `Diagnostics`. |
| `test/` | Test helpers: real-file `NodeByteSource`, a synthetic MKV builder and a fake AAC encoder. |

`scripts/local-movie-plugin.mjs` is the `/__movie` hook; `scripts/ffmpeg-node.mjs` loads the same wasm
core in Node for the real-file tests.
