# PopcornSync app

The real app: a website for watching a movie together. So far it has the media pipeline carried over
from the player test (`spikes/player`), the net layer (rooms and a data link between two browsers, see
[Net layer](#net-layer)) and a plain shell around them. Streaming and sync come later.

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
| `net/` | The net layer, below. |
| `browserCheck.ts`, `SafariNote.tsx` | Pure Safari detection (unit tested) and the note. |
| `views/` | `LocalMovieView` (the test view), `Diagnostics` and `NetDevPanel`. |
| `test/` | Test helpers: real-file `NodeByteSource`, a synthetic MKV builder and a fake AAC encoder. |

`scripts/local-movie-plugin.mjs` is the `/__movie` hook; `scripts/ffmpeg-node.mjs` loads the same wasm
core in Node for the real-file tests.

## Net layer

`src/net/`: two browsers join one private room, open a direct link and exchange control messages and
movie windows. What a window contains is up to the caller (bytes in, the same bytes out).

### Modules

| File | Role |
| --- | --- |
| `room.ts` | `joinRoom(roomName, passphrase, displayName, { role })` returns a `Room`: signaling, retries, exactly two people, reconnects, stats, log. `room.leave()` cleans up everything. App id `popcornsync-app-v1`. |
| `link.ts` | `Link`: one link session over a control and a bulk channel (hello, ping/pong, requests both ways, cancel, window-done, progress, errors, extension messages). Knows nothing about trystero. |
| `scheduler.ts` | `SendScheduler`: the sender's queue of outgoing windows and the flow control on the bulk channel. |
| `reassembler.ts` | `Reassembler`: the receiver's side: frames in, checked whole windows out. |
| `protocol.ts` | Message types and validation, frame encode/decode, limits, SHA-256. |
| `signaling.ts` | The `Signaling` interface Room needs; `trysteroSignaling.ts` implements it with trystero's Nostr strategy. |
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
- **Exactly two, and who gets the seat** (the place of the other person). Each side decides when
  someone says hello:
  1. The seat holder's client id: that person on a newer link takes over their own seat.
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
- **Reconnect**: when the link drops without a `bye` (channels close, the connection fails, or 20 s of
  silence), the room emits `link-lost`, rejoins signaling after about 2 s if nothing else is connecting,
  and keeps retrying. Each link has fresh session ids, so frames of the old link cannot mix in. Outstanding
  requests of the old link fail with reason `link-lost` (partial windows are dropped), and everything the
  other side had asked of this side is void (`cancelled` with `all: true` and that link's number). When
  the same person is back the room emits `link-restored` (and `peer-connected` with `restored: true`):
  ask again for what is still needed. If only the other side noticed the drop and comes back while the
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
  `RangeError`; kept for later links. `stats()`: phase, peer, attempt, relays, connection kind, control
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
| `progress` | `bytes` | Receiver to sender: total bulk bytes received on this link (flow control). |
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
allocates a window's buffer once, from the first frame's total length; frames must arrive in order;
`window-done` may come before or after the last frame (different channels). The window is delivered as
one `Uint8Array` once length and SHA-256 match. SHA-256 (SubtleCrypto) rather than CRC32: built in, runs
off the main thread, and catches a mixed-up window as well as corruption.

**Limits**: window at most 64 MiB (so at most 1,025 chunks); frame at most 64 KiB; control message at
most 16 KiB of JSON (a longer one is not sent: `send()` returns false); 256 items per `req` or
`cancel`; names 64 characters; error code 64 and message 500 characters; window index up to 2^31 - 1.
Receiver: 64 outstanding requests, 256 MiB being assembled in total (more fails with reason `limit`).
Sender: 256 queued requests (more get `error` `queue-full`).

### Sending: queue and flow control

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
window after 5 s with nothing to send. Default ceiling 120 Mbps (`maxRateBps`, null for none): in the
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
never hears `sig` leave), and `hub.vanish(sig)` takes a member away with no goodbye (a crash). See
`src/net/*.test.ts`.
