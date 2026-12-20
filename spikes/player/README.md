# Player spike

Throwaway test: can a Chrome or Edge tab play a local 4K HDR10 HEVC MKV with E-AC-3 audio, with the
video untouched, smoothly, with sound and with text on top? The answer decides website vs desktop app.

Nothing is uploaded. The page reads the picked file in byte ranges (`File.slice`) and never loads the
whole file.

## How it works

1. **Index**: reads the EBML header, SeekHead, Info, Tracks and Cues (a few hundred kB, a few reads).
2. **Windows**: the Cues list the video keyframes. Keyframes are grouped into windows of at least
   4 s (usually one GOP, since many encodes put a keyframe about every 4 s). A window is the byte
   range from its keyframe's cluster to the next window's keyframe block.
3. **Video**: each window's HEVC frames are copied as they are into a fragmented MP4 segment
   (`hvc1` sample entry, the MKV CodecPrivate as `hvcC`, `colr` nclx from the MKV Colour element, or
   from the SPS VUI when the MKV has none, `mdcv`/`clli` from the in-band HDR SEI). MKV stores presentation times only; decode times are derived from the
   sorted presentation times minus a fixed reorder delay from the SPS.
4. **Audio**: the E-AC-3 frames of consecutive windows are collected and, every ~8 s, handed to
   single-thread ffmpeg.wasm, which decodes, downmixes to stereo and encodes AAC-LC 192 kbps (ADTS).
   Each chunk is re-fed 0.5 s of the previous chunk first and placed with `appendWindowStart/End`, so
   encoder priming is trimmed and chunks join on exact AAC frame boundaries.
5. **MSE**: one SourceBuffer for video, one for audio. The page keeps up to 30 s (and at most 90 MB
   of video) ahead of the playhead and removes data more than 10 s behind. A seek outside the
   buffered range restarts production at the window containing the target.
6. **Overlay**: the stage `<div>` (not the `<video>`) holds the video and a text layer, and it is the
   element that goes fullscreen, so messages stay visible.

The MSE timeline is the movie time plus a small offset (0.1 s for a 24 fps stream with two reordered
frames) so the first decode timestamps are not negative; the UI shows movie time.

Why not ffmpeg.wasm for everything: it works (seeks past 4 GB fine, 9 to 19x realtime per 4 to 8 s window in
Node), but each run makes its own init segment with timestamps from zero, and every 4 s window would
start with fresh AAC priming, so audio would click at every window join. Demuxing in TypeScript gives
exact timestamps and keeps ffmpeg.wasm on the small audio payload only. `scripts/bench-ffmpeg.mjs`
has the whole-remux numbers.

Memory: one window is processed at a time (read buffer, about 10 to 15 MB for a 4K stream at 20 to
30 Mbps, plus its segment, plus under 2 MB of pending audio), so movie data held in JS stays around
30 MB; windows over 150 MB are refused. The diagnostics show the measured peak.

Audio encoder lifecycle: each ffmpeg.wasm instance runs in its own worker. After 60 encodes the
worker is terminated and a fresh one is started (a new worker and wasm instance, not a second load
in the old one). An encode that fails, or takes longer than 15 s, terminates its worker and is
retried once on a fresh one; a second failure in a row stops playback with an on-screen audio
error. Picking another file terminates the worker, including one that is loading or encoding.

## Run it

Node 20 or later (the Node-side tests and bench scripts need Node 22.18 or later, which runs the
TypeScript sources directly).

```sh
npm ci
npm run dev          # http://localhost:5173
npm run build        # tsc --noEmit, then vite build into dist/
npm run preview      # serves dist/ on http://localhost:4173
npm test             # vitest
npm run typecheck
```

`BASE_PATH` sets the Vite base (default `./`), e.g. `BASE_PATH=/PopcornSync/spikes/player/ npm run build`
(in Git Bash on Windows add `MSYS_NO_PATHCONV=1`, or Git Bash rewrites the value into a Windows path).
ffmpeg-core (JS and the 32 MB wasm) is bundled into `dist/assets`; nothing is fetched from a CDN.

