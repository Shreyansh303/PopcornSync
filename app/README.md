# PopcornSync app

The real app: a website for watching a movie together. So far it has the media pipeline carried over
from the player test (`spikes/player`), the net layer (rooms and a data link between two browsers, see
[Net layer](#net-layer)), the host's side of streaming (see [Streaming](#streaming)) and a plain shell
around them, the viewer's playback (see [Viewer](#viewer)), and sync (see [Sync](#sync)), wired to both
players so the two watch together (see [Watching together](#watching-together)), and two-way voice
beside the movie (see [Voice](#voice)).

Vite + React + TypeScript (strict), plain CSS, no CDN: everything, including the page's two
ffmpeg builds ([converter](converter/README.md)), is bundled into `dist/`.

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

With `SUBS_PATH` set, or an `.srt` of the same name beside the movie, the same servers serve that file at
`/__subs`, and **Play test movie** loads it as the file found beside the movie.

## What files play

`media/container.ts` opens a file by its first bytes, not its name, and everything after it sees the same thing: tracks, windows of about 4 s, frames with times.

| File | How |
| --- | --- |
| MKV, WebM | `mkv.ts`, `demux.ts`: windows from the seek index. Without one (recordings), one walk through the whole file finds the keyframes. |
| MP4, M4V, MOV, also in fragments | `mp4Read.ts`: the list of every frame. |
| AVI, WMV, MPG, VOB, TS, M2TS, FLV, OGV, and a file above with a picture Chrome has no decoder for (Xvid, MPEG-2, VC-1, VP8) | `convert.ts`, `ffmpegConvert.ts`: converted to H.264 while it plays. |

- **Picture**: HEVC, H.264, VP9 and AV1 go through untouched (`videoCodecs.ts` finds what Chrome has to be told). Whether a laptop can decode it is asked on both sides.
- **Turned pictures**: a phone writes its film lying down and says how to turn it (in the MP4's track matrix). That goes into the stream header, so both players show it upright; sizes in the facts and the player are the upright ones.
- **Sound**: AAC, AC-3, E-AC-3, DTS, TrueHD, FLAC, ALAC, Opus, Vorbis, MP3, MP2, PCM, or none. The track marked as the default one, else the first, until another is chosen.
- **Several sounds, subtitles inside** (`inside.ts`, `mkvText.ts`; the choosing is in `ui/night/engine.ts`): the laptop with the file lists them by language (then by their own name, then by channels). Another sound makes the movie anew with that track while the old one plays on; then both change over, at the same spot, in about 2 s. It is kept through a reload and with the place in the movie. Subtitles that are text (SRT, ASS, SSA, WebVTT, MP4's tx3g) are read out as an .srt and shared like any other file. An MKV's index lists every line, so that takes a moment; without one the whole file is gone through, only when asked. This person's language, or English, is used unasked, unless an .srt lies beside the movie. ASS keeps its words and italics, not its places and colours. Drawn subtitles (PGS, VobSub) can't be shown, and that is said. Not for films that are converted.
- **Forced lines** (`forced.ts`): some films keep what is said in another language in a "forced" track, and leave it out of the normal one. Reading a normal track (`readSubtitle`) puts the forced lines of the same language in, where they are missing. If a third or more of them are covered already, the normal track has them itself, perhaps in other words, and nothing is added. Only for tracks inside the film, and only when the forced one is in its index.
- **Converting**, by the bigger of the two converters (`converter/film.wasm`), fetched only for these: up to 4 ffmpeg workers (a third of the processor's threads) with the file mounted, each making one window; the next ones are begun while one is taken. The cut is made on the film's own clock after decoding, because ffmpeg's `-ss` moves an AVI's sound by up to 12 ms, differently each time. Measured in Node, one worker: 1.8 times the speed of the film for 720p Xvid, 1.25 for 1080p H.264, 0.8 for 1080p MPEG-2. A film that would convert at under 1.5 times its speed with all workers is refused (`fail.heavy`). WMV keeps time in whole milliseconds, so its sound may shift by up to 0.2 ms where two windows meet.
- `media/formats.test.ts` makes a small film of each kind and compares its sound with the film decoded in one go, also where windows meet. `scripts/formats-check.mjs` plays them in Chrome.

## The stream header and the order of calls

The host (the side that has the file) and the viewer (the side that plays) only share a **stream header**
and then window bytes. `StreamHeader` (`media/streamHeader.ts`) holds: `version`, `videoCodec` and
`audioCodec` (e.g. `hvc1.2.4.L150.90`, `mp4a.40.2`), `offsetSec` (MSE timeline = movie time + offset),
`durationSec`, `width`, `height`, `frameRate`, `bitrate`, `colour` (primaries, transfer, matrix, range; or
null), `windows` (`startSec`, `durationSec`, `sourceBytes` per window, in movie seconds) and the two init
segments `initVideo` and `initAudio` as bytes. `encodeStreamHeader` / `decodeStreamHeader` turn it into
one binary buffer (magic, lengths, JSON, then the init bytes) and back.

Host: `WindowSource.open(src, encoder)` -> `header()` -> send the encoded header -> `produce(n)` for each
window the viewer asks for, in any order, sending `videoSegment` and each audio chunk (`segment`,
`appendStart`, `appendEnd`). `header()` produces window 0 itself (the init segments carry HDR metadata read
from it) and returns that same result from the next `produce(0)`, so callers never see a "not ready"
state.

**A window's bytes depend only on the file and its index**, never on what was produced before or in
which order, so any produced window can be cached and handed to anyone:
- **Audio** (`media/sound.ts`): every kind of sound comes out as stereo AAC, whose frames are 1024 samples,
  so all windows share one grid of them. A window's own frames say on which grid line it ends; the next one
  starts there, so consecutive windows' append windows join exactly. MKV times are rounded to a millisecond;
  the exact ones come back from the lengths of the frames. `media/audioWrap.ts` hands ffmpeg the frames in a
  small Matroska file with microsecond times, and gaps in the sound become silence.
- **Priming**: decoder and encoder get a run-up before the first sample that counts, trimmed off by the
  append window. It comes from the previous window, kept in memory from the previous production, or read
  again after a jump (`prerollReads` counts these: one extra window read per jump, no extra encode).
- **Sequence numbers**: moof sequence numbers come from the index.
- **DTS delay**: the video DTS delay is the SPS one, raised for one window only when that window needs
  deeper reordering (`delayIncreases`).
- **Checked by tests**: with the real ffmpeg encoder a window produced alone matches the same window
  produced in sequence byte for byte.
- `produce`'s old `continuous` argument is still accepted and ignored.

Viewer: `decodeStreamHeader` -> `checkSupport(header)` -> `new MseSink(video, header, options)` -> `open()` ->
`appendInit()` -> `appendWindow(window, sink.generation)` for each window received. Ask for more when
`needsData(producedEnd)` is true; `onSeekOutsideBuffer(movieSec)` says which time to request next
(`windowIndexAtSec(header.windows, sec)`); call `windowAppended()` after each current window.
`LocalPlayer` is exactly this, with the two sides in one page, and the host side behind a `LocalProvider`
(see [Streaming](#streaming)).

## What the page does

- Title PopcornSync, the **Room (dev panel)** and **Play a local movie**: pick an `.mkv` and it plays
  in the page, with the diagnostics panel and **Copy report** from the player test.
- The dev panel (plain, no design): a join form (room, passphrase, name, role), then status, peer,
  connection kind, RTT, rates, queue, flow control, a **Send a test transfer** button (N MiB of random
  bytes, up to 2 GiB, sent as 32 MiB windows back to back through the normal request path; both sides
  show whether every window arrived intact, how fast, the longest gap between frames, and the control
  round trip measured every 100 ms during the transfer: max, p99, p95, median), **Copy log** (stats and event log as
  JSON, without the passphrase) and the recent log. Dev switches on the page URL: `?ctlprio=0` (no
  priority on the control channel), `?maxmbps=N` (send rate ceiling), `?relays=wss://a,wss://b`, `?tabs=0` (no one-tab-per-room
  rule, for the two-tab test in one browser).
- The **Streaming (dev panel)** (plain, no design): a join form like the room panel's, with role host or
  viewer. The host serves the movie played below, and the viewer watches it. Both follow sync, with the
  shared controls, the sync state, the notes and the gap. See [Dev panel](#dev-panel) and
  [Watching together](#watching-together). Both sides also get voice from joining until leaving (the
  browser asks for the microphone at Join; `?voice=0` leaves voice out). See [Voice](#voice).
- On Safari (Mac, iPad including iPadOS's desktop-style user agent, iPhone) it first shows "PopcornSync
  works best in Chrome. Open this link in Chrome:" with the link, a Copy link button and a small
  Continue anyway link.

## Designed UI

The designed app (`docs/design`) is what the page shows. `?dev=1` shows the dev panels described above instead; every check but `ui-check.mjs`, `night-check.mjs`, `panels-check.mjs`, `player-check.mjs`, `ending-check.mjs`, `screen-check.mjs`, `shapes-check.mjs` and `night-movie.mjs` drives those. `DESIGNED_UI_DEFAULT` (`src/ui/flag.ts`) is the default. `main.tsx` loads one or the other as its own chunk, so neither gets the other's stylesheet.

It goes as far as watching the movie together: making a room (B1, B2), the invite and what can stand in its way (A1 to A5; on a phone, "Open this on your laptop"), another tab (F6), a new room (E7), the old-link hint (F5) the movie night below (C1 to C6, C9, C10, F3, F4), the watching screen (D1 to D14, D16 to D19) and the end and error screens (F1, F2, F7).

- **Styles** are imported straight from `docs/design` (`tokens.css`, `components.css`, the logo and tab icon), so changing the design changes the app. `src/ui/ui.css` holds what the mockups set inline and the small-window layout.
- **Strings** are in `src/ui/strings.ts`, with the keys of `docs/design/microcopy.md`. They are only ever rendered as text.
- **Room key** (`key.ts`): 28 characters of Crockford base32, 130 random bits and a 10 bit check that catches any one or two wrong characters. The room name and passphrase for `joinRoom` are SHA-256 hashes of the key under different labels.
- **Invite link** (`link.ts`): `<site>?ui=1#k=<key>&n=<name>&t=<who it is for>&m=<note>`. All of it is after the `#`, which browsers don't send to a server. Once the room is saved the key is taken out of the address bar.
- **Saved room** (`record.ts`): one versioned record in localStorage (`popcornsync.room`): key, both names, who made the room, the note. A broken record counts as none. If storage is blocked the app says so and keeps the link in the address bar.
- **Which screen** (`screen.ts`) is a pure function of the browser, the saved room, the link in the address bar and the video check (the player's own rule, asked about a typical 4K HDR movie).
- **Room session** (`session.ts`): one per page, outside React. The maker joins as host, the other as viewer, with every extension map. The movie night is made and disposed in its `attach`. A new name means joining again, since names travel in the hello.

**Visit counts** (`ui/visits.ts`): Vercel Web Analytics, only at popcorn-sync.vercel.app, one page view per load. Its script reports the whole address, and an invite's has the room's key after the `#`, so `beforeSend` cuts everything after the page. Keep it that way: Vercel's own snippet, or `@vercel/analytics` without that, sends the key. It works once Web Analytics is enabled in the Vercel project; until then the script is a 404 and nothing is counted.

Known limits: the link with the key stays in Chrome's own history on the laptop that opened it (a page can't remove a visit), and every site on the same `github.io` address shares localStorage.

The invite never says the other person is here: asking would mean joining, which takes their seat and shows this person as arriving. So A1 and A2 are one screen that says what happens if they aren't here yet.

Someone without a room gets the front page (`front/`), others their doors. `privacy.html` is a page of its own beside `index.html`, plain HTML and CSS: change it together with what the app stores or whom it talks to. `credits.html` is another, with what the site is built with. `public/preview.png` is what a chat or a post shows for the link; the tags for it are in `index.html`, with the whole address of the live site.

`npm run build`, then `node scripts/ui-check.mjs` (port 4195): headless Chrome, two profiles, no movie, under a minute. It uses the real signaling relays, and decides for itself what Chrome says about HEVC, so it also runs where headless Chrome can't decode it.

### Movie night

`src/ui/night/` holds everything between "both are here" and "the movie is playing".

- **Seat and role.** Who made the room (`seat`: maker or joiner) never changes and is never rejoined. Who hosts tonight (`role`) is whoever chose the movie, and is what the player, streamer, sync and subtitles get.
- **Shared state** (`messages.ts`, `share.ts`): the `night` message, four registers with a counter and an author's id each, the newer one winning: the show (who hosts, the movie's cleaned title and facts, never a path), the stage (lobby, starting, watching, ended) and each person's side (ready, can play, position, connection test). A new choice has a new id, which is what clears readiness.
- **Engine** (`engine.ts`): one `Night` per joined room, outside React. It owns voice, chat, subtitles, the player or viewer, the streamer and `WatchTogether`, and disposes them on leaving, a new room and another tab taking over. Its browser parts are passed in (`browser.ts`), so the tests use fake ones.
- **The lobby** (`screens/Lobby.tsx`, `Marquee.tsx`; `docs/design/mockups/lobby-quiet.html`, direction C): the choices or the movie on the board, under it one ticket with Start between the two people. "No subtitles" opens the file window for subtitles, on either laptop. The line about headphones shows until the first movie (`firstNight.ts`, `popcornsync.watched` in localStorage).
- **Reloads.** A viewer comes straight back to the movie. A host loses the file and is asked for it again; both carry on where the viewer was. In the lobby a host's reload clears the movie. If both reload at once, neither has the other to ask: while a movie is on, the tab keeps a copy of the shared state (`night/kept.ts`, sessionStorage, half an hour at most), which counts from the first word of the other side on, unless they did something newer. So both are in the movie again, the host asked for the file. Measured on one machine (`rejoin-check.mjs`): the viewer is watching again 4 to 6 s after a reload; a host is asked for the file after about 2 s, and it plays 3 to 4 s after that is chosen. Muted and deafened are kept too (sessionStorage `popcornsync.voice.quiet`).
- **In different rooms** (`ui/crossing.ts`): each made a room and opened the other's link, or each opened another door. After 6 s alone a page also joins the meeting points of this room with the two used last before it. A meeting point's name and passphrase come from both keys, so whoever is there knows both rooms and waits in the other one. The room whose key sorts first is the one: one page moves there, with a line that says so, the other stays. A file already chosen by the one who moves has to be chosen again. Two tabs of one browser never meet (a Web Lock).
- **Files**: see [What files play](#what-files-play). Dolby Vision without an HDR10 base layer and copy-protected files are refused, each with its own words (`night/movie.ts`).
- **HDR on an ordinary screen.** Chrome shows HDR10 exactly by the numbers (203 nits is white), and a night scene mastered for a TV in a dark room comes out black: in one of a real movie half the picture is under 0.05 nits, 0 or 1 of 255. So the page converts it itself, on both laptops:
  - `media/plainVideo.ts` gives the init segment an ordinary colour label (`colr` and the SPS in `hvcC`), so Chrome leaves the numbers alone; `withoutRepeatedSets` (`hevc.ts`) takes the parameter sets out of the keyframes, whose label would win. Nothing of the picture is encoded again.
  - `media/hdrPicture.ts` draws each new frame (`requestVideoFrameCallback`) with WebGL 2 on a canvas over the `<video>`; `media/tone.ts` is the curve, the one VLC uses (Hable's filmic curve with 100 nits as 1, gamma 2.2): the same frame in VLC differs by 1 of 255 on average. Under 1 ms a frame.
  - Chrome converts as before when there is no WebGL 2, when the screen shows HDR itself (not on a Mac: every Mac says so), or when the frames keep their HDR label. If the graphics card drops out, the video shows with a filter until the canvas is back. `popcornNight.report().player.picture` says which.
  - `scripts/picture-check.mjs` compares both conversions on a real movie, and the greys with `tone.ts`.
- **Full screen** needs a press on that laptop: the one who pressed Start gets it at once, the other on their next key or click.

#### For T22 and T23

`useSyncExternalStore(night.subscribe, night.getSnapshot)` gives a `NightSnapshot` (see `engine.ts`), a new object only when something changed:

| Fields | What they say |
| --- | --- |
| `seat`, `role`, `linked`, `synced` | who this is, and whether both show the same |
| `stage`, `countdown`, `startedBy` | lobby, countdown, watching or ended |
| `movie`, `checking`, `failure`, `choices`, `notice` | tonight's movie and choosing it |
| `ready`, `canPlay`, `start`, `speed` | the lobby |
| `needFile`, `waitingForFile`, `playerError`, `needPress` | why there is no picture, or why it waits for a press |
| `mic`, `muted`, `subs`, `parts` | voice, subtitles, and a number that goes up when `parts()` changes |

Actions: `chooseFiles(files, language)`, `chooseMovie(index)`, `addSubtitles(files, language)`, `setReady(on)`, `start()`, `backToLobby()`, `streamAnyway()`, `askMic()`, `pressed()`.

Objects: `night.voice`, `night.chat`, `night.subs`, and `night.parts()` (`together` for play, pause, seek and notes; `video`, to read only; `viewer`; `position()`).

Where to plug in:

- **Watching screen**: see below.

### Watching screen

`screens/Watch.tsx` and `src/ui/watch/`. Everything is inside `.player`, the one full-screen element; nothing goes onto the video.

- **Layout.** `.player__stage` holds the picture and all that is drawn over it, and gets narrower when a panel opens. `--pic-top` and `--pic-h` on it are the picture's place, from the video's own shape (the movie's until the video says). The bottom 20% of the picture is for subtitles; only the control bar shares it.
- **Pure parts, unit tested:** `keys.ts` (which key does what; chat's and the subtitles' keys come from their engines), `timing.ts` (controls hide, one note at a time, the grace before a card, the countdown), `model.ts` (which trouble, notes in words, the picture's place).
- **Trouble between the two** gets no card for 5 s, so that a reload (about 3 s) shows none. After that: reconnecting (D13), dropped out (D14), or, with the room linked and the other player not there, "Waiting for {name}". The voice chip says "reconnecting" at once.
- **Full screen** starts in the lobby (`screens/Lobby.tsx`): Chrome allows it only on a press, so Start and "I'm ready" both take the whole page there, and the player fills it when the movie starts. After Esc or a reload the page tries again, and if Chrome says no, the next press does it. Esc (`fullscreen.ts`): in full screen the page asks Chrome for the key with the Keyboard Lock API, so it closes what is open first and leaves full screen last; a new thing that Esc closes has to call `preventDefault()`. Chrome's own Esc never comes from Playwright's key presses: try it by hand in a visible window.
- **The globe** (`watch/Connection.tsx`, `Night.connection()`): what is loaded ahead, the speed now (5 s average) and what the movie needs on average. On the laptop with the file the first is about the other laptop, which tells it with its position once a second.
- **Subtitles** have one button: it turns the control bar into the subtitles bar, with the files (`SubsFiles.tsx`), the switch and the timing. The files are a line of the bar, not a list over the picture, so they never cover the subtitles.
- **Reactions** (`watch/Reactions.tsx`, `chat/reactions.ts`; `docs/design/mockups/reactions.html`, direction A): keys 1 to 6 or the smiley's six. Each is one `react` message with its number, never kept, acknowledged or sent again: late is worse than lost. A held key gives 8 a second, and more than 20 a second from the other side are left out. The popcorn is drawn under the subtitles: yours from the left corner, the other's from the right one, or from beside the chat while it stands there. Also over a shared screen.
- **A press** that was needed for full screen, or to start the movie after Chrome refused, does not also pause or seek for both. `Night.pressed()` starts the picture only while the movie is running for both.
- **Differences from the design:** no "Send the rest ahead" (not built yet), so the catching-up card gives "Back to the lobby" after 10 s; "Back in 2" says "Pause to stay paused" (Space only starts at once); AltGr counts for `[` and `]`, which many keyboards type that way; the controls stay while the keyboard's focus is on one. Added strings are marked in `strings.ts`.
- **Not claimed:** "their laptop went to sleep" (D15). Sleep, a crash and lost Wi-Fi all just go silent, so D13 and D14 stand for all of them.

### The end, the warnings and errors

`src/ui/evening/`. Each screen says only what this page knows.

- **End** (`EndScreen.tsx`). Both reach it from the shared stage. "Watched it together" and the "Seen" stamps only when the host saw both playing for half the movie; messages are counted only by a page that saw Start and whose history was not deleted since. "Deleted" only after the viewer's page has closed its player and found no file under the cache's folder. The viewer is offered "Back to the lobby", not "Leave"; "Back to the credits" is left out (the screen shows once the video has ended).
- **Battery** (`battery.ts`): host only, at 15 % and again at 5 %, while unplugged; nothing where the browser has no Battery Status API. **Hidden tab** (`away.ts`): the title while the other is watching, a note after a minute away, one note at the first start ever. **Screen awake** (`wake.ts`): both, while the movie runs; let go after 5 minutes paused, at the end and in the lobby.
- **Full disk** (`disk.ts`, `StorageCard.tsx`): the cache gives up what was watched, and if that is not enough both are paused. "Free" is measured by writing a probe file and removing it. Nothing retries by itself.
- **Error screen** (`CrashGate.tsx`, `errors.ts`): a draw that throws, a room that can't be joined, five identical uncaught errors from the app's own scripts within 10 s, or a player that fails again and again (viewer 5, host 3, within 3 minutes). One stray error is only remembered. The room is left, so the other laptop is told and can carry on.
- **Copy details** (`details.ts`, also in Settings, "Room and chat"): built from a list of allowed fields, numbers and fixed words; an error keeps its type, a message only if it is one of a known few, and script, line and column of the app's own files. A new field in a log is left out until it is added to the list.

### Chat history and settings

`src/ui/panels/` and `screens/Panels.tsx`: the two panels of the design, on the right, pushing the screen aside (below 900 px wide they cover it). H and S, the two buttons in the lobby's bar, Esc and ✕. "Make a new room" is in Settings, "Room and chat".

- **Mounting on the watching screen**: `<SidePanel />` inside `.player` (the full-screen element) and `<PanelButtons />` in the controls. H, S and Esc are already handled, on `window`: the watching screen must not handle them too, or must call `preventDefault()` when it does. Esc closes a chat box or popover first if its owner handles it on `document` or an element with `preventDefault()`; the shortcut list closes after the panel, so only when `usePanels().open` is null. Arrows, Space and Enter pressed inside the panel don't reach `document` or `window`.
- **Subtitle size and dark box** are read with `useSubsPrefs()` (`panels/prefs.ts`), which follows the panel live.
- **Space while streaming** (1, 2 or 5 GB) caps the viewer's cache from the next movie.
- **A new name** joins the room again (names travel in the hello). The panel says what that costs when it costs something: the host's chosen movie, the viewer's readiness, a pause.
- **Key**: not on the page until "Show"; "Copy invite link" doesn't write it out either.
- Left out: everything about sending a movie ahead. Changed words are marked in `strings.ts`; a page can't know the disk's free space, only what Chrome would still let it use.

**History over "Make a new room"** (`panels/carry.ts`). The history is stored under the room's name and passphrase, so it is moved into the new room's database the first time chat opens there, and the old database is deleted. The laptop that made the room keeps the earlier keys (`past`) and puts `f=` proofs in the link: a hash of an earlier key and the new one. The other laptop moves its history only when a proof matches the room it has saved. Moved messages are marked with the chat identity they were with: they are not sent to, or shown beside, anyone else (the panel says they are hidden). The other person opening the new link on another laptop or browser counts as someone else.

Each chat message now also carries tonight's movie title, for the history's day headings; it is deleted with the message.

#### Checks

`npm run build`, then:

- `node scripts/ui-check.mjs` (port 4195): rooms and invites, no movie, under a minute.
- `node scripts/door-check.mjs [asked|stranger|impostor|blocked]` (port 4226): the door ([The door](#the-door)): asked once and known from then on, kept out, another laptop during a movie, and what a stranger with the link can try. Its relays are a stand-in, so it needs no network. About a minute; `SHOTS=<folder>` takes pictures. The other checks open a room with two new laptops and let the second one in with `let-in.mjs`.
- `node scripts/rejoin-check.mjs [viewer|host|both]` (port 4219): back in the movie after a reload, how long each step takes, mute and deafen kept. A minute; `TIMES=3` repeats it.
- `node scripts/leftovers-check.mjs` (port 4221): what a killed Chrome leaves goes without the site being opened. 6 to 7 minutes.
- `node scripts/panels-check.mjs` (port 4207): chat history and settings, by keyboard, no movie, under a minute; `SHOTS=<folder>` takes pictures instead.
- `node scripts/player-check.mjs` (port 4205): the watching screen with night-check's stand-in players, a little over two minutes (one part waits out the 60 s of a silent drop); `keyboard`, `zones` or `drops` runs one part, `SHOTS=<folder>` also takes pictures. Run it by itself: beside two others it uses up 16 GB of memory, and then those fail.
- `node scripts/ending-check.mjs` (port 4209): the end screens, a full disk (the browser's storage allowance is taken away), hidden tab, battery, a thrown error on one laptop, and the copied details searched for secrets; night-check's stand-in movie, under a minute. `end`, `disk` or `trouble` runs one part, `SHOTS=<folder>` also takes pictures.
- `node scripts/night-check.mjs` (port 4203): the movie night, no movie, about a minute. The files are tiny synthetic MKVs and the players stand-ins (`night/standin.ts`, which works only on a local server when the page's script asks for it).
- `MOVIE_PATH=... node scripts/night-movie.mjs [maker|joiner]`: a real movie, two muted windows, about two minutes: the gap and dropped frames with the controls shown, hidden and with the bare picture. With `line`: `SECONDS` of it over a pretend line (`LINE`, from `scripts/net-emu.mjs`: `5g`, `hotspot`, `wifi`, ...), with every stop, what is loaded ahead and how voice does. With `skip`: big jumps while playing, then `ROUNDS` bursts of random ones by both (`SEED`). With `jump`: a jump while paused. With `cut`: the line goes dead for each of `CUTS` seconds. `DIST=<folder>` runs another build, for before and after.
- `MOVIE_PATH=... node scripts/picture-check.mjs [seconds ...]` (port 4215): the HDR picture, about 20 seconds; `OUT=<folder>` saves Chrome's and the page's picture of each moment.
- `node scripts/formats-check.mjs` (port 4218): films in 13 kinds of files, made on the spot, chosen, played and jumped in by two people, about a minute and a half; a name runs only the films with it in theirs, `FILMS='a.avi;b.ts'` plays your own instead, `MOVIE_PATH` adds HEVC in MP4 and MKV.
- `node scripts/link-check.mjs`: how much gets through over the pretend lines, with the lanes or without (`LANES=0`).

All but the last are headless, use the real signaling relays and decide for themselves what Chrome says about HEVC.

`window.popcornNight` has `state()`, `setReady()`, `start()`, `backToLobby()` and, on a local server only, `chooseTestMovie()` (the file at `/__movie`).

## Module layout (`src/`)

| Path | Role |
| --- | --- |
| `media/byteSource.ts` | `ByteSource` (read a byte range): `BlobByteSource` for a File, `HttpByteSource` for the test hook. |
| `media/container.ts` | `openContainer`: one face for all kinds of files (see [What files play](#what-files-play)). |
| `media/ebml.ts`, `mkv.ts`, `demux.ts` | EBML and Matroska parsing: header, Tracks, Cues, clusters read by byte range. |
| `media/mp4Read.ts` | MP4 and MOV parsing: sample tables, edit lists, fragments. |
| `media/convert.ts`, `ffmpegConvert.ts` | Files that have to be converted while they play, and the workers that do it. |
| `media/videoCodecs.ts` | H.264, VP9 and AV1: codec strings and configuration records. |
| `media/sound.ts`, `audioWrap.ts` | Which sound belongs to a window, and how ffmpeg gets it. |
| `media/hevc.ts`, `aac.ts`, `mp4.ts`, `remux.ts` | hvcC, SPS and HDR SEI, ADTS, fMP4 boxes and sample runs. |
| `media/tone.ts`, `plainVideo.ts`, `hdrPicture.ts` | HDR on an ordinary screen: the curve, the plain label, the canvas over the video. |
| `media/planner.ts` | Keyframe-aligned windows (about 4 s) and the buffer ahead/behind math. Pure. |
| `media/pipeline.ts` | DOM-free `openMovie` and `Remuxer`: windows in, fMP4 segments out. |
| `media/recyclingEncoder.ts`, `ffmpegAudio.ts` | The audio encoder (`converter/sound.wasm`): one worker recycled every 60 runs, with watchdogs. |
| `media/keptFiles.ts` | The encoder's files, fetched from the site once and kept in memory, so that a movie goes on without the website (`scripts/site-gone-check.mjs`). |
| `media/capabilities.ts` | `checkSupport(header)`: what the browser says it can decode (isTypeSupported, decodingInfo, display). Needs only a stream header. |
| `media/windowSource.ts` | **Window source** (no DOM): `WindowSource.open(src, encoder)` gives `windows` (the window table), `header()` (the stream header, below) and `produce(n)` (window N, the same bytes whatever was produced before: a video segment starting with `moof` plus AAC chunks with append windows). Out-of-range indexes throw `WindowRangeError`. |
| `media/streamHeader.ts` | The `StreamHeader` type, its binary encoding (`encodeStreamHeader` / `decodeStreamHeader`), MIME type helpers and the window lookup by time. |
| `media/mseSink.ts` | **MSE sink**: `new MseSink(video, header, options)` (no MKV needed) appends the header's init segments and window bytes into a `<video>` (`open`, `appendInit()`, `appendWindow`), keeps about 30 s ahead and 10 s behind (`needsData`, `evict`), retries on quota errors, and reports seeks outside the buffer (`onSeekOutsideBuffer`) with a generation counter so stale data is dropped. It never produces data. |
| `media/localPlayer.ts` | **Local-file mode**: `LocalPlayer` plays a file through a `LocalProvider` into an `MseSink` (browser support check, pump loop, diagnostics report); `onProvider` hands the provider out so the host can serve the viewer from it. |
| `media/errors.ts` | `PlayerError` (kind, message, detail). |
| `net/` | The net layer, below. |
| `stream/` | Streaming, below: wire format, `WindowProvider`, `LocalProvider`, `HostStreamer`, `ProviderPlayer` (plays any `WindowProvider` into an `MseSink`), the viewer stub (used by the host tests). |
| `watch/` | Watching together, below: `MediaPort` (the `PlayerPort` over a real `<video>`), `WatchTogether` (a `SyncSession` on the room), the `watch` message, the `window.popcornSync` stats hook. |
| `sync/` | Sync, below: shared clock, shared playback state and arbitration, drift controller, `SyncSession` (the coordinator) and its `PlayerPort`. |
| `viewer/` | The viewer, below: `RemoteProvider`, `ViewerCache`, `CachedSource`, `Prefetcher`, `ViewerSession`, the storage check. |
| `browserCheck.ts`, `SafariNote.tsx` | Pure Safari detection (unit tested) and the note. |
| `voice/` | Voice, below: the microphone, `VoiceSession` (the track on the peer connection, mute, volumes, output device, speaking, the stats), the voice-health monitor that lowers the movie's send ceiling, the `voice` message, the `window.popcornVoice` hook. |
| `screen/` | Sharing a screen, below: the `screen` message, the quality choices, `ScreenSession`, the browser's part. |
| `views/` | `LocalMovieView` (the test view), `Diagnostics`, `NetDevPanel`, `StreamDevPanel`, `ViewerDevPanel` and `VoicePanel`. |
| `test/` | Test helpers: real-file `NodeByteSource`, a synthetic MKV builder (any number of 4 s windows), a fake AAC encoder, `HeldSource` (reads that can be held or made to fail) and `memoryOpfs` (an in-memory OPFS that can run out of space or be cut mid-write). |

`scripts/local-movie-plugin.mjs` is the `/__movie` hook; `scripts/ffmpeg-node.mjs` loads the page's
converters in Node for the tests, and the whole `@ffmpeg/core` to make films with. `scripts/notices.mjs` puts the licences of
everything shipped into `licences.txt` at each build.

`src/subs/` is subtitles (see [Subtitles](#subtitles)).

## Net layer

`src/net/`: two browsers join one private room, open a direct link and exchange control messages and
movie windows. What a window contains is up to the caller (bytes in, the same bytes out).

### Modules

| File | Role |
| --- | --- |
| `room.ts` | `joinRoom(roomName, passphrase, displayName, { role })` returns a `Room`: signaling, retries, exactly two people, reconnects, stats, log. `room.leave()` cleans up everything. App id `popcornsync-app-v1`. |
| `link.ts` | `Link`: one link session over a control and a bulk channel (hello, ping/pong, requests both ways, cancel, window-done, progress, errors, extension messages). Knows nothing about trystero. |
| `scheduler.ts` | `SendScheduler`: the sender's queue of outgoing windows and the flow control on the bulk channel. |
| `lanes.ts`, `laneConn.ts` | `Lanes`: the extra connections that carry only the movie, made, answered and replaced over the control channel. `openLane()` is a real one. |
| `sendLane.ts` | `SendLanes`: which lane gets the next frame, the pace of all together, what has to be sent again. |
| `reassembler.ts` | `Reassembler`: the receiver's side: frames in, in any order, checked whole windows out. |
| `protocol.ts` | Message types and validation, frame encode/decode, limits, SHA-256. |
| `signaling.ts` | The `Signaling` interface Room needs; `trysteroSignaling.ts` implements it with trystero's Nostr strategy. |
| `media.ts` | `MediaConnection`: the media side of the peer connection (add a track, senders, receivers, remote tracks, getStats), for voice. `mediaOf(pc)` adapts a real RTCPeerConnection. |
| `relays.ts`, `candidates.ts` | Nostr relay list with the `?relays=` override; the selected ICE candidate pair from `getStats()` (no addresses kept). Both from the connection test. |
| `channel.ts` | `ChannelLike` (the slice of RTCDataChannel used), `Clock`, a small typed `Emitter`. |
| `rate.ts`, `log.ts` | Sliding-window byte rate and min/max filters; bounded event log. |
| `devTest.ts` | The dev panel's test-transfer extension messages. |
| `tabs.ts` | `browserTabs()`: one client id per live tab, one tab per room, the seat kept over a reload. |
| `fakeChannel.ts`, `fakeSignaling.ts`, `fakeClock.ts`, `fakeTabs.ts` | Test doubles: fake data channels, fake signaling hub, manual clock, a fake browser (Web Locks, per-tab storage, reload, duplicate). |
| `index.ts` | Public exports. |

### Room

- **Signaling**: trystero (Nostr), `password` = the room passphrase, so offers and answers on the public
  relays are encrypted. The relay list and `?relays=` override come from the connection test. ICE uses
  trystero's default public STUN servers; no TURN. The passphrase is passed to the signaling layer and
  kept nowhere else (a closure; not on the object, never logged, never in a URL or in `stats()`/the log).
- **Channels**: once trystero reports a peer, both sides create pre-negotiated channels on the
  RTCPeerConnection it exposes: `control` (id 10, ordered, reliable, JSON) and `bulk` (id 11, ordered,
  reliable, binary). trystero's own channel is left alone. `priority: "high"` is asked for on control;
  Chromium 156 (used for the two-tab test) accepts the field but does not expose
  `RTCDataChannel.priority`, so the panel shows "not supported" and there is no way to tell whether it
  is applied. With the flow control below, control round trips stayed at a few ms anyway.
- **Tabs** (`tabs.ts`): one browser, several tabs.
  - Client id (16 hex digits): kept per tab in `sessionStorage`, so a reload is the same person, but only
    if no other live tab holds it. The tab claims it with a Web Lock held for the page's life (a reload
    waits up to 500 ms for its old page to let go); without Web Locks, a BroadcastChannel probe asks the
    other tabs. A duplicated tab copies `sessionStorage`, finds the id taken and makes a new one, so two
    live tabs never share an id. `RoomOptions.clientId` overrides it.
  - One tab per room (Web Locks only; a room is its name and passphrase together, so the lock is named
    after a hash of both, never either itself): a second tab of the same room does not join; it is in phase
    `elsewhere` (event `elsewhere`, for the "open in another tab" screen), starts by itself once the
    other tab leaves, and `useThisTab()` takes the room over (the other tab gets `taken-over` and leaves).
  - The seat over a reload: the tab stores who it was paired with (client id, role, name, and a tag of
    that hash; never the room name or the passphrase). A reloaded page keeps that seat for them until aliveSilenceMs
    after it first sees anyone, so it does not take whoever says hello first.
- **Hello**: each side says hello (client id, name, role, session id) every 500 ms for 30 s, then every 2 s, until answered (a message on a pre-negotiated channel is
  lost until the other side has created it). Once a link is live, the room's other links stop saying
  hello and only answer.
- **Retry**: a peer seen but not linked within 20 s, or a `peer-connect-failed` error not followed by a
  link within 6 s, makes the room leave signaling and join again (a fresh attempt), after 1, 2, 4, 8,
  then 15 s. Signaling stays joined during that wait (the other side can still find this one, and a link
  that comes up meanwhile cancels the retry); the new attempt starts right after the old one leaves.
  With nobody seen at all there is nothing to retry: the room stays joined (unless every relay is down).
### The door

Having a room's link is not enough to come in (`door.ts`, `laptop.ts`; `RoomOptions.door`, which the designed app
always passes and the dev panels never do). Each browser profile has an ECDSA P-256 key pair in IndexedDB
(`popcornsync-laptop`), and the private key cannot be exported. On every new connection, before `hello`:

1. Each side sends a `door` message with a hash of what it is about to show (`commit`), and once it has the other's,
   its public key, a random number, its name and role, with a signature (`open`). The signature covers both
   hashes, the room's name and the DTLS certificates of this connection as both sides see them, so it is worth nothing on
   another connection, for example to someone in the middle.
2. Each side answers `yes`, `no` or `wait` (a person is being asked). `hello` counts only after a `yes` from both. Until
   then everything but `door`, `room-full` and `bye` is dropped unread.

A laptop that this side has let in before (`laptops` in the room's record), or that the link names (`d=`, the
laptop it was sent from), gets a `yes` by itself. So whoever joins knows the right person inside, and a stranger cannot pose
as them. A room from before there was a door names nobody: its joiner takes whoever made the room and lets them in, and
remembers that laptop. For any other the person is asked, once per laptop. After three times no, the page says no
by itself until it is reloaded.

Both screens show the same three figures, worked out from what both sides showed. Because of the hashes nobody can
choose theirs to fit, so one try in 900 would match by chance. They are for telling by phone whether it is really them.

While someone is being asked, neither side gives up or rejoins. Someone at the door takes nobody's seat: the rules
below run at `hello`, and before anyone is asked the room only looks whether there would be a place. The seat belongs to a
client id *and* a laptop. A page from before there was a door says `hello` at once; it stays out, and the lobby says that
it has to be reloaded.

### Seats and phases

- **Exactly two, and who gets the seat** (the place of the other person). Each side decides when
  someone says hello:
  1. The seat holder's client id, from the same laptop: that person on a newer link takes over their own seat.
  2. Never someone with this side's own role while the seat holds the other role.
  3. If the seat holds this side's own role (two viewers or two hosts: no pair), someone with the other
     role takes it at once. The one dropped gets `room-full` on its live link, which means "keep
     looking" (`peer-left`, reason `room-full`): it rejoins signaling after the usual backoff.
  4. Otherwise a newcomer gets the seat only once its holder has been silent for 3.5 s (aliveSilenceMs),
     also while this side is reconnecting: the seat is kept for the person who just dropped.

  So a working pair always stays together, and a reload always gets its seat back. Anyone else is
  answered with `room-full`; they try once more about 4 s later (the person they would replace may be
  gone without a `bye`), then see `room-full` (`rejected-us`) and stop. The two inside each see
  `room-full` (`rejected-other`, with the name; the one who turned them away tells the other with
  `turned-away`). A `room-full` from someone other than the person this side is waiting for does not
  count. Known quirk: when hellos cross, the person turned away can show `peer-connected` for a moment
  before `room-full`.
- **No way through**: `room.near` (event `near`) says what is known of the other side while there is no link. `there`:
  a new part of their handshake came over the relays. `blocked`: a handshake led nowhere (trystero gives up after
  23 s). `no`: neither for 80 s. What relays send again counts once, and for 65 s after a link ended nothing counts,
  because relays keep a gone page's last words for a minute. Both sides fail at the same moment, so the viewer
  starts again 2.5 s after the host, and not at all when it hears the host's new try by then (`retry-held` in the
  log). `tryAgain()` starts over at once in the same room, so a movie already chosen stays chosen.
- **Reconnect**: when the link drops without a `bye` (channels close, the connection fails, or 20 s of
  silence), the room emits `link-lost`, rejoins signaling after about 2 s if nothing else is connecting,
  and keeps retrying. Each link has fresh session ids, so frames of the old link cannot mix in. Outstanding
  requests of the old link fail with reason `link-lost` (partial windows are dropped), and everything the
  other side had asked of this side is void (`cancelled` with `all: true` and that link's number). When
  the same person is back the room emits `link-restored` (and `peer-connected` with `restored: true`):
  ask again for what is still needed.
  A drop that takes the network with it also takes the relay connections, and trystero's own retry of a
  relay socket doubles on every failure (3.3 s, 6.7 s, 13 s ... up to a minute): after a 10 s outage the
  relays came back 1 to 18 s after the network did. So from the drop until linked again (up to 10 min)
  the room looks at the relays every 250 ms, and while all are down it wakes them every 1 s (every 5 s
  after the first minute; `Signaling.wakeRelays`, trystero's `setRelayConnectivity`; not while the
  browser says it is offline, as trystero waits for `online` then). Once they are back, the attempt
  carries on. The first handshake after the network returns can still hang until trystero gives up on
  it 23 s later. The drop check shows the host's first connection stuck at "connecting" until a fresh
  attempt links within a second; most likely it answered an offer from before the drop, sent again by a
  relay because trystero subscribes from 60 s back. So if the room is not linked 2 s after the relays
  came back it rejoins signaling, at most three times, every 4 s; the viewer starts 1.5 s later than the
  host, so the two never rejoin together (each would cut the other's handshake). The side whose
  handshake hangs is the one that answers, which depends on trystero's random peer ids, so either may
  be the one whose rejoin helps. The log shows `relays` (open/total, on change), `relay-wake` and `relays-back`. A
  relay that is down while the link is fine is left alone. If only the other side noticed the drop and comes back while the
  old link still looks alive here, this side also gets `link-lost` (reason `replaced by a newer link`)
  before `link-restored`. After 60 s without them, `peer-left` (reason `lost`). The `bye` sent by
  `leave()` means `peer-left` (reason `bye`) at once and frees the seat. The `bye` a page sends on
  `pagehide` (closed or reloading; it cannot tell which) carries `page: true`: `link-lost` (reason
  "their page was closed or reloaded"), the seat is kept as for a drop, and `peer-left` (reason `bye`)
  follows if they are not back within 10 s (pageGoneMs).
- **Events** (`room.events.on(type, fn)`): `status` (`waiting`, `connecting`, `connected`,
  `reconnecting`, `room-full`, `elsewhere`, `left`), `elsewhere`, `taken-over`, `peer-arrived`, `peer-connected`, `peer-left`, `link-lost`,
  `link-restored`, `room-full`, `connection-kind` (direct or relayed, IPv4/IPv6, from `getStats()`),
  `retrying`, `error` (`decrypt-failed` = someone in the room has another passphrase,
  `version-mismatch`, `role-conflict`, ...), and from the current link: `request`, `cancelled`,
  `window`, `window-failed`, `message`, `rtt`.
- **Calls** (they go to the current link): `request(indexes, { urgent })` returns request ids (all or
  none; null when not linked or over the 64 outstanding; an index that is not an integer from 0 to
  2^31 - 1 throws a `RangeError`, since the other side would drop the whole request); ids never repeat within a room, so a late
  `cancel` cannot hit a request made after a reconnect. Each ends in `window` (`{ id, index, bytes, ms,
  maxGapMs }`) or `window-failed` (`{ id, index, reason }`). `cancel(ids | 'all')`. The host answers each
  `request` event (`{ id, index, urgent, link }`) by passing it back: `supply(request, bytes)` or
  `failRequest(request, code, message)` (code and message are cut to 64 and 500 characters, so the
  answer always arrives). Both return false when the request can no longer be answered (cancelled, or
  asked on a link that has ended): an answer never reaches another request. `send({ t, ... })` sends an
  extension message; false when not linked or when its JSON is over 16 KiB (the other side would drop
  it). `setMaxRate(bytesPerSec | null)`: positive and finite, or null; anything else throws a
  `RangeError`; kept for later links. `limitRate(name, bytesPerSec | null)`: a named extra ceiling (voice
  uses `'voice'`); the link sends at most the lowest of the named ones and `setMaxRate`'s (or the
  scheduler's default ceiling when `setMaxRate` was never called); null removes that name's; kept for
  later links. `baseMaxRate()` and `effectiveMaxRate()` say what is in force. `media()`: the current
  link's `MediaConnection`, or null. `stats()`: phase, peer, attempt, relays, connection kind, control
  priority, the link's number, and the link's RTT (last and max over 10 s), send/receive rate,
  bufferedAmount (and the highest seen), bytes in flight and their limit, flow-control mode, measured
  bandwidth, minimum RTT and queue estimate, pacing rate, queue length and bytes, outstanding requests,
  frames and control messages dropped.

### Protocol v1

Every control message is JSON with `v: 1` and a type `t`. A message with another `v` is reported once
as a version mismatch (event `version-mismatch` on the link, `error` with code `version-mismatch` on the
room, and an `error` message back) and not acted on. Anything malformed, too long or of an unknown type
is dropped and logged (the first 20 per link), never thrown.

| `t` | Fields | Direction / meaning |
| --- | --- | --- |
| `hello`, `hello-ack` | `client` (hex id, per tab), `name`, `role` (`host` or `viewer`), `sid` (this side's session id) | Handshake. |
| `ping`, `pong` | `n`, `ts` | Once a second; RTT. |
| `req` | `items: [{ id, index }]` (1 to 256), `urgent` | Ask for windows. Ids are the asker's, non-zero, never repeated within its room. |
| `cancel` | `ids`, `all` | Cancel some or all of the asker's requests. |
| `window-done` | `id`, `index`, `bytes`, `sha256` (hex) | After the window's last frame. |
| `progress` | `bytes`, `lanes?` (`[lane, bytes]` pairs, at most 64) | Receiver to sender: total bulk bytes received on this link, and on each lane (flow control). |
| `lane` | `k` (`offer`, `answer`, `ice`, `gone`), `n` (the lane), `sdp?` | Sets up an extra connection for the movie. A page that does not know it drops it, and the movie stays on `bulk`. |
| `error` | `code`, `message`, `id?` | With an id: that request failed (for example `not-found`, `queue-full`, `too-large`). |
| `room-full` | | You are the third person (or, on a live link seconds old: this side took someone who was waiting longer; keep looking). |
| `turned-away` | `client`, `name` | To the other person inside: this side turned someone away. |
| `bye` | `page?` (`true`: the page is going away, closed or reloading) | Leaving. |

Later types (sync, chat) are extensions: `{ v: 1, t: 'chat', ... }` with a validator registered in
`RoomOptions.extensions` (`Map<type, (msg) => boolean>`); they arrive as `message` events. An older v1
peer drops types it does not know, so adding one does not break v1.

**Bulk frames**: one data channel message each, at most 64 KiB: a 28-byte header (little-endian) and the
payload. Every chunk carries 65,508 bytes except the last.

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 2 | magic `0x5350` ("PS") |
| 2 | 1 | version (1) |
| 3 | 1 | flags (0) |
| 4 | 4 | session id (the receiver's `sid` for this link) |
| 8 | 4 | request id |
| 12 | 4 | window index |
| 16 | 4 | chunk index |
| 20 | 4 | chunk count (must equal ceil(total / 65,508), at least 1) |
| 24 | 4 | total length of the window |

The receiver keeps only frames with its own session id and a request id it has outstanding; it
allocates a window's buffer once, from the first frame's total length; frames may arrive in any order and
twice (they come over several connections);
`window-done` may come before or after the last frame (different channels). The window is delivered as
one `Uint8Array` once length and SHA-256 match. SHA-256 (SubtleCrypto) rather than CRC32: built in, runs
off the main thread, and catches a mixed-up window as well as corruption.

**Limits**: window at most 64 MiB (so at most 1,025 chunks); frame at most 64 KiB; control message at
most 16 KiB of JSON (a longer one is not sent: `send()` returns false); 256 items per `req` or
`cancel`; names 64 characters; error code 64 and message 500 characters; window index up to 2^31 - 1.
Receiver: 64 outstanding requests, 256 MiB being assembled in total (more fails with reason `limit`).
Sender: 256 queued requests (more get `error` `queue-full`).

### Lanes: many connections for the movie

Chrome's data channels run SCTP, which halves its speed after every lost packet. Over a line that loses
0.03 to 0.3% of its packets (Wi-Fi, 5G), one connection carries 3 to 17 Mbps however fast the line is, and
a 4K movie needs about 20. So, once linked, the two sides make 16 more connections straight to each other
(`LANE_COUNT`; the offers go over `control`, nobody else is needed) and the movie's frames go over all of
them. Control messages and voice stay on the first connection, which then carries no movie.

- A frame goes to the lane that will be done with it first. A lane that confirms nothing for 0.5 s plus
  four round trips gets nothing new, and what was on its way there is sent again on others; so is
  everything on a lane that is gone, which is replaced after 1 to 30 s. With no lane left, `bulk` carries
  on.
- The pace of all together starts at 24 Mbps and grows while the ping on `control` shows no queue: held
  above 40 ms, lowered above 80 ms, at most the 120 Mbps ceiling. After a dead moment, in which next to
  nothing got through, it climbs back fast to 70% of what the line did before.
- Measured with `scripts/link-check.mjs` over pretend lines, one connection against 16: 0.3% loss 6 and
  42 Mbps; 0.1% loss at 100 ms 7 and 45; a 5G line 4 and 45. About 60 Mbps is the most either way on a
  thin laptop: Chrome does all of WebRTC on one thread, and it is full then.
- That thread also does voice, which arrives about 0.1 s later while the movie goes flat out. So once a
  minute is loaded on the other laptop, the movie eases off to 1.6 times what it needs, until less than
  40 s is loaded (`watch/easy.ts`; a jump ends it at once).

### Sending: queue and flow control on `bulk`

`SendScheduler` keeps windows in request order; `urgent` requests (seeks) go before everything not
urgent, even a half-sent window. A window whose bytes are not supplied yet is skipped until they are.
Cancel removes queued frames at once; what is already in the channel (up to about 1 MiB) still arrives
and is discarded by the receiver. Every frame must pass three limits:

1. `bufferedAmount` stays at or below 1 MiB (refills on `bufferedamountlow` at 512 KiB), so a control
   message never waits behind more than that in the channel.
2. Bytes in flight (sent but not yet confirmed by the receiver's `progress`, sent every 50 ms or 1 MiB
   while data arrives) stay under max(128 KiB, bandwidth x (minimum RTT + 150 ms)): a bound in time,
   about 100 ms of queue plus the 50 ms confirmation interval on top of the round trip, at any rate.
   Chrome moves data from `bufferedAmount` into its SCTP stack faster than the network carries it, so
   `bufferedAmount` alone does not bound the queue; the receiver's confirmations do.
3. Pacing (token bucket) at the current rate. Credit builds up only while the pacer is what holds the
   sender back; time blocked by limit 1 or 2, or with nothing to send, earns none. So when such a limit
   lifts (the end of probe-rtt, a drained buffer) sending resumes at the pacing rate, not in a burst: in
   the tests, the most handed to the channel at one instant is 3 frames (192 KiB), at 28 and 100 Mbps
   and across probe-rtt exits (it was up to 100 ms of the rate, 1.3 MiB at 100 Mbps).
   Ack clocking: bytes confirmed while blocked earn credit at once (at most 2 frames), so a confirmation
   that frees the in-flight bound sends again without waiting for a timer. A hidden tab's timers fire
   once a second: when a credit timer comes back over 50 ms late and nothing is in flight, one frame goes
   at once, so there is always a confirmation coming to clock the next send. In the tests (sender
   timers on whole seconds, from the start or after 10 s), a hidden sender keeps 99 to 100% of the link
   rate at 28 and 100 Mbps, one-way 5 and 15 ms (a visible one 97%); there a batch is what one 50 ms
   confirmation allows (up to about 60 ms of the rate), since nothing else wakes the sender.

The measurements are taken so that a standing queue cannot inflate them:

- **Data RTT**: from handing a frame to the channel to the `progress` that confirms it (the sender
  notes when each frame left).
- **Minimum RTT**: the lowest data RTT (the control ping RTT until there is one). It only goes down
  between probes. If it was not seen again for 10 s, the sender enters **probe-rtt**: at most 128 KiB in
  flight for 200 ms, so any queue empties, and what that shows becomes the minimum (higher or lower).
- **Bandwidth**: the highest delivery rate (confirmed bytes per second over about 400 ms) of the last
  2 s; a sample taken while there was too little to send only counts if it is higher.
- **Queue**: the latest data RTT minus the minimum (or the age of the oldest unconfirmed frame, when
  nothing was confirmed in an interval).

Every 200 ms the sender picks a mode: **startup** (gentle start at 8 Mbps, doubling while the pacer is
the limit, meaning the interval sent at least 75% of what the rate allowed, and the queue is under
40 ms; reaching the ceiling ends it), **steady** (1.25x per step under the same condition; a queue
over 40 ms or a full channel buffer holds the rate at 0.9x the bandwidth until it is gone), **drain**
(a queue over 120 ms: the bandwidth is reset to what was just delivered, which is the link's capacity
while a queue stands, and the rate drops to half of it until the queue is down to about 50 ms) and
probe-rtt (afterwards the rate from before the probe, through the pacer). A stall (a queue while under 1 Mbps got through) restarts from 8 Mbps, as does the next
window after 5 s with nothing to send. The exception is an urgent window (a seek) after at most 60 s
of idle time (`idleMemoryMs`). It starts at half the bandwidth measured before the pause
(`urgentResumeShare`, never below 8 Mbps), then ramps as usual. In the tests, a 10 MB seek window
after 6 s idle at the 120 Mbps ceiling took 1,275 ms from the gentle start and takes 765 ms now. Default ceiling 120 Mbps (`maxRateBps`, null for none): in the
two-tab test, ramping to ~256 Mbps made Chrome's SCTP stack go quiet for 0.5 to 3 s (bulk and control
alike); capped, it never did.

In the tests, 60 s of sustained sending into a bottleneck the sender cannot see (the channel takes
everything at once, as in Chrome; only confirmations show the rate) keeps bytes in flight at about
175 ms of the link rate at 28 Mbps and about 160 ms at 100 Mbps, with no creep, and delivers 98% and
97% of the link rate.

Known transient: when the link rate drops suddenly (say 100 to 28 Mbps), the queue can reach about
0.5 to 0.7 s for 1 to 2 s, until the 2 s bandwidth maximum ages out; steady state is at most about
200 ms. A progress total above what was sent (a peer counting bytes it should not) is taken as
"everything sent arrived", once logged: the error is bounded and sending never stops.

Known issues (not fixed yet):
- A browser with neither Web Locks nor BroadcastChannel cannot tell its tabs apart: a duplicated tab
  keeps the same client id, and the two tabs replace each other's link over and over. Chrome and
  Safari 15.4+ have both.
- If a reloading page's old page holds its lock for over 500 ms, the new page takes a new client id and
  drops the seat: it gets back in as a newcomer (about 3.5 s later, and not as `restored`).
- A page that leaves a room and joins it again within seconds (two tabs taking the room from each other, a
  new name) often waits 17 to 40 s for the other person: trystero knows the page by the same id and first
  waits out the old connection. A reload does not have this (a new page has a new id).
- A peer that keeps counting junk bytes in its progress over-confirms by that amount for good: the
  in-flight bound is that much looser (the pacer still limits; logged once). Only a buggy peer does this.

Wake-ups are events (`bufferedamountlow`, every control message including `progress`); the timers are
the wait for pacing credit and one every 200 ms, so a hidden tab's timer throttling barely matters
while data flows. A low `setMaxRate` in a hidden tab is paced by throttled timers (about 1 Hz) and is
bursty.

### Testing with the fake channel

`FakeWire` is one link (think: one RTCPeerConnection), full duplex, with bandwidth (bytes/s) shared by
all channels on it, one-way latency and FIFO order across its channels. `bufferedAmount`,
`bufferedAmountLowThreshold` and `bufferedamountlow` behave like the browser's; messages that reach an
end before it is open are dropped (like a pre-negotiated channel the other side has not created).
`wire.disconnect()` closes every channel on both sides; `wire.cutOneSide(0)` closes only side 0's (the
other side's stay open and nothing arrives either way). Use it with `FakeClock` (timers run only when
you advance it; `run(ms)` and `until(cond)` also let real promises such as hashing settle):

```ts
const clock = new FakeClock();
const { wire, a, b } = createFakeLink({ bandwidthBytesPerSec: 10e6, latencyMs: 20, clock });
const viewer = new Link({ ...a, self: { client: 'aaaaaaaaaaaaaaaa', name: 'V', role: 'viewer' }, clock });
const host = new Link({ ...b, self: { client: 'bbbbbbbbbbbbbbbb', name: 'H', role: 'host' }, clock });
host.events.on('request', ({ id }) => host.supply(id, bytes)); // a Link takes the id; a Room takes the request event
await clock.until(() => viewer.linked && host.linked);
viewer.request([0]);
await clock.until(() => gotWindow);
wire.disconnect(); // forced disconnect
```

For whole rooms, `FakeSignalingHub` stands in for trystero: `joinRoom(name, pass, who, { role,
signaling: hub.factory, clock })`; `hub.failNextConnects = 1` makes the next pairing fail with
`peer-connect-failed`, `hub.cutAll()` cuts every wire without anyone leaving signaling,
`hub.cutOneSide(sig)` cuts only what `sig`'s side sees (the other side's link stays open and silent, and
never hears `sig` leave), and `hub.vanish(sig)` takes a member away with no goodbye (a crash). With
`mediaPair` in the hub's options (voice's `fakeMediaFactory(clock).factory`) every pairing's channels
also carry a fake media side. See `src/net/*.test.ts`.

## Streaming

`src/stream/`: the host's browser has the MKV; it serves the stream header and ready-to-play windows to
the viewer over the room, and plays its own copy from the same windows.

### WindowProvider

Every consumer of windows uses one interface (`stream/provider.ts`):

```ts
interface WindowProvider {
  header(): Promise<StreamInfo>;            // { header: StreamHeader, encoded: Uint8Array, streamId: string }
  get(index: number, opts?: { urgent?: boolean; signal?: AbortSignal }): Promise<SinkWindow>;
}
```

`header()` returns the same object for the provider's life. `get` rejects with a `StreamError` (`code`:
`bad-index`, `unreadable`, `production-failed`, `closed`; `cause` keeps the original error) or, when the
signal aborts first, a DOMException `AbortError`. `LocalProvider` is the host's (over the MKV);
T8 adds a `RemoteProvider` for the viewer (over the room) with the same shape, so the player code is the
same for both.

### LocalProvider: production queue and cache

`new LocalProvider(src, plan, encoder, { cacheBytes })` or `LocalProvider.open(src, encoder)`.
The host's player and `HostStreamer` share one, so each window is produced once when both are near the
same time.

- **Queue**: one production at a time (remux plus the audio encode). Requests are taken in order;
  `urgent` ones go before everything not urgent that has not started (and an urgent ask for a window
  already queued moves it up). Two asks for one window share one production (`joined`). A request whose
  every asker aborted before its production started is dropped (`cancelled`); a production that has
  started finishes and goes into the cache.
- **One `WindowSource`, any order**: window bytes never depend on history (see [The stream header and
  the order of calls](#the-stream-header-and-the-order-of-calls)), so the host's player and the viewer
  can be at different places and any cached window is right for either: audio stays gapless across a
  seek forward, a seek back and play into cached windows. A production that does not follow the
  previous one reads the previous window again for its audio priming.
- **Cache**: produced windows, least recently used evicted first, bounded by bytes (default 256 MiB, about
  25 windows of the 2160p test movie). A window larger than the bound is not kept.
- **Header**: the first `header()` produces window 0 (the init segments carry HDR
  metadata read from it), caches it and makes the stream id. Every `get` waits for it. After a failure
  it is tried again on the next call.
- **Errors**: an index outside the table is refused before queueing (`bad-index`); a failed read of the
  file (`ByteSource.read` threw: the file is gone or changed, or the HTTP source failed) is `unreadable`;
  anything else in production (remux, encoder) is `production-failed`. The failed request gets the error
  and the queue goes on.
- **Stats** (`stats()`): produced, cache hits, joined, cancelled before production, failures, queue
  length, the window being produced, cache entries / bytes / limit / evictions, previous-window reads for priming (`prerollReads`),
  and the production rate as a multiple of realtime (movie seconds produced per second of production
  time, window 0 included).
- `close()`: queued requests reject with `closed`; a production that is running finishes. The
  `LocalPlayer` closes its provider when it is disposed or fails.

### Wire format

Both kinds of bulk object go through the room's normal request path (`request` / `supply`, see
[Net layer](#net-layer)), so they get its framing, SHA-256 check, queue and flow control.

**Header delivery**: a reserved window index, `HEADER_INDEX` = 2^31 - 1 (the largest index the protocol
allows; no movie has that many windows). The top 256 indexes (`RESERVED_INDEX_FROM` = 2^31 - 256 and
up) are reserved for such non-window objects: wire windows refuse them both ways, and the net dev test
transfer uses 64 indexes just below them (`DEV_TEST_INDEX` = 2^31 - 257). The viewer asks for it like any window (urgent); the host
answers with the **header envelope**: `"PSHE"` | u8 version (1) | 3 zero bytes | 16-byte stream id |
the encoded stream header (`encodeStreamHeader`). Chosen because it needs no new message type and no
change to the net layer, and the header (about 150 KB for the 2.5 h test movie, mostly the window table) is far
over the 16 KiB control message limit anyway.

**Stream id**: 16 bytes, shown as 32 hex characters: the first 8 bytes of SHA-256 of the encoded header
(the content: the same movie gives the same half) and 8 random bytes made by each `LocalProvider` (each
opening of the file). `decodeHeaderEnvelope` checks the content half against the header bytes. Every
window carries the id; the viewer must pass the id of the header it holds to `decodeWireWindow` (the
argument is required), which throws `StreamMismatchError` for a window of another movie or of another opening (the host reloaded or
picked the file again: fetch the header again and start over). A reopened file has the same content
half but a new random half: windows are the same bytes today, but the id still tells a viewer that the
host restarted (its cache is gone, and a changed file on disk would not change the header).

**Window** (`encodeWireWindow(index, streamId, window)` / `decodeWireWindow(bytes, { streamId, index })`),
little-endian:

| Offset | Size | Field |
| --- | --- | --- |
| 0 | 4 | magic `"PSWN"` |
| 4 | 1 | version (1) |
| 5 | 1 | flags (0) |
| 6 | 2 | audio chunk count k (at most 256) |
| 8 | 4 | window index (below `HEADER_INDEX`) |
| 12 | 16 | stream id |
| 28 | 8 | start (f64, MSE timeline seconds) |
| 36 | 8 | end (f64) |
| 44 | 4 | video segment length (more than 0) |
| 48 | 20 x k | per audio chunk: appendStart (f64), appendEnd (f64), segment length (u32, more than 0) |
| ... | | video segment, then the audio segments in order |

Only what `MseSink.appendWindow` needs is sent (`SinkWindow`); the production numbers of a
`WindowResult` stay on the host. Decoding is strict: magic, version, flags, the chunk count, finite and
increasing times (`end > start`, `appendEnd > appendStart`), non-empty segments, and the lengths must add
up to exactly the buffer's length; anything else throws `WireFormatError`. The decoded segments are views
into the received buffer (no copy).

### HostStreamer

`new HostStreamer(room, provider)` answers the viewer's `request` events on the room: `HEADER_INDEX`
with the header envelope, any other index with `provider.get(index, { urgent })` encoded as a wire
window, through `room.supply`. Errors go back with `room.failRequest(request, code, message)` (the
viewer sees `window-failed` with reason `peer-error: <code>`: `bad-index`, `unreadable`,
`production-failed`, `closed`). A `cancelled` event (the viewer cancelled, or a link ended: `all`)
aborts the matching `get`, so a request not yet in production is dropped. On `link-restored` it does
nothing special: everything produced stays in the cache, and the new link's requests are answered like
any other (the viewer asks again for what it still needs). `stats()`: windows and headers served, bytes
served, request errors (and the last one), cancelled, being answered, plus the provider's stats (cache
hits, production rate, queue length). `stop()` stops answering: every request being answered gets
the error `closed` at once (and is dropped if its production has not started), so the viewer is never
left waiting; requests that arrive after it (or before any streamer exists) go unanswered, so the
viewer's provider needs its own timeout. The provider stays open.

Known issues (not fixed yet):
- **Video DTS delay**: a window that needs deeper reordering than the SPS promises gets a larger DTS
  delay for that window only. So DTS steps back at its first keyframe and forward again at the next
  window's keyframe. MSE accepts both at keyframes (`delayIncreases` counts such windows in the
  player report).
- **Host memory**: the cache (up to 256 MiB) sits on top of the MSE buffers and the player's in-flight
  windows, and a window can be held twice: in the cache and in the SourceBuffer. That is fine on the
  Windows host; watch it in long runs.

### Dev panel

**Streaming (dev panel)** on the page:

- **Host**: join with role host, then play a movie in **Play a local movie** below (file pick, or
  **Play test movie** with `?movie=/__movie`). Once the player has the stream header, the panel serves
  the viewer from the same provider and shows the stats every second. The host's player then follows
  sync: see [Watching together](#watching-together). Requests that arrive before
  there is a movie wait unanswered. Picking another file makes a new stream (a new id).
- **Viewer**: join with role viewer, then **Start watching** (see Viewer below).
- Two tabs of one browser: add `?tabs=0` to both (the one-tab-per-room rule would park the second tab),
  e.g. `http://localhost:4173/?movie=/__movie&tabs=0` for the host and `http://localhost:4173/?tabs=0`
  for the viewer. `window.popcornStreamer` is the host's streamer, for checks from the console.

Tests (`src/stream/*.test.ts`): the wire format (round trips, every malformed case), the cache, the
provider (order, urgent, cancel, sharing, bounds, errors; every window byte-identical whether
produced in sequence, alone or after a scrambled order; seek forward, back, play through with gap-free
audio) and `HostStreamer` through whole rooms on the fake signaling hub and fake channels
(header, byte-identity with direct production for non-adjacent indexes and a jump back, urgent, cancel
before production, shared and bounded cache, errors, reconnect mid-request, `stop()` answering what
is in flight, stream-id mismatch). With `MOVIE_PATH` set:
- the header and windows near the start, middle and end through the fake link match a fresh
  `WindowSource` producing each window alone;
- seek forward, back a little and play through gives gap-free audio, identical to sequential production;
- `pipeline.test.ts` checks the same byte-identity with the real ffmpeg encoder.

## Viewer

`src/viewer/`: the viewer's browser plays the host's movie. `ViewerSession.start(room, video)` puts it
together: `RemoteProvider` (the host over the room) -> `CachedSource` (the `ViewerCache` first) ->
`ProviderPlayer` (`stream/player.ts`, the same pump and `MseSink` as local-file mode), with the
`Prefetcher` keeping the cache ahead of the playhead. `leave()` stops everything and purges the cache.

`CachedSource` returns a window from the host at once and writes it to the cache in the background;
until the write is done the window is held in memory and counts as cached. The player and the prefetch
asking for the same window share one request, one count (`fromHost`) and one write.

### RemoteProvider

A `WindowProvider` over the room. `header()` fetches the stream header (urgent) and checks it;
`get(index, { urgent, signal })` fetches a window and checks its stream id and index.

- Asking twice for the same window shares one request. An abort only cancels the request on the link
  (and on the host, before production if it has not started) when every asker has gone. Asking
  urgently for a window already asked for normally sends it again as urgent.
- At most 32 requests are on the link (the room allows 64); the rest wait here, urgent first, and go
  out as answers come back.
- A lost link (`link-lost`), a cancel from the far side or no answer within 30 s: the request is sent
  again on the next link. A partial window from the old link is dropped by the room, never used.
  Other failed deliveries (a hash mismatch) are retried up to 3 times.
- The host's errors reject with `RemoteError` (`code`: `bad-index`, `unreadable`, ...). A window from
  another stream (the host opened another file) rejects with `StreamChangedError`.
- `pending(index)` says why a window is not here yet (on the link, or waiting for the link); `stats()`.

### ViewerCache

Windows the viewer has received, in OPFS (`navigator.storage.getDirectory()`), or in memory when OPFS
is missing or fails.

- **Cap**: 1 GB by default (`capBytes`), 256 MiB in memory. The byte count is the sum of the stored
  windows' sizes; reopening recounts it from the files.
- **Eviction**, first to last: windows of another stream; windows more than 10 s behind the playhead
  (oldest first); the 10 s rewind margin; windows ahead (farthest first). The window being played and
  any window being appended (pinned) are never evicted, and a window never evicts windows nearer the
  playhead than itself (it is skipped instead, `skipped`).
- **Atomic writes**: each window is one file (`<stream id>-<index>.w`) written with `createWritable()`,
  which commits only on `close()`. Opening checks every file of the session (magic, chunk table, exact
  size) and deletes any that does not check out, so a cut write never reads back as a window. Reads
  check the size again and drop what does not match.
- **Running out of space**: on a quota error the watched windows are removed and the write tried once
  more; `events` fires `full` if that fails too, and `probe()` and `resume()` are the way back. Any
  write error that stays moves the cache to memory: `stats().storage` becomes `memory`, `stats().degraded` says why ("disk full"), and
  `events` fires `degraded`. Playback goes on.
- **Purge**: on leave, at the end of the movie (the prefetch then rests until a seek), after a fatal
  player error, and when the page goes away (`pagehide`: the session directory's delete is started at
  once without waiting for writes; best effort, the browser may stop the page first). For a tab closed in
  the middle, `viewer/cleaner.ts`, a service worker without a `fetch` handler, outlives the page: told
  goodbye on `pagehide` (`viewer/leaving.ts`), it waits until the page's lock is free and removes that
  session's directory (`night-movie.mjs maker close` checks it on a profile on the disk). What quitting
  Chrome or a crash still left is removed by the **sweep at every app load** (`ViewerCache.sweep()`, called
  from `main.tsx` on every page, host or viewer), and again when a viewer opens its cache. Each session has
  its own directory `popcornsync-viewer/s-<id>/` and holds the Web Lock `popcornsync.viewer-cache.<id>`
  for its whole life (the same approach as `net/tabs.ts`). Opening removes every other session's
  directory whose lock it can take (that tab is gone), while holding the lock, and leaves alone the ones
  whose lock is held (a live tab). Without Web Locks it asks the other tabs over a BroadcastChannel and
  removes only directories nobody answers for.

### Prefetch

`Prefetcher.update(movieSec, seek)` runs on every playhead change: it keeps the windows from the one
playing to `PREFETCH_AHEAD_SEC` = 20 minutes ahead in the cache, as far as the cache has room (1 GB is
about seven minutes of a 20 Mbps movie), at most 8 being fetched at once, always the nearest missing.
MseSink keeps 30 s appended (`AHEAD_SEC`); during a link outage the player keeps appending from the
cache. On a seek it cancels what is not among the nearest missing at the new place, even if that is still
ahead, and asks for the first two windows there urgently. The room is counted from the playhead on, so an
old spot further on (after a jump back) makes way. A window on its way is not asked for again
just because it is slow (`requestTimeoutMs`): only when nothing comes in. A short rewind inside
the cache (or still in MSE's 10 s back buffer) plays with no requests. A window that failed is not
asked for again for 5 s. A window the cache had no room for (`noRoom`) is not prefetched again, nor
anything after it, until the playhead enters another window or seeks (room may have freed); the
player still gets such a window straight from the host.

### Player states

`ProviderPlayer` reports `loading`, `playing`, `paused`, `waiting` (with a reason: the link is down,
the window is on the link, or waiting to be sent, or a retry), `seeking`, `ended` and `error` (the
message). Each finished wait is kept in `waits` (movie time, length, and the most specific reason seen
during it).

When the player's window fails, it is asked for again after 1, 2, 4 and 8 s (`RETRY_DELAYS_MS`; a
seek ends the wait early), shown as waiting with the reason. Only a permanent error ends playback:
`RemoteError` `bad-index`, `StreamChangedError` (the host opened another file), or the fifth failure
in a row. `production-failed`, `closed`, `unreadable` and bad deliveries are retried.

### Viewer dev UI

In **Streaming (dev panel)**, join as viewer, then **Start watching**. You get:
- the video;
- the shared controls (see [Watching together](#watching-together));
- **Back 5 s**, through sync too;
- the player state, the cache (storage, bytes of the cap, windows, evictions, what opening cleaned
  up), where windows came from, the link, recent waits.

**Stop watching** purges the cache; leaving the room does too. **List storage** shows everything the
app keeps in this origin (`listAppStorage()` in `viewer/storageCheck.ts`: OPFS paths, IndexedDB,
Cache Storage, localStorage and sessionStorage keys); `movieDataEntries: 0` means no movie data is
left. `window.popcornViewer` is the session, for checks from the console. `?hdr=ignore` plays even
when the browser says it cannot do HDR.

Tests (`src/viewer/*.test.ts`): the cache on an in-memory OPFS (byte count and reopen, eviction order
under the cap sparing the played and appended windows, cut writes, a quota error, purge, crash leftovers
removed while a live tab's are kept, with locks and with the BroadcastChannel); `RemoteProvider`,
`CachedSource` and `Prefetcher` through whole rooms against a real `HostStreamer` (byte-identity,
de-duplication, abort, the outstanding limit, reconnect mid-window, no answer, typed errors, a changed
stream, prefetch ahead, a rewind with no requests, a long seek cancelling and asking urgently; no
request storm when a window does not fit, the 60 s lead, the player and the prefetch sharing one
request, the player not waiting for a write, rest after the end, the retry policy; the app-load sweep
and the pagehide purge). With
`MOVIE_PATH` set: windows near the start, middle and end, with seeks and a rewind from the cache,
byte-identical to direct production.

Known issues (viewer):
- Request timeouts start when a request is sent, not when its bytes start coming. After a seek on a
  slow link, requests at the back of the net layer's queue can time out before they start and are sent
  again (no bytes are wasted, as they had not started).
- Without Web Locks (the BroadcastChannel fallback), a live tab that does not answer the probe within
  150 ms loses its cache directory; its writes then fall back to memory. If taking its own lock fails,
  a session runs without one and can be swept the same way. Chrome has Web Locks.
- The spikes share the app's origin on Pages: `spikes/connection` keeps `popcornsync-connection:*` keys
  (a passphrase among them) in localStorage. `listAppStorage` lists them and does not count them as
  movie data.
- Quitting Chrome or a crash in the middle of the movie ends the cleaner too: up to the cache's cap stays
  until the site is opened again, or until Chrome throws it away itself. The movie is stored in a storage
  bucket of its own (`viewer/opfs.ts`) that expires 6 hours after a page last had it, and Chrome
  deletes what has expired about 5 minutes after any site first stores something, this one open or not
  (`leftovers-check.mjs`).

## Sync

`src/sync/`: what keeps the two players together. It is pure logic (no DOM, no MSE) and runs on an
injected `Clock`. `SyncSession` sits between a player (`PlayerPort`) and the room's extension messages.
It works out what the player should do and emits notes and a view for the UI.

### Modules

| File | Role |
| --- | --- |
| `clock.ts` | `SharedClock`: NTP-style offset to the host's clock; `sharedNow()`, `errorBound`, `ready`, round trips. |
| `state.ts` | `PlaybackState`, `SyncAction`, `applyAction`, `foldActions` (the arbitration), `expectedPosition`, `stateDigest`. Pure. |
| `messages.ts` | The `sync` extension messages, `parseSyncMessage` (validates, never throws) and `SYNC_EXTENSIONS` for `RoomOptions.extensions`. |
| `drift.ts` | `DriftController`: rate nudges and hard seeks from (actual - expected) samples. Pure. |
| `notes.ts` | Note data (`SyncNote`), `noteText` (the microcopy wording), `formatTime`. |
| `session.ts` | `SyncSession`, the coordinator, and the `PlayerPort` interface. |
| `sim.ts` | Test only (not exported): `SimPlayer`, `SimNet`, `SkewedClock`, `createPair`, seeded `rng`. |
| `index.ts` | Public exports. |

### Shared clock

- The host's clock is the shared timeline. The host's `sharedNow()` is its own clock (always ready).
  The viewer's is its own clock plus the estimated offset.
- Both sides send a sync `ping` (t0) and get a `pong` back (t1, t2 stamped on the other side's clock).
  The answer comes back at t3. From those, offset = ((t1 - t0) + (t2 - t3)) / 2 and
  delay = (t3 - t0) - (t2 - t1). Whatever the asymmetry, the true offset is within delay / 2 of the
  sample.
- Estimate: the lowest-delay sample of the last 16 that is at most 30 s old (minimum-RTT filter).
  Error bound: its delay / 2, plus 100 ppm of its age, plus 0.5 ms.
- Ready: 4 samples since the last reset, and either a bound of at most 30 ms or 10 samples (a long
  link never gets a small bound). Until then pings go every 100 ms, then every 1 s.
- Clock jumps:
  - A sample that disagrees with the estimate by more than both bounds allow is impossible unless a
    clock jumped. One such sample makes the clock not ready at once, so drift correction stops. A
    second that agrees with the first confirms the jump, and the estimate restarts from those two.
  - Jumps smaller than the round trip show up instead as 5 samples in a row shifted the same way by more
    than their extra delay can explain (plus 5 ms). These also restart the estimate.
  - Samples with a negative delay, or answering an unknown or expired ping, are dropped.
- Never back to 0: when the samples age out (a split over 30 s) or are reset, the last estimate is kept,
  its bound keeps growing with its age, and the clock is not ready until fresh samples come.
- On every `linkUp()` the clock wants one fresh sample that agrees before it is ready again (the other
  clock may have jumped while apart: a laptop asleep).
- A new page on the other side (a reload: a new actor id in its `ping`/`pong`) has a new clock origin.
  The samples are reset, and a fresh estimate is ready after about 4 fast pings.
- While the viewer's clock is not ready and it is linked, its presses wait (they run once it is ready).
  Its `status` says it cannot play (`why: 'clock'`), so the host never starts a release the viewer
  cannot time.
- The host's clock is the reference, so T12 must give the session a monotonic clock:
  `performance.now()`, as `realClock` does.

### State, actions and the last-action-wins rule

- State: `{ playing, pos, at, hold, cd, ver, ep }`. `pos` is the position in seconds at shared time
  `at`. The rate is always 1.
  - `playing` is what the people chose. A `hold` (`buffering`, `seek` or `link`, and who asked for
    it) stops the movie for both without changing `playing`.
  - `cd` marks a start that is a "Back in 2" countdown.
  - The movie is running when `playing && !hold && now >= at`. It is then at
    `pos + (now - at) / 1000`.
- An action: `{ by, r, n, kind, press, eff, sys, to?, from?, pos?, why?, cd? }`.
  - `by` is a random actor id per session (page), so counters never repeat after a reload.
  - `r` is the role, `n` a per-actor counter from 1, and `press` the shared time it was pressed.
  - `eff` is when it takes effect. For play, pause and seek: `max(press, now) + lead`, where
    lead = recent max RTT / 2 + 80 ms, kept within 120 to 500 ms (250 ms before any RTT is known). So
    both sides apply it at the same shared instant. A hold applies at once. A release applies after
    the lead, or after 2 s with the countdown.
  - Kinds: `play`, `pause`, `seek` (by people), `hold` and `release` (by the logic; `sys: true`;
    the host's "keep watching alone" is a release by a person).
- **Arbitration**: the state is the fold of a base snapshot and the log of actions, sorted by
  `press`. The tie-break is `by` (string order), then `n`. Same base and same set of actions gives the
  same state on both sides, bit for bit, whatever the arrival order. Actions are deduplicated by
  `(by, n)`. So crossing, late and duplicate messages all converge. The last pressed action is the one
  the movie ends up following, and earlier ones still shape the state where they come first.
  - `play` from paused starts at `eff` from the paused spot. While playing, it only moves a start
    that is still to come to earlier (Space during the countdown).
  - `pause` stops where the movie is at `eff`.
  - `seek` sets the position. While playing, it also holds both (`seek`) until both have the new spot.
  - `hold` freezes at the holder's own player position (or where the state says, if it was not
    running).
  - `release` lifts the hold. The movie starts at `eff`.
- An action pressed at or before the base's `since` is stale and ignored. Every tick, actions older
  than 30 s fold into the base (`since` moves up).
- An action from the other side pressed more than 3 s (plus the error bound) ahead of this side's
  shared clock was stamped on a wrong clock. It is refused (counted as `future`), and the state check
  heals the difference.
- Adopting a resync snapshot replaces the whole log. Entries from before it may be on another page's
  timeline (a reload), so none are kept. Anything pressed later arrives as a new action.
- `ver` is the base version plus the number of actions folded on top. `ep` is the resync epoch.
- **State check**: every host ping carries `{ ep, ver, h }` (FNV-1a of the state). If the viewer's
  differs for at least 3 pings and 2.5 s, the viewer asks for a resync, and the host's state wins. This
  covers a lost message: the actions are reliable on the real channel, so it does not happen in
  practice.

### Messages

One extension type, `{ v: 1, t: 'sync', k, ... }`. Register `SYNC_EXTENSIONS` in
`RoomOptions.extensions`, and pass each `message` event with `t === 'sync'` to `session.receive()`.
That validates again and drops (and counts) anything malformed. It never throws.

| `k` | Fields | Meaning |
| --- | --- | --- |
| `ping` | `by` (sender's actor id: a new one means a new page), `id`, `t0`, `ack` (`{ by, n }`: the highest action number seen from that actor, or null), `dig` (`{ ep, ver, h }`) | Clock sample request, every 1 s (100 ms while converging); acks; state check. |
| `pong` | `by`, `id`, `t0`, `t1`, `t2`, `ack` | The answer, stamped on the answerer's own clock. |
| `action` | `a` (the action above) | One action. |
| `status` | `by`, `seq`, `waiting`, `why` (`seek`, `data`, `clock` or null), `ep`, `ver` | "I can (or cannot) play at the state of this version". Sent on change and every 2 s. Older `seq` ignored. |
| `resync` | `snap` (`{ st, since }`), `changed`, `fresh`, `cause` (`link` or `mismatch`) | Viewer to host: on every (re)connect, and when the states disagree. Resent every 1.5 s until answered. |
| `state` | `snap`, `cause`, `kept` (the viewer's own state was chosen) | Host to viewer: the state both carry on from (a new, higher epoch). An older or equal epoch is ignored. |

Limits: times within ±1e15 ms, positions 0 to 1e6 s, counters safe integers, an action's
`eff - press` from 0 to 10 s, actor ids of 4 to 32 characters in `[0-9a-z]`. An action that claims to
come from this side's own role or actor id is dropped.

### (Re)connect and the split rule

On `linkUp()` the viewer sends `resync` with its state and two flags:

- `changed`: it has a user action the host has not acknowledged.
- `fresh`: it never had a state.

The viewer queues its own user actions until the answer comes. The host decides, makes a new epoch
from `since = now`, adopts it and sends `state`:

- **The host's state wins**, except in two cases:
  - Only the viewer changed something during the split (viewer `changed`, host not), and the viewer
    was not "dropped out": the viewer's state wins.
  - The host is fresh (it reloaded with no state) and the viewer is not: the viewer's state wins.
- After "dropped out", the host always wins: someone who comes back joins at the host's spot.
- When the chosen state is running (the host kept watching alone), the host holds it at its own
  player's position, so the viewer can fetch the spot first. The hold is a `seek` hold, so play goes
  straight on with no countdown (flow 3). A chosen state that is not running is re-anchored at the
  host's `now`, since the viewer's `at` may be on an old timeline.
- When the viewer had changes of its own (`changed`) and they were not kept, the viewer gets an
  `undone` note: "You and Sam both changed something while disconnected, so Sam's choice was kept".
  This wording is mine; it is not in microcopy.md.
- On a reconnect (not the first connect), both sides note "back", with how far the person who was away
  jumped.

### Coordinator behaviour

- **Buffering**: a player that waits while the movie runs holds both after 0.8 s (`buffering`, at
  its own position, `who` = that side). Nothing shows before that. A side reports `waiting` in
  `status`. A side that could play but has little loaded still counts as waiting while held: less than
  1 s after a jump, less than 6 s after "catching up" (or it would stop again at once), for at most 8 s.
  Once both report ready for the current `ep`/`ver`, the host releases. The release has the
  2 s countdown when the hold was not a seek and the people want to play.
- **Seeks**: waiting caused by a seek the session made (a person's seek, a resync jump, the hold's
  seek-back) is "seeking", never "catching up":
  - A seek while playing holds both (`seek`) straight away.
  - A play that starts while that side is still fetching holds at once (no 0.8 s, no card).
  - Both start together after the lead, with no countdown.
  - Hard seeks by the drift controller count as ordinary waits.
  - A seek's refetch still waiting after 10 s becomes a `buffering` hold: "catching up", with the
    reason and choices, and the countdown when it ends.
- **Link loss** (`linkDown()`): each side holds (`link`) by itself while the people want to play.
  - The hold is at the current spot, or at the moment last heard from the other side if that was over
    3 s ago (a late notice).
  - In the tests, with one side noticing 5 s late, the two paused 155 ms apart. The resync then puts
    both on the host's frame.
  - After 60 s (or at once on `peerLeft()`) the view is `dropped-out`. The host's choices are `wait`
    and `alone`; the viewer's is `wait`.
  - `wait` keeps listening, with no limit.
  - `alone` (host only) releases at once and the host plays on. When the viewer comes back, it joins at
    the host's position: hold, both ready, play (no countdown).
- **End of the movie** (`PlayerPort.duration()`): when the movie reaches the end, the host stops both
  there (a pause at the duration) and the view is `ended`. Within 0.25 s of the end, `waiting` is
  ignored (a player has no data after the end) and drift is not corrected. Play at the end starts
  again from 0.
- **Space during the countdown** (`togglePlay()`) is a `play` action, which starts at once.
- **←/→**: `nudge(±10)` on key-down and on each key repeat, and `nudgeEnd()` on key-up. The steps add
  up, and one seek goes 400 ms after the key-up, so quick taps add up too. Without a key-up it goes
  1.5 s after the last step, which is longer than any OS key-repeat delay (Windows: 500 ms).
  `pendingSeekTarget` shows where it will go.
- **Notes** (`note` events, as data). A note with the same `id` replaces the earlier one:
  - Who did it: `{ kind, who: 'you' | 'them', at, from? }`.
  - "Just after": the other person acted less than 1 s before. That person's action is in
    `justAfter`, and each side words it from its own side. If the earlier action arrives late, it
    updates the winner's note.
  - Merging: the same person and the same kind within 1.5 s updates one note. For jumps it becomes
    `merged` ("jumped back 20 s").
  - Back: `{ jumped, missedSec }`. Undone: `{ type: 'undone' }` (viewer only, above).
  - `noteText(note, peerName)` gives the microcopy strings. The viewer-side "You missed ..." wording
    is not in microcopy.md yet.
- **View** (`view` events): `phase` (`paused`, `playing`, `starting`, `countdown`, `seeking`,
  `catching-up`, `reconnecting`, `dropped-out`, `ended`), `waiting` (who, for catching up), `heldSince`
  (for "after 10 s"), `startsAt` (shared ms, for the countdown), `choices`, `waitingForPeer`, `solo`,
  `linked`, `clockReady`.

### Drift controller

Every 250 ms while the movie runs, the clock is ready and the player is not waiting (and from 0.5 s
after a start), the session takes a sample: actual - expected.

- The drift used is the median of the last 5 samples. Each sample is first moved forward by the
  correction the rate has applied since it was taken, so the median does not lag behind a correction
  and overshoot.
- Up to 40 ms: nothing.
- From 40 to 250 ms: a rate change against the drift.
  - Size: 0.25 × drift per second, between 1% and 5%, in 0.5% steps.
  - The rate changes at most once a second.
  - The correction ends as soon as the drift is under 12 ms or changes sign.
- Over 250 ms (a stall left this side behind): a hard seek, then 750 ms before the next sample.
  - The seek goes to the expected spot plus how long a seek leaves this player waiting. The session
    learns this from its drift seeks (starting at 50 ms).
  - A hard seek ends the episode, so the small correction after it does not count as a reversal.
  - This catches up within about 1 s after a stall, instead of 3 to 17 s at 5%.

The 40/12 ms hysteresis and the lag compensation keep it from hunting. Within 0.25 s of the end there
is no correction.

### Wiring

`src/watch/` does this for the real players: see [Watching together](#watching-together). The
interface and the calls it makes:

```ts
interface PlayerPort {
  position(): number;              // media seconds, read now
  readonly waiting: boolean;       // cannot play here: no data yet, or a seek settling; must turn true
                                   // synchronously inside seek() (like video.seeking) until it can play
  play(): void; pause(): void; seek(sec: number): void; setRate(rate: number): void;
  onWaitingChange(fn: (waiting: boolean) => void): () => void;
  duration(): number | null;       // the movie's length in seconds (from the stream header), null if unknown
}

const session = new SyncSession({ role, clock: realClock, player, send: (m) => room.send(m) });
room.events.on('message', (m) => m.t === 'sync' && session.receive(m));
room.events.on('peer-connected', () => session.linkUp());   // also covers restored links
room.events.on('link-lost', () => session.linkDown());
room.events.on('peer-left', (e) => (e.reason === 'bye' ? session.peerLeft() : session.linkDown()));
session.events.on('note', ...); session.events.on('view', ...);
// keys: Space/K -> togglePlay(); ←/→ keydown and repeats -> nudge(∓10 / ±10), keyup -> nudgeEnd();
// seek bar -> seek(sec); D14 -> chooseWait() / chooseAlone()
```

- The session is the only thing that commands the player. The UI calls the session, never the player
  directly.
- `waiting` should be `video.seeking || readyState < HAVE_FUTURE_DATA` (or the player's own
  "waiting for a window" state).
- Join the room with `extensions: SYNC_EXTENSIONS` (merged with any others). The app joins with
  `WATCH_EXTENSIONS`, which adds the `watch` message.
- If `peer-connected` and `link-restored` both fire for one restore, the second `linkUp()` does
  nothing.

### Measured (simulation, `npm test`)

| What | Result |
| --- | --- |
| Clock ready | 0.31 s (5 ms RTT), 0.36 s (50 ms RTT) |
| Clock error, steady | max 1.0 ms (5 ms RTT) and 1.5 ms (50 ms RTT); 8.9 ms with 20 ms mean jitter; 1.7 ms with 30% one-way 75-225 ms spikes; 6.0 ms with a fixed 10 ms one-way asymmetry; under 5 ms over 30 min at ±80 ppm |
| Clock jump | 5 s, -300 ms, or a host jump of 2 s: not ready for 1 to 1.25 s, then max 0.8 ms. A 40 ms jump: found by the run check, max 0.6 ms 8 s later |
| Drift, two players, 3 h | Media clocks +90/-110 ppm, ±15 ms reading noise (2% outliers of 50 ms), 21 stalls of 50-180 ms. Gap p50 34 ms, p95 52 ms, max 191 ms (right after a 179 ms stall). No hard seeks; rate 0.99 to 1.045; 1 reversal, right after a stall |
| Stall recovery (viewer) | Freeze of 0.3 s or 1 s: over 0.2 s apart for 0.85 s, back under 0.2 s 1.0 s after the stall began (one hard seek). 3 s freeze: 2.9 s (it seeks while frozen). Starve (no data) of 0.3 s: 0.85 s. Starve of 1 or 3 s: catching up for both (0.65 s over 0.2 s), then the countdown. Final gap 3 to 14 ms; no reversals |
| Resume skew | both players start within 2.3 ms of each other (mean 1.1 ms over 8 resumes: start, buffering, seeks, link loss, rejoin) |

### Known limits

- Clock: a sustained asymmetry in the path (one direction always slower) biases the offset by half of
  it. No NTP-style clock can see this.
  - This is the normal case while streaming: host-to-viewer bulk traffic keeps about 100 to 150 ms of
    queue (net README).
  - Measured: 100 ms extra one way gives a 51 ms clock error and a 61 ms gap between the players
    (p50); 150 ms gives 77 ms and 86 ms.
  - Ways to fix it later: take clock samples while the bulk queue is idle, or give pings priority over
    bulk data in net.
- If both sides changed something during a split, the viewer's changes are dropped (the host wins),
  and the viewer gets the `undone` note.
- A lost action is corrected by the state check within about 3 s, also in the host's favour.
- A host reload with no state is "fresh" and takes the viewer's state (held where it stopped), then
  resumes after the countdown. T12 can seed `initial` instead.
- A viewer press while not linked runs locally on the last clock estimate. It only matters through the
  split rule, so a small clock error there is harmless.
- If the viewer notices a loss later than the host and the link comes back just after 60 s, the viewer
  may never show "dropped out". This is harmless.

## Watching together

`src/watch/`: sync (above) wired to the two real players and the room. The host and the viewer each
run one `SyncSession`. Play, pause and seeks from either person apply on both. Drift correction keeps
the two players together, a player that runs short of data pauses both, and a dropped link pauses both
until they go on from the same spot.

### Modules

| File | Role |
| --- | --- |
| `watch/mediaPort.ts` | `MediaPort`: the `PlayerPort` over a real `<video>` fed by MSE. |
| `watch/together.ts` | `WatchTogether`: a `SyncSession` on the room. It decides when the sync link is up or down, sends the position messages, measures the gap and times seeks. Also `stateFromPort`. |
| `watch/messages.ts` | The `watch` extension message (`pos`, `start`, `stop`), `parseWatchMessage` and `WATCH_EXTENSIONS` (sync plus watch, for `RoomOptions.extensions`). |
| `watch/hook.ts` | `installSyncHook`: `window.popcornSync`, the stats hook. |
| `views/SyncPanel.tsx` | The plain dev UI for both sides. |
| `test/windowPlayer.ts` | Test only: `WindowPlayer`, a stand-in player in Node that can play only the windows it fetched from a `WindowProvider`. |

### MediaPort

`new MediaPort(video, { offsetSec, durationSec, seekTo }, { onPlayRefused })`:

- `position()`: `video.currentTime` minus the MSE offset. It is read only when the session asks
  (every 250 ms while playing, for drift; once a second for the position message), never polled.
- `waiting`: `video.seeking || video.readyState < HAVE_FUTURE_DATA`. It is true synchronously inside
  `seek()`, since setting `currentTime` turns `seeking` on at once. Changes are reported from the
  element's own events (`seeking`, `seeked`, `waiting`, `canplay`, `playing`, `timeupdate`, ...).
- `play()` and `pause()` go to the element. A refused `play()` (autoplay policy) is counted and
  reported, and never thrown.
- `setRate()` sets `playbackRate`.
- `seek(sec)` goes through the player (`LocalPlayer.seekTo` or `ViewerSession.seekTo`), so the host's
  seek becomes its own production and the viewer's becomes window requests through its prefetch.
- At the end of the movie, a seek to the end is skipped when the element already stopped there. The
  element ends a few frames short of the header's duration, and `MseSink` would clamp the seek 0.5 s
  back.
- `duration()` comes from the stream header. `moving` (playing, with data) and `rate` are for the
  position message and the stats.

### Wiring

- **Host**: when the room is joined and the movie's player has its header, `StreamDevPanel` makes a
  `MediaPort` and a host `WatchTogether`.
  - The player stops starting by itself (`LocalPlayer.autoplay = false`). The session starts from
    what the player is doing (`stateFromPort`): paused at 0 before the first Play, or playing on if
    it already was.
  - The host's playback is the time base: its shared clock is its own `performance.now()`.
  - The movie view's own seek buttons go through sync, and the element's native controls are off.
- **Viewer**: **Start watching** starts the `ViewerSession` with `autoplay: () => false`, then makes
  a `MediaPort` and a viewer `WatchTogether`.
  - Its session asks the host for the state at once, and repeats every 1.5 s until it gets an answer.
    The host's state wins (the viewer is fresh), so the viewer joins at the host's spot: the host
    holds there until the viewer has the window, then both start.
  - **Stop watching** sends `stop` before the cache is purged.
- **Sync link** (`WatchTogether`):
  - The viewer brings it up when it starts watching while linked, and on every `peer-connected` and
    `link-restored`.
  - The host brings it up when the viewer's first sync message arrives. So a viewer that has not
    started watching never holds the host up: there are no holds waiting for its status, and no pings.
  - Each side sends `start` when it starts watching and on every (re)connect, and either side brings
    the link up on the other's `start` or on a sync message while it is down. So a host whose sync
    restarted (another file picked, after its `stop`) is found again by a viewer still watching.
  - `link-lost` -> `linkDown()` (both hold, "Reconnecting"). `peer-left` with reason `bye`, or a
    `stop` -> `peerLeft()` ("dropped out" at once, with the host's "Keep watching alone"). Other
    `peer-left` reasons -> `linkDown()`.
- **`watch` messages** (`{ v: 1, t: 'watch', ... }`):
  - `k: 'pos'` once a second while the sync link is up: `at` (shared ms), `pos` (movie seconds),
    `run` (moving), `rate`, `err` (the sender's clock error bound), `ahead?` (seconds loaded from there
    on, from the side without the file).
  - `k: 'start'` ("I am watching") and `k: 'stop'` ("I stopped watching").
- **The player side**:
  - `ProviderPlayer` appends the init segments right after opening the MediaSource, so a seek before
    the first window is an ordinary seek and the pump goes straight to the right window.
  - Not autoplaying, it reports `paused` once its first window is in.
  - A seek asked for before the sink can take it is kept (`media/deferredSeek.ts`) and applied once the
    MediaSource is open with the init segments in. This covers sync seeking the host's player as soon
    as the header is known, before its sink exists. `LocalPlayer` then also starts its pump at that
    window, not at 0.
  - After a seek, `MseSink` may nudge the playhead a little ahead, to where video and audio both start.
    Any other seek that arrives while that nudge is in flight wins: `seekTo`, or a seek set on the
    element directly. A nudge older than 2 s never holds a seek back, so playback cannot get stuck on
    one (`media/mseSink.nudge.test.ts`).
  - Leaving the room restores `LocalPlayer.autoplay`.
  - `MseSink` takes `autoplay()` (default true; local-file mode without a room still starts by
    itself).

### Dev UI

`SyncPanel` is on both pages, in **Streaming (dev panel)**: the host's under the join controls, and
the viewer's under its video. It has:

- **Shared controls**: **Play**, **Pause**, **−10 s**, **+10 s**, **Go to** a time and **Go**, and a
  seek bar that seeks when it is let go, not on every step of a drag.
- **Keys**:
  - Space or K: play or pause. A key repeat does nothing, and the key never also clicks a focused
    button.
  - ← and →: 10 s back or ahead, on key-down and on each key repeat. The steps add up into one seek,
    sent 400 ms after key-up. "going to 1:02:10" shows the target meanwhile.
  - Keys typed into an input are left alone.
- **The sync state**: Playing, Paused, Starting…, "Back in N" (the countdown), Seeking…, "Catching up
  (waiting for …)", Reconnecting…, "… dropped out" with **Wait for …** and, on the host, **Keep
  watching alone**, and Ended. "… is not watching yet" shows while the other side has no session.
- **Notes**: plain text lines from `noteText`, including "just after" (for example "Sam pressed play,
  just after you paused"). A note that is updated replaces its line.
- **Numbers**:
  - The gap to the other side: the last value and its sign (who is ahead), plus typical and max.
  - The clock: offset and error bound on the viewer, "host (the reference)" on the host.
  - Rate nudges, hard seeks, resyncs and mismatches.
  - The last seeks, with their ready and playing times.

### Stats hook (`window.popcornSync`)

Both pages, while watching together. For scripts and T13's long runs:

- `stats()` gives `WatchStats`:
  - this side's `positionSec` at shared time `sharedNowMs`, and `expectedSec`;
  - `moving`, `rate` and `phase`;
  - `offsetMs`, `errorBoundMs` and `minRttMs`;
  - `rateNudges`, `hardSeeks`, `driftSeeks`, `resyncs` and `mismatches`;
  - `gap`: last, p50, p95 and max over the samples, measured from the other side's position messages
    while both moved;
  - `peer`: the other side's last position message;
  - `seeks`: each seek of 1 s or more, timed from the command. The fields are `firstWindowMs` (the
    viewer's first window arrived), `appendedMs`, `readyMs` and `playingMs`.
- `positionAt(sharedMs)`: this player's position at a shared instant, extrapolated while it moves.
  To measure the gap between two pages, read the host's `stats().sharedNowMs`, then call `positionAt`
  with that value on both pages. `scripts/watch-check.mjs` does this.
- `notes()` gives `{ atMs, id, text }` for every note shown, and `view()` the sync view.
- `state()`: the shared playback state, with `digest` (`ep|ver|hash`): the same on both pages once they
  agree.
- `netLog()`: the room's connection log (attempts, retries, relays, links), when the page passed its room.

### Faster long seeks

Phase 3's "long seeks resume in 5.2 to 5.7 s" matches how the seek steps of `e2e.mjs` time a seek:
from the click until the viewer plays at least 3 movie seconds past the target. So about 3 s of each
figure is playback. The rest (about 2.2 to 2.7 s) fits the "first window about 2 s" seen then. The
new check times seek to playing directly, per part.

Where the time goes now, per part:

| Part | Measured | Notes |
| --- | --- | --- |
| Host production after a jump | 114 to 240 ms in Node with the real ffmpeg.wasm, for windows near 0:10, 0:20, 1:00 and 1:30 | Mostly the audio encode (101 to 229 ms). The read is 2 to 12 ms (8 to 12 MB, plus the previous window read again for the audio priming), the mux 2 to 3 ms, the wire encode 2 to 3 ms. |
| Transfer of the window (8 to 12 MB) | About 0.55 to 0.8 s at the 120 Mbps ceiling. After a pause of over 5 s it was 1,275 ms for 10 MB, because of the gentle 8 Mbps restart; now 765 ms | This is the largest part. The ceiling stays: above about 256 Mbps Chrome's SCTP stack stalled. |
| Sync: both ready, then the release | About 120 to 150 ms. In the Node test, a seek to both moving took 170 to 220 ms with tiny windows | The host releases once both report ready, after the lead (at least 120 ms). Seeks themselves apply at once (they hold both), with no lead. |
| MSE append and the decoder starting | Browser only | Measured by `watch-check.mjs`: `appendedMs - firstWindowMs`, then `playingMs - readyMs`. |

Changes:

- An urgent window after up to 60 s of idle time resumes at half the bandwidth measured before,
  instead of the 8 Mbps restart. This saves about 0.5 s on a 10 MB window. See
  [Sending](#sending-queue-and-flow-control).
- The target window is asked for urgently by both the player and the prefetch, and the next ones
  follow at once (the prefetch keeps 8 in flight). The host produces the next window while the
  current one is on the link (one production queue, ahead of the sender).
- Under sync, the host's own player seeks to the same window. So the host produces it once, for both,
  and the viewer's request joins that production.
- Playback starts as soon as one window is in: Chrome plays at `HAVE_FUTURE_DATA`, and the release
  waits only for that. There is no lead to build.
- A viewer seek made before its first window (joining at the host's spot) no longer fetches window 0
  first: the init segments go in at once.

The expected seek-to-playing time on this PC is about 1.2 to 1.6 s (0.1 to 0.25 s production, 0.55 to
0.8 s transfer, about 0.15 s sync, plus append and decoder start). The browser check reports the real
numbers per part. The short rewind stays instant: it lands in data both players have, so both are
ready at once and start after the release lead.

### Tests

- `watch/mediaPort.test.ts` runs MediaPort against a stand-in media element that follows the spec
  (`seeking` on at once, events later). It checks:
  - position minus the offset;
  - waiting synchronously true inside `seek()`, and false once the spot can play;
  - running dry, and `moving`;
  - the rate;
  - a refused `play()`;
  - the duration;
  - no seek back from the end;
  - no reads of its own;
  - `dispose()`.
- `watch/together.test.ts` runs two rooms on the fake signaling hub, with a real `LocalProvider` and
  `HostStreamer` on the host, and a real `RemoteProvider`, `ViewerCache`, `CachedSource` and
  `Prefetcher` on the viewer. Each side plays a `WindowPlayer` under a `WatchTogether`, and the
  viewer's clock has another origin. It checks:
  - the viewer joins at the host's spot after the host watched alone;
  - play, pause and seeks from either side apply on both, within 0.2 s while playing;
  - a short rewind needs nothing from the host;
  - when the viewer runs short of data, both pause ("catching up", with who is waiting) and resume
    together;
  - a link drop pauses both, and after the reconnect they go on from the host's spot;
  - after "stop watching", the host is "dropped out" and can watch alone, and a new start joins again;
  - a host whose sync restarted is found again by a viewer still watching.
- `watch/messages.test.ts` checks the `watch` message validator and the extension map.
- `net/scheduler.test.ts` checks the urgent resume after idle time, and that the gentle start comes
  back after over 60 s of idle time.

### Known limits

- A hidden host tab (in the background and muted) runs its timers about once a second. A release or a
  start can then come up to about 1 s late on the host, and drift correction closes the gap afterwards.
  Chrome's intensive throttling (after 5 minutes hidden) would make this worse. The host should keep
  its tab visible, or play sound.
- A refused `play()` (no click on the page yet) leaves that player paused while the state says
  playing. The panel says "click Play", and drift correction cannot fix it. Joining the room is a
  click, so in practice this does not happen.
- At **Start watching**, the viewer's player and prefetch start at 0 before the host's state arrives
  (a few round trips). Those requests are cancelled at the seek to the host's spot, so at most about
  1 MiB already on the link is wasted.
- The clock error from a one-sided queue (Sync, known limits) applies while the host streams: tens of
  ms of gap.
- **A play or pause from outside sync is not noticed.** Examples are hardware media keys, Chrome's
  global media controls and the OS media session.
  - `PlayerPort` has no paused state, and the session remembers what it commanded.
  - So one side stays stopped (or playing) while the shared state says otherwise.
  - Drift correction cannot fix this: it nudges the rate and hard-seeks a paused element. A refused
    `play()` behaves the same way.
  - Fix later: have MediaPort report a `play` or `pause` it did not command, as a user action or by
    asserting the commanded state again.
- **The pacer's resume rate after idle time can be too high.** It is half of the 2 s windowed maximum
  delivery rate.
  - Batched acknowledgements from a throttled receiver can inflate that maximum, and it can outlive a
    path change within one connection for up to 60 s.
  - The cap bounds it (`maxRateBps`: at most 60 Mbps by default). Backoff brings it down within a few
    ramp intervals. It is unbounded only with `maxRateBps: null`.
  - Fix later: a smoothed or median delivery rate.

## Voice

`src/voice/`: the two people talk to each other through the movie. Voice runs from joining the room
until leaving, independent of watching. Plain dev UI only (`views/VoicePanel.tsx`); the words come from
`docs/design/microcopy.md`.

### Modules

| File | Role |
| --- | --- |
| `voice/mic.ts` | `Microphone`: getUserMedia with the processing below, the states, device choice (remembered), recovery after a loss or a block. |
| `voice/session.ts` | `VoiceSession`: the track on the room's peer connection, mute, the other side's track to the output, volumes, output device, levels and speaking, the stats tick, the health monitor's inputs. |
| `voice/health.ts` | `readAudioStats` and `intervalOf` (getStats -> loss, concealment, jitter, jitter buffer per interval; pure), `classify`, `VoiceHealthMonitor` (the movie's ceiling). |
| `voice/speaking.ts` | `SpeakingDetector`: a level threshold with hysteresis and a hold. |
| `voice/messages.ts` | The `voice` extension message, `parseVoiceMessage`, `VOICE_EXTENSIONS`. |
| `voice/config.ts` | Every threshold and timing (`DEFAULT_VOICE_CONFIG`). |
| `voice/browser.ts` | The browser side: `navigator.mediaDevices`, the permission watch, localStorage, `AudioElementOutput` (an `<audio>` element), `BrowserLevels`. |
| `voice/hook.ts` | `installVoiceHook`: `window.popcornVoice`. |
| `voice/fakeMedia.ts` | Test only: fake microphones and permission, `FakeMediaPair` (both ends of a connection's media side), fake output and levels. |
| `voice/index.ts` | Exports, `withVoice(extensions)` and `startBrowserVoice({ room, movieNeedsBps })`. |
| `net/media.ts` | `MediaConnection`, the slice of RTCPeerConnection voice uses; `room.media()` gives the current link's. |

### Microphone

- `getUserMedia({ audio: { echoCancellation: 'all', noiseSuppression: true, autoGainControl: true,
  channelCount: 1 } })`, plus `deviceId: { exact }` for a chosen device. The processing applies to the
  microphone track only; the movie's sound is never processed. `'all'` (on a Mac: `true`): see
  [Echo](#echo). A browser that only knows true/false reads the string as true.
- States (`MicState`, sent to the other side): `idle`, `asking`, `on`, `blocked` (permission refused:
  the steps from `mic.blockedTitle` / `mic.stepsWindowed` / `mic.steps` and **Try again**; it also
  starts by itself when the permission turns to granted), `no-device` (`mic.none`; starts when one is
  plugged in), `lost` (the track ended, unplugged: asked again at once, falling back to the default
  microphone, then on every device change), `busy` (another app has it, or the hardware failed) and
  `error`. A track that ends within 5 s of its start is asked for again without `'all'`, and
  after three such ends in a row it stops at `error` with **Try again**.
- Switching device gets the new track first, then `replaceTrack` puts it on the connection (no
  renegotiation), then the old track stops. A failed switch keeps the working microphone. The choice is
  remembered (`popcornsync.voice.mic` in localStorage); a remembered device that is gone falls back to
  the default one. The panel then says so (`micFallback` in the stats), and it switches back by
  itself when the chosen device is plugged in again.

### The audio link

- trystero exposes the RTCPeerConnection; `PeerChannels.media` wraps it (`mediaOf`). The first time on a
  connection, the track goes on with `addTrack` (no stream, so trystero's own media manager ignores
  it). That fires `negotiationneeded`; trystero makes the offer and carries offer and answer over its
  own data channel, applying only offers with media lines once its channel is open. The control and
  bulk channels (pre-negotiated, ids 10 and 11) are not touched: the drop check and the unit tests show
  no change to them.
- The host adds its track when the link comes up, the viewer 150 ms later (`viewerAttachDelayMs`), so
  the two offers seldom cross (if they do, trystero settles it). Not longer: until the viewer adds its
  own track, Chrome queues what it hears, and plays it that much late until the queue drains. Each side's track is one renegotiation; after that, mute, device
  switches and a lost microphone need none (`track.enabled`, `replaceTrack`).
- **Mute** (button, or M when not typing in a field; a key repeat does nothing): `track.enabled =
  false`, so silence is sent (about 1 kbit/s) and the track stays on. A `voice` state message tells
  the other side ("{name} is muted"), and it never shows them talking while muted. Notes `note.muted`
  and `note.unmuted`.
- **Reconnect**: every `peer-connected` (a reconnect is a new connection) puts the track on the new
  connection and plays the new remote track, with no action from anyone. Mute is kept and told again.
- **Playback**: the other side's track plays through its own `<audio>` element, never through the
  movie's `<video>`. Voice volume (`{name}’s voice`) is that element's volume; movie volume is the
  video element's (↑ and ↓ change it by 10%). They never affect each other. Both are remembered
  (`popcornsync.voice.volume`, `popcornsync.movie.volume`).
- **Output device**: `setSinkId` on the voice element and on the movie's element, where the browser has
  it (Chrome does), remembered (`popcornsync.voice.output`). The two always go to the same device.
- **Opus**: Chrome's defaults, as measured (codec stats `sdpFmtpLine`): `minptime=10;useinbandfec=1`
  (in-band FEC on), no `usedtx` (DTX off), the mono microphone at about 25-35 kbit/s. That is what
  speech wants, so no SDP is changed (trystero makes the descriptions; munging them would mean
  patching it).

### Priority

- The audio sender asks for `priority: 'high'` and `networkPriority: 'high'` on its encoding
  (`RTCRtpSender.setParameters`). Chrome 159 accepts both (the log has `voice-priority`). `priority`
  sets voice's share of the WebRTC bandwidth estimate, and `networkPriority` its DSCP marking (which
  home routers may or may not honour).
- The data channels: control already asks for `high`. Bulk has the default, which is `low`.
- In Chrome, SCTP (the data channels) and RTP (voice) do not share a send queue. So what protects
  voice from the movie is the movie's own flow control: its queue is kept to about 100-150 ms. On top
  of that, the health monitor slows the movie down when voice still suffers.

### Voice-health monitor

Once a second each side reads `getStats()`:
- incoming voice over the last interval (`inbound-rtp`): packets lost, samples concealed (not counting
  silence), jitter, average jitter buffer delay, bit rate;
- outgoing (`outbound-rtp`), the other side's RTCP reports (`remote-inbound-rtp`), the round trip
  (`remote-inbound-rtp`, else the ICE pair), the codec, and the microphone's `media-source` (level, echo
  return loss and enhancement when given).

It sends its incoming numbers to the other side (`voice` health message). So the side sending the movie
knows how its own voice arrives, which is the direction the movie competes with. The sample that counts
is the worse of the two, field by field. Each side's `VoiceHealthMonitor` acts on its own room; only the
host sends the movie, so only the host's ceiling matters.

| Config (`DEFAULT_VOICE_CONFIG.health`) | Value | Meaning |
| --- | --- | --- |
| `poor` | loss 5%, concealed 5%, jitter 50 ms, RTT 600 ms | Any reached: poor. |
| `fair` | loss 2%, concealed 2%, jitter 30 ms, RTT 350 ms | Any reached: fair. Never lowers; raises only after the longer wait (`fairRecoverFactor`). |
| `poorSamplesToAct` | 2 | Poor seconds in a row before acting. |
| `stepDownFactor`, `stepDownEveryMs` | 0.7, 3 s | Down to 70% of the movie's current send rate (of the ceiling, or the base, when the rate is unknown), never below the floor, at most once per 3 s. While the movie sends no more than the floor (topping up, paused) nothing is lowered: the movie is not the cause, and a lower ceiling would only slow the next refill after a seek. Logged once as `movie-idle`. |
| `recoverAfterMs`, `stepUpFactor`, `stepUpEveryMs` | 15 s, 1.25, 5 s | Healthy for 15 s, then up 25% every 5 s; removed once at the base ceiling. |
| `fairRecoverFactor` | 3 | Not poor (fair) for 3 x the recovery wait (45 s, longer after a relapse): the same steps up, so a link that stays fair gets the ceiling back. |
| `relapseWindowMs`, `maxRecoverMul`, `calmAfterMs` | 30 s, 8, 120 s | Poor again within 30 s of a step up: the next recovery waits twice as long (up to 8 times), back to normal after 2 min with no step down. So it does not flap. |
| `minCeilingBps`, `movieFloorFactor`, `leadTargetSec`, `leadRebuildSec` | 4 Mbit/s, 1.5, 60 s, 30 s | Floor: what the movie needs times the larger of 1.5 and 1 + (60 s - the viewer's lead) / 30 s, and never below 4 Mbit/s. What the movie needs is the larger of the file's average bit rate and the bit rate of the next minute of windows from the host's playhead (from the window sizes in the stream header), so a heavy stretch is covered. The lead (seconds of movie in the viewer's cache, in a row from its playhead) comes with the viewer's health message; a full lead gives 1.5 x, an empty one 3 x (the lead is rebuilt within 30 s). A ceiling below the floor (the lead fell, a heavy stretch began) is lifted to it at once (`movie-needs`). At the floor it logs `at-floor` once and holds. |

No voice in either direction (no microphones) counts as healthy, so a limit lifts by itself. The
ceiling goes through `room.limitRate('voice', bps)`, which leaves the other ceilings alone
(`?maxmbps=`, the check scripts' throttle). Every change is logged to the room's log (`voice-ceiling`
with the reason, the new value in Mbit/s and the sample) and listed in the panel and the stats hook.

### Speaking

`SpeakingDetector`: talking from level 0.02 (about -34 dB), stopped after 400 ms below 0.01 (about
-40 dB). It runs ten times a second for each person:
- this side: an `AnalyserNode` on the microphone (RMS);
- the other side: the receiver's `getSynchronizationSources()` level (updated with every packet, and
  only counted if under 1 s old).
The other side never shows as talking while its state says muted. The panel shows `presence.talking`
and `presence.muted`, and a ring on the chip of whoever is talking (D11).

### Echo

The question: does the movie's sound, played by the `<video>` element through speakers, reach the
other person through this side's microphone?

- Chrome's own echo canceller (AEC3) cancels what it has as a reference. Since about Chrome 111 on
  Windows, macOS and Linux, "Chrome-wide echo cancellation" (a feature flag, on by default) takes that
  reference from Chrome's audio output, not only from WebRTC's own playout. Web Audio output is
  reported to be covered (a video-call SDK relies on it). Media elements play through the same audio
  output, so the movie's sound should be covered too, but no document we found says so outright. This
  is a Chromium default, not a guarantee: other Chromium browsers (Edge) may differ, and no API says
  whether it is on. Audio from other tabs or other apps is not covered by it.
- Chrome 159 (tested here) also offers the newer constraint values: the track's capabilities are
  `[true, false, 'remote-only', 'all']`. `'all'` asks the canceller to remove everything the system
  plays. We ask for `'all'` in getUserMedia, and the track's settings then say `'all'`. It has to be
  asked for at getUserMedia: `applyConstraints` on a live track leaves the setting at `true`.
- **On a Mac we ask for `true`.** `'all'` needs the "System Audio Recording" permission for Chrome
  there. Without it getUserMedia still succeeds, but the track ends within moments (macOS 15 on) or has
  no echo cancellation (macOS 14): [Chromium 479234114](https://issues.chromium.org/issues/479234114).
  With `true`, what Chrome itself plays is cancelled (the first point), not the sound of other apps.
- Routing the movie's sound through WebRTC playout (the old way to get it into the reference) was not
  done. It would re-encode the movie's sound as Opus, add a jitter buffer's delay (lip sync), and
  needs SDP changes for stereo. With the two points above it would add nothing.
- It cannot be proven in code: the fake microphone has no acoustic path. With the fake device the
  canceller reports echo return loss -30 dB and enhancement 0.2 dB (nothing to cancel). With a real
  microphone and speakers, `media-source` `echoReturnLossEnhancement` in the stats hook shows how much
  it removes. T17 adds a short guided check with speakers. Headphones still work best (the panel shows
  `settings.outputHint`).

### Messages

`{ v: 1, t: 'voice', ... }`. Register `withVoice(otherExtensions)` in `RoomOptions.extensions`.

| `k` | Fields | Meaning |
| --- | --- | --- |
| `state` | `muted`, `mic` (a `MicState`) | On every change, every link, and every 5 s. The latest counts. |
| `health` | `loss`, `conceal` (percent), `jitter`, `jb` (ms), each a number or null; `lead` (s, optional) | Once a second: how this side receives the other side's voice (nulls when none arrives), and the viewer's lead while it watches. |

### Dev UI

`VoicePanel`, in **Streaming (dev panel)** on both pages, from Join to Leave:
- the microphone's state, with the blocked steps, **Try again** and **Not now**;
- **Mute your voice (M)** / **Unmute your voice (M)** (**Microphone blocked. Show how to fix it**
  while blocked);
- who is talking;
- the level meter (`settings.micLevel`);
- the microphone and output pickers;
- the movie and voice volume sliders;
- the readout: processing, sending/receiving, priority, codec, incoming voice, the other side's report,
  round trip, echo numbers, health, and the movie's ceiling from voice (in effect and the floor), with
  the last changes.

### Stats hook (`window.popcornVoice`)

- `stats()` gives `VoiceStats`:
  - `mic`, `micError`, `micDevice`, `processing` (echo cancellation mode, noise suppression, auto
    gain, the offered modes);
  - `muted`, `peer` (`mic`, `muted`);
  - `speaking` and `levels` for `self` and `peer`;
  - `linked`, `sending`, `receiving`, `priority`;
  - `inbound` (the last interval: `packets`, `lossPct`, `concealPct`, `jitterMs`, `jitterBufferMs`,
    `bps`, plus `packetsReceived`), `outbound` (totals, `bps`, the RTCP report), `peerInbound` (the
    other side's report and its age), `codec`, `source` (echo numbers), `rttMs`;
  - `health` (`state`, `sample`, `ceilingBps`, `floorBps`, `effectiveBps`, `history` of changes);
  - `volumes`, `output`, `attaches` (connections the track went on).
- `setMuted(b)`; `setOutputMuted(b)` silences the other person's voice on this page (checks), leaving
  the volume alone; `netLog()` is the room's log, `voice-*` entries included.

### Tests

- `voice/health.test.ts`: getStats parsing and intervals (loss, concealment without silence, jitter
  buffer, bit rate; first reading, counter reset). The monitor:
  - lowers the ceiling in steps while poor, holds while fair, raises it gently and removes it;
  - respects the movie floor and the minimum;
  - does not flap under 3 s of trouble every 20 s for 10 minutes;
  - doubles the recovery wait on a relapse, and calms down;
  - does not lower anything while the movie sends no more than the floor, and steps from the send rate,
    not straight to the floor;
  - gives the ceiling back while the link stays fair, more slowly, with a relapse still backing off;
  - raises the floor for a short lead, and lifts a ceiling that fell under it;
  - starts from the base ceiling when the send rate is not known.
- `voice/movie.test.ts`: the next minute's bit rate from the window table, and the lead.
- `voice/browser.test.ts`: refused autoplay leaves one click listener at most, none after dispose.
- `voice/mic.test.ts`: the constraints; blocked, then granted; no device, then plugged in; busy and
  Try again; device lost with a fallback, and with none (stays lost until a device comes); standing in
  for the chosen device shows, and it switches back when that one returns; a switch that hands out the
  new track before stopping the old, a failed switch, the remembered choice.
- `voice/session.test.ts`: two whole rooms on the fake signaling hub with fake media:
  - voice both ways with one renegotiation each, levels and speaking, stats, the codec, priority set;
  - mute with no renegotiation and the other side told;
  - a device switch by `replaceTrack`;
  - a link drop: voice comes back on the new connection by itself, mute kept, exactly one attach, one
    sender and one remote track per connection;
  - a side with a blocked microphone still hears, and its voice joins once unblocked;
  - voice loss on the movie's direction, while the movie streams, lowers the host's ceiling down to the
    floor, and it comes back to the base once healthy;
  - the viewer's lead reaches the host and raises its floor;
  - dispose stops the microphone and the output and lifts the limit;
  - volumes and output device.
- `voice/speaking.test.ts`, `voice/messages.test.ts`; `net/rateLimit.test.ts` (named ceilings, kept
  across links, the pacer stays under them).

### Measured (two Chrome pages on this PC, fake microphone)

Chrome 159, Windows 11. Fake microphone: a speech-like WAV (`--use-file-for-fake-audio-capture`).
Output muted (`--mute-audio`, `popcornVoice.setOutputMuted(true)`). Host page on `?movie=/__movie`.
- **Both ways**: voice flowed 0.6-0.9 s after the link (1.8-2.0 s after Join). About 50 packets/s
  and 30 kbit/s each way. Received levels about 0.13-0.25. Speaking was seen in 15-18 of 20 samples on
  each side (the test signal pauses 0.7 s every 2 s).
  - Codec `audio/opus` `minptime=10;useinbandfec=1`.
  - Priority `high` on both senders.
  - Processing: echo cancellation `all`, noise suppression and auto gain on.
- **Mute** (the M key on the host): the viewer saw `muted` at once. Its received level was 0 for all 10
  samples, never "talking". Packets kept coming (50/s of silence, 1 kbit/s); no renegotiation. Unmute
  brought it back.
- **Link drop** (the host's peer connection closed): voice flowing both ways again 1.7 s later, on the
  new connection, with no action.
- **While the movie streams** (viewer watching, two far seeks; 40 samples):
  - the host sent the movie at 59 Mbit/s median (64.8 max);
  - voice towards the viewer: loss 0%, concealment 0%, jitter 2-10 ms, jitter buffer 135-250 ms;
  - towards the host: loss 0%, concealment at most 1.5% in one second, jitter 1-7 ms, jitter buffer
    27-100 ms;
  - round trip 1-47 ms; health `good` throughout, so the ceiling was never lowered.
  - In an earlier run of the same check, two single seconds showed 4-5% concealment (one counted as
    poor). One poor second is not acted on.
- The viewer's jitter buffer was larger than the host's even before the movie streamed (about 300-400
  ms in the first seconds, against 20-30 ms). The host page sits behind the viewer's in that check.
  See Known limits.

### Known limits

- The echo of the movie is cancelled by Chrome, not by the app (see [Echo](#echo)). It is expected on
  Chrome for Windows and macOS, but it is not a guarantee. The guided check with speakers (T17)
  confirms it per machine.
- The viewer's incoming jitter buffer ran at 135-250 ms in the two-page check, the host's at 27-100
  ms. It was the same before the movie streamed, so it is not the movie. The likely cause is the host
  page sitting in the background of the same window. A check with the pages swapped, or on two
  machines (T17), will tell.
- `networkPriority` (DSCP) helps only where the network honours it; most home routers ignore it.
- The microphone is asked for at Join. "Not now" only hides the steps. The lobby's own prompt
  (`mic.ask` before the browser's) is phase 7.
- Speaking thresholds are tuned for the test signal and normal speech with auto gain; a very quiet
  microphone may need a lower `onLevel`.

## Sharing a screen

Instead of a movie file, either person can show a tab, a window or the entire screen, live (`src/screen/`, frames J1 to J5 in `docs/design/mockups/sharing.html`). It starts from the lobby, and when it stops both are back there.

- **`session.ts`** decides who shares (at the same moment, who made the room), makes and replaces the connection, and follows the other side. Its own `RTCPeerConnection`, so the voices and the messages keep theirs; it is set up over the control channel with the `screen` message (`messages.ts`), as the movie's lanes are. The first words on a new link can go missing: each side repeats its state until it has heard the other, and only then is the picture's connection made. An older page never answers and nothing happens.
- **`quality.ts`**: 720p, 1080p or 1440p at 30 or 60 fps, kept in localStorage, changeable while it is on without a new connection. A 16:10 screen keeps its width (1920x1200 counts as 1080p). 60 fps gives up size first when the line is slow, 30 fps gives up movement first.
- **`browser.ts`**: Chrome's window, H.264 first (in the graphics chip), and the sound as music: stereo, 256 kbit/s, no echo or noise treatment. `restrictOwnAudio` asks Chrome to leave this page's own sound, the other person's voice, out of what an entire screen shares. `x-google-start-bitrate` in the answer: without it Chrome starts at 0.3 Mbps and shrinks the picture for half a minute.
- **How fast it may go**: Chrome judges a line by the timing of its packets. Over 5G that jumps about, Chrome takes it for a full line, and the picture ended at 360p with 2 pictures a second on a line for 120 Mbps. So the answer is taken in without `transport-cc` and `goog-remb` (`byLossOnly`): then only lost packets count. The other half is `guard.ts`: a router that keeps seconds of packets before it loses one would put the picture far behind, so when the way there and back stays 200 ms longer than it was, less is sent until it is short again. Several connections side by side, as for the movie, were not needed: those are for data channels, which halve their speed at every lost packet.

Measured with two headless pages on one laptop (Intel Arc), a picture that moves all the time (`node scripts/screen-check.mjs numbers 1440 60`):

| Asked | Arrived | Pictures a second | After 20 s | Behind |
| --- | --- | --- | --- | --- |
| 1440p, 60 fps | 2560x1440 | 56 | 18 Mbps | 0.11 s |
| 1080p, 60 fps | 1920x1080 | 57 | 12 Mbps | 0.08 s |
| 720p, 30 fps | 1280x720 | 30 | 4 Mbps | 0.06 s |

Over a pretend line (`LINE=5g node scripts/screen-check.mjs numbers 1080 60`, `net-emu.mjs`), 1080p at 60 fps, after 20 s:

| Line | Before | Now | Behind |
| --- | --- | --- | --- |
| 5G: 120 Mbps, uneven, 1 packet in 500 lost | 640x360, 2 fps | 1920x1080, 60 fps | 0.22 s |
| hotspot: 150 Mbps, a little uneven | 1440x810, 57 fps | 1920x1080, 60 fps | 0.16 s |
| 20 Mbps, uneven, a queue of 1.5 s | not measured | 1920x1080, 60 fps | 0.17 s |
| 6 Mbps, a queue of 1.5 s | not measured | 1440x810, 60 fps | 0.21 s |

Not measured: over a real line, on another laptop, and whether `restrictOwnAudio` really keeps the voice out. Known limits: sites with copy protection (Netflix and the like) come out black; one app's window may have no sound; a Mac has to allow Chrome to record the screen.

`npm run build`, then `node scripts/screen-check.mjs`: headless Chrome, a tab shared both ways, under a minute.

## Checks

Everything here beyond plain `npm test` needs a real movie and is opt-in. The movie path always comes
from `MOVIE_PATH`; no script or workflow has a default. Browser checks start Chrome muted (set
`E2E_AUDIO=1` to listen) and are heavy: they decode 2160p HEVC and run the host's ffmpeg.wasm, so do
not run them while using the machine for something else (`E2E_HEADLESS=1` keeps the window away, but a
headless page is never hidden, so the hidden-host case is then not really exercised).

- **Normal**: `npm run typecheck && npm test && npm run build`. Synthetic data only, fast. With
  `MOVIE_PATH` set the real-file tests run too (a few minutes).
- **Full movie** (Node, no browser): `MOVIE_PATH=... FULL_MOVIE=1 npm test -- fullMovie`
  (`src/stream/fullMovie.test.ts`). Every window goes provider -> `HostStreamer` -> fake channel pair ->
  `RemoteProvider` with the real ffmpeg.wasm encoder. Checks per window: SHA-256 of the bytes that arrived
  equals the host's, `decodeWireWindow` accepts it, its times equal the header's table, the next window
  starts where the last ended (video and audio, within 1 microsecond), audio chunks join exactly and
  each window's audio edges are within 0.1 s of the video's. Prints one JSON line with total time,
  delivered and production rate (x realtime), failures and resent requests; `FULL_MOVIE_OUT=file`
  also writes it, `FULL_MOVIE_WINDOWS=N` checks only the first N windows (a 15 s trial). It needs
  about 14 minutes and one CPU core fully for the 155 minute test movie.
- **Browser end to end** (`scripts/e2e.mjs`, Playwright driving installed Google Chrome; this is what the Mac
  job runs): host page and viewer page in one browser, joined to one room (public signaling relays are
  needed), the viewer plays from the start, seeks once and resumes, "Stop watching", and the storage check
  must show nothing left (the app's own count and an independent walk of OPFS). Any console or page
  error, HTTP error or player error fails it. Exit code 0 pass, 1 fail, 2 could not start.

  ```sh
  npm run build
  npm install --no-save playwright-core@1.66.1
  MOVIE_PATH=/path/to/movie.mkv E2E_SEEK_SEC=600 node scripts/e2e.mjs      # about 1 minute on the real movie
  ```

  Options are listed at the top of the script (`E2E_SEEK_SEC`, `E2E_PLAY_SEC`, `E2E_HEADLESS`,
  `E2E_RELAYS`, `E2E_HDR`, `E2E_OUT`, ...). Results go to `E2E_OUT` (`summary.md`, `report.json`,
  `screenshot.png`).
- **Long browser run**: the same script with `E2E_LONG=1` (about 10 minutes, on the real movie):
  seeks to about 1:00:00, 2:30:00 and 0:10:00 (`E2E_SEEKS`), a short rewind that must be instant, a
  60 s pause then resume, 60 s with the host muted and in the background (the viewer must not wait and
  keep a cushion of at least 5 s), and the cache peak against its cap. It then runs the other three cleanup
  cases and fails unless each leaves OPFS empty (or, for the second tab, leaves the live cache alone):
  the movie played out to its end, a viewer tab closed mid-play with the app opened again (the app-load
  sweep), and a second tab loading the app while the first plays.

  ```sh
  MOVIE_PATH=/path/to/movie.mkv E2E_LONG=1 node scripts/e2e.mjs
  ```
- **Watching together** (`scripts/watch-check.mjs`, muted: Chrome starts with `--mute-audio` and both videos
  are muted too). A host page and a viewer page in one Chrome on `?movie=/__movie`, one scenario per run,
  chosen by the first argument (or `WATCH_SCENARIO`). The gap between the pages is measured at one shared
  instant through `window.popcornSync`; a timeline monitor in each page records every phase, "moving" and
  panel-text change with wall-clock time, so the scripts can check "Catching up", "Back in N", "dropped out"
  and when each page resumed. Chrome runs with background-timer, renderer and occluded-window throttling off,
  because the host page, the time base, sits behind the viewer's. Ctrl-C, a kill or the overall timeout
  (`E2E_TIMEOUT_MS`; 15 min, and 4 h or the planned minutes + 15 for `movie`) closes Chrome and the server,
  and reports what it has. Results go to `E2E_OUT` (`watch-<scenario>-summary.md` and `-report.json`; the
  normal scenario's are `watch-summary.md` and `watch-report.json`). Exit code 0 pass, 1 fail, 2 could not start.
  Shared code: `scripts/watch-lib.mjs` (harness), `scripts/watch-stats.mjs` (pure helpers, unit tested in
  `src/watch/checkStats.test.ts`; the voice and chat steps are in `scripts/watch-voice.mjs`). No app code was added for these checks: the link cut is injected into the
  pages by the script, and the throttle uses `window.popcornStreamer`, so the production build has no test hooks.
  Both pages get a fake microphone (a speech-like WAV the script writes into `E2E_OUT`), since voice
  starts at Join; no real microphone is opened and both ends' voice output is muted.

  ```sh
  npm run build
  npm install --no-save playwright-core@1.66.1
  MOVIE_PATH=/path/to/movie.mkv node scripts/watch-check.mjs [normal|simultaneous|catchup|drop|voice|subs|movie]
  ```

  | Scenario | Command | Takes | Asserts |
  | --- | --- | --- | --- |
  | normal | `node scripts/watch-check.mjs normal` | about 3 min | The viewer pauses and the host resumes (neither moves while paused, both resume); host seek to 1:00:00 and viewer seek to 0:20:00 and a rewind all resume on both; gap while playing together at most 200 ms. Reports gap p50/p95/max per stretch, seek-to-playing times (viewer: first window, appended, ready, playing), notes, counters. Needs the full movie (`WATCH_PLAY_SEC`, `WATCH_HOST_SEEK_SEC`, `WATCH_VIEWER_SEEK_SEC` lower the targets for a short clip). |
  | simultaneous | `node scripts/watch-check.mjs simultaneous` | about 3 min | 10 rounds (`WATCH_ROUNDS`) in which both pages press within 0-150 ms of each other (button clicks timed in the pages on one wall clock; the real gap is reported): play/pause on both, both seek to different spots, host pause against viewer −10 s, host toggle against viewer seek. Both pages must hold one shared state (the same digest, the same phase) within 1.5 s of the second press (`WATCH_MERGE_MS`), and play/pause rounds must also have settled by then. After each round both pages are in the same phase, both moving or both still, positions within 300 ms (150 ms when still), within 30 s (timed from the second press; a seek waits for its data); no mismatches on either page; at least one "just after" note shown. Each round's timeline (phase, moving, clock, digest per page) and seek timings are in the report. |
  | catchup | `node scripts/watch-check.mjs catchup` | about 3 min | After a far viewer seek (to 0:30:00, `WATCH_CATCHUP_SEEK_SEC`), the host's send rate is cut to 100 kB/s (`WATCH_THROTTLE_BPS`, through `popcornStreamer.room.setMaxRate`; Chrome's network emulation does not reach WebRTC). Both pages must show "Catching up" and not move; after the rate is restored both show "Back in N", resume within 0.2 s of each other, and the gap over the next 9 s (after 3 s of settling) has p95 under 50 ms. |
  | drop | `node scripts/watch-check.mjs drop` | about 4 min | The link is cut twice by closing both pages' peer connections and signaling sockets (an injected script; new sockets go to a dead local address until restored). Cut of 10 s: "Reconnecting" on both, not "dropped out"; after the restore both play again, show "Back in N", sit within 0.5 s of each other and have not jumped back. Cut of 70 s: "dropped out" on both after 50-90 s (the room gives up at 60 s) with choices offered ("Wait for ..." clicked on both), then the same checks after the restore. At the end both are linked and playing. `WATCH_SHORT_CUTS=N` repeats the short cut, `WATCH_DROP_LONG=0` skips the long one; each restore's way back (sync timeline and the rooms' connection logs) is in the report. After each restore voice is back by itself, both ways and heard. During the first short cut each side writes a chat message: not there while the link is down, then there exactly once on both and marked delivered. Console errors from the deliberately failed sockets in the cut windows are ignored; any other fails. |
| voice | `node scripts/watch-check.mjs voice` | about 3 min | First gives voice's buffer up to 20 s (`WATCH_VOICE_SETTLE_MAX_SEC`) to come down after the link; the rows are in the report. Then 30 s (`WATCH_VOICE_SEC`) of the movie playing in sync with two far viewer seeks: voice in each direction flows and is heard, loss under 1%, concealment under 2%, buffer delay p95 under 200 ms; sync gap p95 under 50 ms. Reports jitter, send rate and dropped frames. Mute on each side: nothing is heard on the other; unmute: heard again. Then voice is made to suffer while the host sends (the viewer stops and starts watching to empty its cache; the host's ceiling is 5x the movie's average rate meanwhile): the movie's ceiling must step down, and recover to where it was within 100 s. **Injected**: loss and concealment added to what `getStats()` reports in the viewer's page. **Real**: the health messages, the monitor, the ceiling on the sender and the recovery. `WATCH_VIEWER_FIRST=1` opens the viewer's page first. |
  | subs | `node scripts/watch-check.mjs subs` | about 2 min | The movie's own `.srt`, if there is one, is on both by itself. Then a made-up file with a numbered cue every second, sent while the movie streams: each cue comes up at the same moment on both screens (p95 within 100 ms) and within 67 ms of its time on each, while playing, with the timing moved, after a far seek and after a drop; while paused both show the same text; removing it removes it for both. Each page has a window of its own and must be drawn at 20 frames a second or more (a hidden tab is drawn about once a second). `WATCH_SUBS_SEC`, `WATCH_SUBS_SEEK_SEC`, `WATCH_SUBS_CUES`. |
  | movie | `node scripts/watch-check.mjs movie` | the movie's length, about 2 h 40 min for the test movie (needs the machine for that long) | Plays the whole movie, the viewer pausing for 20 s every 20 min (`WATCH_PAUSE_EVERY_MIN`) and one viewer seek 2 minutes ahead at half way. Every 5 s (`WATCH_SAMPLE_SEC`) one CSV row (`watch-movie.csv`, written as it goes): gap, positions, phases, JS heap of both pages (CDP `Runtime.getHeapUsage`, and `performance.memory`), cache bytes, windows and evictions, dropped frames, rate nudges, hard seeks, the host's planned worker recycles (read from the page when its diagnostics show it). Asserts: gap p95 under 50 ms (samples 8 s after a pause or seek on); heap of both pages grew less than 200 MB (`WATCH_HEAP_GROWTH_MB`; last third against first third, only for runs of 10 minutes or more); the cache never above its cap; the pauses and the seek resume; "Ended" on both. `WATCH_DURATION_MIN=45` plays 45 minutes, then jumps to 45 s before the end and waits for "Ended" (a 3 minute smoke run: `WATCH_DURATION_MIN=3`). |

  `WATCH_BREAK` breaks things on purpose to show that the assertions can fail: `all`, `stuck` or `no-mic`
  for `voice`; `no-voice`, `no-chat`, `chat-twice` or `no-cut` for `drop`;
  `late` or `no-subs` for `subs`.

  The Mac job runs the normal, simultaneous, voice and subs scenarios on the generated 60 s clip, with the targets
  scaled down (see below), and the subtitles and chat checks.
- **Windows of every shape** (`node scripts/shapes-check.mjs`, after `npm run build`; no movie, headless, about
  half a minute): every screen in 15 window sizes, from a small laptop's to an ultrawide's. Nothing cut off, and
  nothing to scroll to in the lobby and before it. `SHOTS=<folder>` saves pictures, `alone` or `together` runs
  one half, `E2E_PORT` picks the port.
- **Subtitles** (`node scripts/subs-check.mjs`, after `npm run build`; no movie, headless, under a minute):
  see [Subtitles](#subtitles). It needs `playwright-core`; `E2E_PORT` picks the port (default 4191).
- **Chat** (`node scripts/chat-check.mjs`, after `npm run build`; no movie, headless, about a minute):
  keys, pop-ups, full screen, history over a reload, a second tab, swapped roles and delete for both, each
  person with a browser profile of their own.
- **Echo** (`scripts/echo-check.mjs`, by hand, with the person at the laptop; **uses the real microphone
  and speakers**, about 2 minutes): does the movie, playing out loud, reach the other side? A host page
  with the real microphone and the movie loud, a muted viewer page that measures the voice it receives:
  the movie silent (room noise floor), then the same scene with echo cancellation as shipped, then with it
  off (the script replaces the sent track; no app change). Prints the three levels in dB, how much the
  canceller removes and a verdict: pass (within 6 dB of the floor), fail (less than 10 dB removed),
  partial, or inconclusive (the control shows no echo, for example with headphones). Nothing is recorded.
  Instructions and a countdown come before any sound. `ECHO_AT_SEC` (60) picks the scene, `ECHO_SEC` (20)
  the length of each stretch. `ECHO_FAKE=mic` or `ECHO_FAKE=-60,-57,-25` (tones at those levels) try the
  script silently with a fake microphone. `ECHO_MODE=browser` measures the setting a Mac gets (Chrome cancels
  only what it plays itself) instead of this laptop's own (everything the system plays).

  ```sh
  MOVIE_PATH=/path/to/movie.mkv node scripts/echo-check.mjs
  ```
- **By hand** (the two-tab run in a browser you watch): `MOVIE_PATH=... npm run preview`, host tab on
  `http://localhost:4173/?movie=/__movie&tabs=0` (join as host, **Play test movie**), viewer tab on
  `http://localhost:4173/?tabs=0` (join as viewer, **Start watching**), same room and passphrase. The
  viewer panel shows the waits, the cache against its cap and **List storage**; `window.popcornViewer`
  has the numbers. Mute the host tab first.
- **Mac**: `.github/workflows/mac-app-test.yml` (manual run, or a push touching `app/`) generates a 60 s
  4K HDR10 HEVC + E-AC-3 clip with ffmpeg on `macos-15` (arm64), builds the app and runs `scripts/e2e.mjs`
  in the runner's headed Chrome, then `scripts/watch-check.mjs` normal and simultaneous (`WATCH_PLAY_SEC=10 WATCH_HOST_SEEK_SEC=40
  WATCH_VIEWER_SEEK_SEC=20 WATCH_SPAN_SEC=40`, each step at most 4 minutes), `watch-check.mjs voice`
  (`WATCH_VOICE_SEC=25 WATCH_VOICE_SEEK_SEC=40 WATCH_VOICE_SEEK2_SEC=5`, at most 6 minutes) and `subs` (at most 5 minutes) on 1080p and 720p clips, which the
  runner can decode twice, `picture-check.mjs` on the 4K clip, then `subs-check.mjs` (at most 3 minutes) and `chat-check.mjs` (at most 4 minutes); their summaries, reports and the chat log are in the same `mac-app-test` artifact. The spike's job (`mac-player-test.yml`) is separate and unchanged.

## Chat

`src/chat/`: text messages between the two, from joining the room until leaving. Plain dev UI only
(`views/ChatPanel.tsx`); the words come from `docs/design/microcopy.md`.

| File | Role |
| --- | --- |
| `chat/messages.ts` | The `chat` extension message, its strict parsing, the 500-character rule, the order and the delete mark. |
| `chat/session.ts` | `ChatSession`: sending, acknowledgements, matching the histories, deletion, the typing indicator. |
| `chat/seal.ts` | The seal on a side's own messages. |
| `chat/store.ts` | `ChatStore`: IndexedDB and the in-memory fake. |
| `chat/typing.ts`, `popups.ts`, `keys.ts` | Typing timings, the pop-up lane's timings, the shortcuts (all without DOM). |
| `chat/emoji.ts` | Emojis by Discord's names: `:sob:` becomes 😭 before it is sent, and what to suggest from `:so` on. The line of them over the three chat boxes is `ui/emojiLine.tsx`. Country flags are left out: Windows has no pictures of them. |
| `chat/readBack.ts` | Reading back in the chat beside the movie: which messages stand there, how many are new meanwhile, and what the wheel means (a notch is one message, a trackpad adds up). The box and the lines are in `ui/screens/LobbyChat.tsx`. |
| `chat/reactions.ts` | Emoji reactions (above, "Watching screen"): not part of the history. |
| `chat/hook.ts` | `installChatHook`: `window.popcornChat`. |

### Message format

`{ id, from, seq, ts, text, at, movie?, seal }`: a random id, the sender's chat identity (kept with the history), a
per-sender sequence number, a timestamp, the text (1 to 500 characters after trimming, control
characters made spaces) and the movie position in seconds (null outside the movie). `ts` is the
sender's clock, but never earlier than anything it had already seen, so a reply sorts after its
question even when the clocks differ. Both sides sort by `ts`, then sender, then `seq`.

On the wire: `{ t: 'chat', k }` with `k` = `sync`, `msg` (a page), `ack` (ids) or `typing`. Anything
malformed is ignored.

### Delivery and history

- On every (re)connect each side sends `sync`: the ranges of sequence numbers it holds per sender, and
  the delete mark. Each then sends what the other lacks, in pages of at most 16 messages and 12,000
  characters, one page at a time (the next goes on the acknowledgement), so sync and other control
  messages are never held up. Undelivered messages go first, then history, oldest first.
- A new message goes out once it is stored (or after 1 s if storage hangs). Sent earlier, a tab closed in
  between would reuse its number, and the other side would take the next message for one it has.
- The receiver acknowledges by id and drops duplicates by id. A message of this side's own stays
  pending (saved, so it survives a reload) until acknowledged, and shows "Not sent" while there is no
  link. A page unacknowledged for 10 s on a live link is sent again.
- Only messages not yet acknowledged pop up on arrival; history that is merely being filled in does not.
- The typing indicator shows after 1 s of typing and goes 3 s after the last key, when the message
  arrives, or when the link drops.

History is in IndexedDB, database `popcornsync-chat-<hash of room and passphrase>`, on the two
laptops only. It is the same database whoever hosts, so the history stays when the two swap roles (with
`?tabs=0`, both people in one browser, it is split by role). Without IndexedDB, or when it is full, chat carries on in memory and says so.

Only one tab can have a history open: it is held with a Web Lock until the session ends. A second tab of
the same room waits for it, so it reads what the first one last wrote; a tab whose room is taken over ends
its chat.

### What the other side may not do

- **Write in this side's name.** Each side seals its own messages (HMAC-SHA-256 over all fields, with a secret
  that stays in its history and is never sent). The other side stores the seal and sends it along. A message
  that comes in as this side's own, after a loss, is only taken when its seal is right. Messages from before
  there were seals have none, so those don't come back after a loss.
- **Flood.** `BUDGET` in `session.ts`: about 11,000 messages at once (a whole lost history), then a few a second;
  syncs and "is typing" cost as well. What is over is dropped without an acknowledgement, so an honest side sends
  it again. The newest 10,000 messages of each person are kept (`KEEP`), counted apart, so that nobody pushes out
  the other's. Pop-ups: at most 30 of theirs in 30 s.

### Deletion

"Delete for both" removes the history here and records a mark: per sender, the last sequence number
deleted. The mark travels in `sync`, at once or when the other
side next connects, and deleted messages are refused from then on, so the history exchange cannot bring
them back. A message the other side wrote that never reached the deleter is not deleted: it is
delivered as usual.

### Pop-ups and keys

At most three over the picture, above the bottom 20%, each for 5 s + 60 ms a character (up to 12 s)
then a 600 ms fade; hovering holds them. T or Enter opens the box, Enter sends, Esc closes, H shows the
history. Shortcuts are off while a text field has focus or the delete confirm step is open. In full screen
the pop-ups and the box go into the full-screen element, except when that is the bare video (the browser's
own full-screen button), which can show nothing else.

### Check in Chrome

`node scripts/chat-check.mjs` (after `npm run build` and `npm install --no-save playwright-core@1.66.1`; about
a minute, no movie, no window): keys, pop-ups, full screen, reload, second tab, swapped roles, delete for both.

### Stats hook

`window.popcornChat`: `ready()`, `send(text)` (the id, or null), `messages()` (with `mine` and
`delivered`), `stats()` (`sent`, `acked`, `resent`, `duplicates`, `rejected`, `pending`, `count`,
`linked`, `peerTyping`, `storageFailed`) and `deleteAll()` (no confirm step).

## Subtitles

Both people see the same `.srt` at the same moment of the movie. The file and the timing are shared;
on/off, size and the dark box are each person's own. The words are those of `docs/design/microcopy.md`
(`timing.*`, `note.subs*`, `movie.subs.*`, `settings.subs*`); the look is plain dev UI.

### Modules

| File (`src/subs/`) | What it does |
| --- | --- |
| `srt.ts` | Encodings, parsing, limits, and `CueIndex` (which cues show at a time) |
| `files.ts` | Which `.srt` goes with which movie, the language in a file name, the movie key |
| `messages.ts` | The `subs` extension message and its validation |
| `session.ts` | `SubsSession`: the shared state, the order of changes, the file transfer |
| `notes.ts`, `keys.ts`, `settings.ts`, `hook.ts` | Notes, keys, own settings, `window.popcornSubs` |

`views/SubsPanel.tsx` draws the layer and the controls; `views/pickFiles.ts` reads folders and drops.

### Reading a file

UTF-8 with or without a BOM, UTF-16 with a BOM, and Windows-1252 when the bytes are not valid UTF-8.
CRLF, LF or CR; numbers missing or wrong; blank lines missing or extra; `,` or `.` before the
milliseconds. A cue that cannot be read, is empty or does not end after it starts is skipped. `<i>`,
`<b>` and `<u>` are kept; other tags and `{\an8}`-style codes are dropped; text is only ever rendered as
text. Over 5 MB, over 20,000 cues, or nothing readable: refused with a message.

### Finding the file

The page sees only what it is given: **Choose a folder** (the folder and `Subs`/`Subtitles` in it), the
movie and `.srt` picked together, or files or a folder dropped on the movie section. The match, ignoring
case: `Movie.srt`; else `Movie.<lang>.srt` (this browser's language, then English, then the first); else
the only `.srt` there, unless the folder holds other movies it could belong to. With several unrelated
files nothing is picked. With several movies the person chooses one.

### Sharing

The state is the host's movie (a hash of name and size), a file register (content SHA-256, name,
language, who) and a timing register (ms, and the file it belongs to). Positive timing is later.

- Each register has a counter and an author id; the higher counter wins, then the higher id. A change by
  hand counts `max(previous + 1, now)`, so it beats everything seen before, and of changes made apart the
  later one wins (as far as the two laptops' clocks agree).
- A file found beside the movie counts from 1: it never replaces a choice made by hand, and never brings
  back removed subtitles.
- Registers of another movie are dropped; the host's movie counts. A host that has reloaded and not yet
  opened its movie takes over what the viewer holds.
- The file goes in pages of 9,000 bytes: `get` (which acknowledges the page before), `page`. One page is
  on its way at a time, so sync, voice state and chat are not held up. A transfer resumes after a drop.
  A file whose hash does not match is thrown away and asked for again, three times per link.
- Each laptop keeps the last five files of this movie, each with the timing it had (`view().files`). Which one
  is in use is shared, the list is not. `choose(id)` goes back to one, for both, and sends nothing if both have it.
  Added again, the same file (by its hash) is not listed twice. The list goes with the movie, or with the page.
- Added by hand: `add()` for one, `addAll()` for several (all are kept; used is the one in the language in use,
  then this browser's, then English, then the first). While new ones are on their way to the other laptop, the
  old ones stay on its screen. Who adds subtitles gets them turned on; the other's switch stays theirs.
- What can't be used is said in the subtitles bar (or over the picture for 8 s, after a drop), and what is in use
  stays. During the movie a drop only ever adds subtitles.
- Chrome leaves full screen for the file window. The page goes back in after it, or with the next press.
- Nothing is stored. Only on/off, size and box are kept, in `localStorage`
  (`popcornsync-subs-settings`). A viewer that leaves the room forgets the file.

### Showing

A layer over the picture, with its own movie position (the player's, as sync measures it) checked every
frame. Size is 5.1, 6.3 (default), 7.8 or 9.3% of the picture's height. It takes no clicks and moves into
the full-screen element. Keys: C on or off; `[` and `]` 0.1 s, every 250 ms after 500 ms while held; off
in a text field and in chat's confirm step. Steps go out as one change 400 ms after the last.

### Stats hook (`window.popcornSubs`)

`state()`, `cueCount()`, `at(sec)`, `onScreen()`, `stats()` (pages sent and received, rejected, states
sent), `settings()`, `add(name, text)`, `retime(ms)`, `reset()`, `remove()`, and `preview(on)`, which
draws the layer over the page's first video by that video's own time (for checks without a movie).

### Check in Chrome

`node scripts/subs-check.mjs`: two headless Chrome profiles in one room, no movie. Finding the file
(folder, several files, drop, folder picker, the `/__subs` hook), sharing both ways, timing from both
sides and at once, keys, the layer's place and size, a cue within 50 ms of its time, full screen, a late
join, both reloads, and nothing but the settings left in storage.

### Known limits

- With a real movie, cues came up within 40 ms of their time on both screens (`watch-check.mjs subs`). The
  folder picker and dropping a real folder are not covered by any script.
- Two lines at the two larger sizes reach above the bottom 20% of the picture.
- The only full screen is the host's movie stage (the viewer's dev panel has none).