Tests that read a real movie take its path only from `MOVIE_PATH` (any MKV with HEVC video and E-AC-3
or AC-3 audio). Without it they are skipped with a message; with it they check structure and
invariants (keyframe-aligned windows, contiguous audio, decodable output), not one file's numbers.

```sh
MOVIE_PATH="/path/to/movie.mkv" npm test
```

### Test hook for automated browsers

A file input cannot be filled with a 20 GB file by automation. When `MOVIE_PATH` is set, the dev and
preview servers also serve that one file at `/__movie` with HTTP Range support, and opening the page
with `?movie=/__movie` adds a **Play test movie** button that reads it over HTTP instead of `File.slice`.
Off unless `MOVIE_PATH` is set; it only exists on the local dev/preview server.

```sh
MOVIE_PATH="/path/to/movie.mkv" npm run preview   # then open http://localhost:4173/?movie=/__movie
```

### Mac test in GitHub Actions

`.github/workflows/mac-player-test.yml` runs this page in real Google Chrome (headed) on GitHub's
Apple Silicon macOS runner. It generates a ~60 s test clip in the target format with Homebrew
ffmpeg (HEVC Main 10 4K, 23.976 fps, a closed GOP every ~4 s, BT.2020 / PQ with HDR10 mastering and
light level metadata, E-AC-3 5.1 48 kHz, Matroska with Cues and one cluster per GOP; the workflow
explains each option), runs the Node tests against it, then `scripts/mac-e2e.mjs` plays it: start,
~20 s of playback, a seek to 0:40, and the verdict from `window.popcornPlayer.report()`.

- **Trigger**: Actions tab → *Mac player test* → *Run workflow* (pick 1920x1080 if the 4K encode is
  too slow), or push to `main` with changes under `spikes/player/`.
- **Result**: the run's summary page shows PASS or FAIL, the reasons, Chrome and macOS versions,
  decodingInfo results, startup, frames, seek and stall numbers. The `mac-player-test` artifact has
  `report.json` (full diagnostics), `screenshot.png`, `gpu.txt` (chrome://gpu) and `preview.log`.
- **PASS means**: HEVC and AAC are supported in MSE, at least 15 s of movie time played, frames were
  presented, the seek resumed and the player logged no errors. Dropped frames and stalls are
  recorded but do not fail the run.
- **Caveat**: GitHub's macOS runners are virtual machines without the real Apple GPU, so smoothness
  and dropped frames there say little about a real M1. A PASS shows the format and code path work
  in Chrome on macOS / Apple Silicon; the 10-minute smoothness test still needs the real laptop.

The same script runs locally (any OS with Google Chrome) against any HEVC + E-AC-3 MKV. It starts
its own preview server on port 4199 and writes its outputs to a temp folder it prints at the end:

```sh
npm run build
npm install --no-save playwright-core@1.66.1
MOVIE_PATH="/path/to/movie.mkv" node scripts/mac-e2e.mjs
```

### Benchmarks (Node, real file)

Both read the movie path from `MOVIE_PATH` and do nothing without it.

```sh
MOVIE_PATH="/path/to/movie.mkv" node scripts/bench-ffmpeg.mjs                # ffmpeg.wasm whole remux vs audio-only
MOVIE_PATH="/path/to/movie.mkv" node scripts/bench-pipeline.mjs 1800 10 300  # this page's pipeline: start s, minutes, encode repeats
```

## Diagnostics panel

| Item | Meaning |
| --- | --- |
| Path | Which pipeline runs (TS demux + mux, ffmpeg.wasm for audio). |
| Codec strings | `hvc1.…` derived from the hvcC (profile, compatibility flags, tier, level, constraint bytes) and `mp4a.40.2`. |
| isTypeSupported | `MediaSource.isTypeSupported` for those exact strings (plus the `hev1` variant, for information). |
| decodingInfo, HDR10 | `navigator.mediaCapabilities.decodingInfo` for the video with `colorGamut: rec2020`, `transferFunction: pq`, `hdrMetadataType: smpteSt2086`. If not supported the page stops with an error and offers "Try anyway". |
| decodingInfo, no HDR fields | Same stream without HDR fields, to tell "no HEVC" from "no HDR". |
| Display | Media queries: whether the screen itself is HDR / wide gamut. On an SDR screen Chrome tone-maps. |
| Movie | Track summary, colour description written to `colr`, mastering display and content light level found in the bitstream. |
| Startup | Header+index time, ffmpeg.wasm load time(s) (one entry per worker started; a fresh worker every 60 encodes and after a failure), time from picking the file to the first frame and to `playing`. |
| Windows | Windows produced, average production time per window and realtime factor (media seconds per wall second; must stay well above 1), audio-only realtime factor, ffmpeg runs, failures (of which timeouts), workers started and planned recycles. |
| Playback quality | `getVideoPlaybackQuality()` dropped/total frames since the last counter reset; stalls = `waiting` events outside seeks, with duration; stalls during seeks are counted separately. |
| Buffered | SourceBuffer ranges in movie seconds. |
| Memory | Peak movie bytes held in JS by the pipeline, video bytes sitting ahead in the SourceBuffer, JS heap (Chrome only), QuotaExceeded errors. |
| Seeks | Per seek: from, to, whether the target was already buffered, ms to `seeked`, ms to the first presented frame (`requestVideoFrameCallback`), ms to `playing`. |
| Recent windows | Per window: bytes, read+parse, mux, audio encode, append and total ms, realtime factor. Audio is encoded every second window, so those windows are slower. |

**Copy report** copies all of it as JSON (if the clipboard is blocked, a text box appears to copy from).
**Reset frame and stall counters** starts a clean measurement (use it before the 10-minute test).

## Manual test (Chrome or Edge, on each laptop)

1. `npm run build && npm run preview`, open http://localhost:4173, open the diagnostics.
   Pick the test `.mkv`. Expect playback within ~10 s, with sound. Note *Startup*.
2. Click **Seek 0:30:00**, then **Seek 2:00:00**. Each must resume with picture and sound. Note the *Seeks* table.
3. Click **Reset frame and stall counters**, let it play 10 minutes untouched, window visible.
   Expect no stalls and dropped frames under 1%.
4. Click **Fullscreen** (or press F, or double-click the picture). Press **M** or hover top-right and
   click **Test message**: the message must appear over the video and fade after about 5 s.
   Exit with Esc.
5. On a non-HDR screen the picture must look normal: not grey, not washed out, not over-saturated.
6. Click **Copy report** and paste the JSON into the results.

If step 1 shows "cannot decode the HEVC video", check `chrome://gpu` for hardware HEVC decode.

## Known limits

- HEVC only, audio E-AC-3 or AC-3 only, one audio track, no subtitles. Needs an MKV with Cues
  (mkvmerge always writes them). Files without CueRelativePosition work, but a keyframe that does
  not start its cluster would lose the frames before it.
- Audio chunks join with pre-roll and append-window trimming; a faint click at chunk joins (every
  ~8 s) is possible if Chrome's trimming differs from what the pipeline expects. Listen for it.
- The ffmpeg.wasm core breaks after ~148 runs in one instance (measured in Node); the page starts a
  fresh worker every 60 runs. Only a browser run confirms that a fresh worker avoids it there too.
- Memory: the ~300 MB bound is enforced only when the movie is opened (windows over 150 MB are
  refused). For one pathological window the read buffer, its muxed copy and pending audio together
  could approach 300 MB; nothing is kept after it is appended. Typical 4K windows are 10 to 15 MB.
- Open GOPs: decode times are derived per window from sorted presentation times minus a fixed delay,
  which is right for closed GOPs. With open GOPs (leading pictures that display before their
  keyframe) a window could overlap the previous one's tail; the *DTS delay raised* and cto counters
  in the diagnostics hint at it. Only a file with open GOPs would show it.
- A seek waits for the window already in production (its read and audio encode cannot be aborted),
  which adds up to one window's production time to seek latency.
- The `/__movie` test hook binds to Vite's localhost default; `vite --host` would expose the file to
  the network.
- `MAX_AHEAD_BYTES` (90 MB) assumes Chrome's ~150 MB video SourceBuffer limit; QuotaExceeded is
  handled by evicting harder and retrying.
