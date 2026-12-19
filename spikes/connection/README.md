# Connection spike

Throwaway test: can two browsers in different homes link up directly (WebRTC, no server of our
own) and hold a movie's bitrate for 30 minutes, also while the sending tab is in the background? The
answer decides whether live streaming works as planned or download-first is needed.

Only test bytes are sent. No movie data, no TURN relay.

## How it works

1. **Signaling**: both sides join a [trystero](https://github.com/dmotz/trystero) room (Nostr
   strategy) with the same room name and passphrase. The passphrase is trystero's `password`, so the
   offers and answers on the public Nostr relays are encrypted. ICE uses trystero's default public
   STUN servers (Google, Cloudflare); there is no TURN, so a link that cannot go direct fails.
   - Relays: the spike passes its own list of 5 Nostr relays (`src/lib/relays.ts`), not trystero's
     pick. trystero's pick for this app included one unreachable relay, and a dead relay makes the
     browser log a WebSocket error on every reconnect attempt (trystero backs off up to one a
     minute, but the errors keep coming). To use other relays, add
     `?relays=wss://relay.one,wss://relay.two` to the page URL. Both sides must share at least one
     relay, so give both the same list. The list in use is in the log (`relay-list` event,
     `settings.relays`).
2. **Channels**: once trystero reports the peer, both sides take the `RTCPeerConnection` from
   `room.getPeers()` and create two pre-negotiated channels (`negotiated: true`, so no extra
   signaling): `control` (id 10, JSON) and `bulk` (id 11, binary). Both are ordered and reliable.
   trystero's own channel is left alone. A message on a pre-negotiated channel is dropped if the
   other side has not created it yet, so each side repeats a `hello` on `control` until it hears one:
   every 500 ms for 30 s, then every 2 s for as long as the peer stays attached.
3. **Rate test**: the side that clicks **I send** asks the other to receive, then sends 64 KiB
   messages, each carrying the test id and a sequence number.
   - Paced targets (28, 70 Mbps) are sent at target + 8 % (30.24 and 75.6 Mbps), so a healthy link
     measures at or above the target every second despite message granularity and ramp-up. The
     received rate of a paced run is therefore the paced rate, not the link's capacity; Max measures
     capacity. The summary says this next to the rate.
   - Pacing is a token bucket; the bulk channel's `bufferedAmount` never goes above 4 MiB, and it is
     refilled on `bufferedamountlow` (threshold 1 MiB). The other wake-ups are network events: the
     receiver acks every message and sends a tick every 25 ms on `control`. Chrome throttles timers
     in hidden tabs (about once a second) but not network events, so the sender can sit in a
     background tab as long as the receiver tab stays visible. The only sender-side timer is a single
     credit timeout, used when nothing else is due.
   - The receiver checks the sequence (gaps, missing, out of order) and the gap between arriving
     messages (a stall is more than 1 s with no data).
   - When the time is up the sender says how many messages it sent; the receiver waits for the rest
     (up to 10 s), writes its summary and sends a copy back, so the sender's log has the verdict too.
4. **Measurements**: bytes are counted into the second they were sent or received in, by event
   time, so a late timer never moves bytes between seconds. Each second also records
   `bufferedAmount`, the app round trip (a ping/pong on `control` once a second), the ICE round
   trip, the visibility of both tabs (`vis` for this tab, hidden if it was hidden at any point in the
   second; `peerVis` for the other tab, as it last reported), and the selected ICE candidate pair id
   from `getStats()`. Candidate types (host, srflx, prflx, relay), protocol and IP family are logged;
   IP addresses are not.
5. **Sleep and pauses**: each side compares `Date.now()` with `performance.now()` on every tick and
   message. If they drift apart by more than 2 s (on some systems `performance.now()` stops during
   sleep), or no code ran for more than 5 s (a frozen page), the side logs *device slept or paused*
   and tells the other side. Stalls that overlap such a pause are listed but not judged.

If the other side leaves or its channels close mid-test, the test stops and is recorded as
`peer-left`. Leaving and joining again, or the other side rejoining, works without reloading.

## Run it

Node 22.12 or later (vitest 5 needs it).

```sh
npm ci
npm run dev          # http://localhost:5173
npm run build        # tsc --noEmit, then vite build into dist/
npm run preview      # serves dist/ on http://localhost:4173
npm test             # vitest
npm run typecheck
```

Two tabs of one browser on one machine work for a local check (they connect host to host).

`BASE_PATH` sets the Vite base (default `./`). The build for GitHub Pages:

```sh
BASE_PATH=/PopcornSync/spikes/connection/ npm run build
```

In Git Bash on Windows add `MSYS_NO_PATHCONV=1` in front
(`MSYS_NO_PATHCONV=1 BASE_PATH=/PopcornSync/spikes/connection/ npm run build`); without it Git Bash
rewrites the value into a Windows path. In PowerShell: `$env:BASE_PATH='/PopcornSync/spikes/connection/'; npm run build`.

Chrome or Edge, current versions, on both sides.

## Test procedure for the two homes

The page will be published on GitHub Pages at
**https://shreyansh303.github.io/PopcornSync/spikes/connection/** (HTTPS is required: trystero's
encryption needs a secure context, and the friend cannot reach a localhost server). Both sides open
that address.

Before starting: agree on a room name and a long passphrase (send the passphrase privately, not in
the same message as the room name). Both laptops on power, with sleep turned off for the next hour,
on the network you will use for movie nights. Close big downloads and video calls.

1. **Host (Windows, the sender) joins first**: open the page, type the room name and passphrase,
   click **Join**. The status says *Waiting for the other side to join*, with how many relays are
   connected (at least 1 is needed; 3 to 5 is normal).
2. **Friend (Mac, the receiver) joins** with the same room name and passphrase. Both pages should
   say *Connected* within about 10 to 25 s. Check the **Connection** row: *direct (peer to peer)*
   is what we want. If it never connects, download the log on both sides anyway and send them.
3. **Quick check**: host picks **28 Mbps** and **2 min**, clicks **I send**. Both watch the numbers
   for a minute. If the last-second rate stays at about 30 Mbps, go on. If not, stop and send logs.
4. **Main run**: host picks **28 Mbps** and **30 min**, clicks **I send**.
   - **Friend (receiver): keep the test tab visible, in front, for the whole run.** Do not switch
     tabs, minimize, or let the screen lock. If the receiver tab is hidden for any part of a paced
     run (5 s or more in total), the result is INCONCLUSIVE, because a hidden receiver slows its own ticks and a slowdown
     could then be the browser's and not the network's.
   - Host (sender): after about 5 minutes, switch to another tab in the same window (or another app)
     and leave the test tab in the background for at least 15 minutes, then come back for the last
     few minutes. Do not minimize the browser window for the whole run and do not close the tab.
   - Neither side clicks anything until the **Last test** box appears (about 30 minutes).
5. If time allows, repeat step 4 with **70 Mbps** (big 4K remuxes), then one 2 min **Max** run to
   see the ceiling.
6. **Send the log back**: the friend clicks **Download log** (a `.json` file, about 1 to 3 MB) and
   **Copy summary**, and sends both to the host (chat or email). The host downloads their own log
   too. The page warns before closing if a test result has not been downloaded; the log lives only
   in the open tab, so download before closing or reloading.

If Chrome's Memory Saver discards the background tab, the log is lost: add the site under
Settings > Performance > "Always keep these sites active" before the run.

## Reading the summary

**Copy summary** gives the last test, for example:

```
PopcornSync connection test #3336901005, RECEIVER
Result: PASS
Target: 28 Mbps. The sender paced at 30.24 Mbps (target + 8%), so the rate below is that paced rate, not the link's capacity
Ran 30:00 of 30:00 (completed), started 2026-12-20T20:01:53.036Z
Average received: 30.24 Mbps (paced at 30.24); worst 10 s: 30.2 Mbps; seconds at or above the 28 Mbps target: 100%
Stalls (over 1 s with no data): 0, longest 0.00 s; longest gap between messages 0.06 s
Sequence: 103843 messages, 0 gaps, 0 missing, 0 out of order (sender sent 103843)
Connection: direct the whole run; srflx/udp -> prflx/udp, IPv4
Tabs hidden: receiver 0 s, sender 912 s (30.24 Mbps while the sender was hidden), both at once 0 s
This browser: ...
Sender browser: ...
```

- **Result** (receiver only):
  - **PASS**: a paced run where the receiver averaged at least the target, no stall went over 2 s,
    there were no sequence gaps, missing or reordered messages, the link was direct the whole run,
    and the run finished.
  - **FAIL**: any of those checks failed; the reasons are listed under it. A test that broke off
    because a side left is FAIL. Sequence problems, a connection that was not direct, and the other
    side leaving are FAIL even when a tab was hidden or a device slept (throttling cannot cause
    them); the hidden time or pause is added as a note.
  - **INCOMPLETE**: stopped early with every check passing so far.
  - **INCONCLUSIVE**: nothing that throttling cannot cause went wrong, but the receiver tab was
    hidden for 5 s or more in total (this includes both tabs hidden at once), or a device slept or
    paused. Then the rate and stall checks are not judged: the cause is listed first, and a failed
    rate or stall check follows as "also: ...". Rerun with the receiver tab visible and sleep off.
    A hidden receiver under 5 s in total (a brief tab switch) is listed but not judged.
  - **MEASURED**: a Max run. No pass or fail; read the average, worst 10 s, stalls and gaps.
  - The sender's summary has no verdict; it carries the receiver's summary below its own when that
    arrived.
- **Target** and the paced rate are shown separately: a paced run's average is about the paced rate
  (target + 8 %) on a healthy link and lower on a slow one; it never shows more than was sent.
- **Average** is all bytes over the whole run. **Worst 10 s** is the lowest 10-second window: the
  closest thing to "would the video have paused". **Seconds at or above target** counts full
  seconds only.
- **Stalls**: gaps of more than 1 s between arriving messages. One or two short ones are survivable
  with a buffer; anything over 2 s fails. Stalls during a sleep or pause are counted separately and
  not judged.
- **Connection**: the selected candidate pair, local side first. `host` is a local address, `srflx`
  the public address seen by STUN, `prflx` an address learned during the checks, `relay` a TURN
  server (there is none here). *direct the whole run* is what we need. `mDNS` or `unknown` as the
  family is normal for host candidates (browsers hide local addresses).
- **Tabs hidden**: seconds each role's tab was in the background, how many of them overlapped, and
  the rate while the sender was hidden. The key question is whether the sender's hidden time shows
  the same rate as the rest.
- **Device slept or paused** (only shown when it happened): which device, how long, and when.

The JSON log has everything behind it: `tests` (both summaries), `samples` (one per second while a
peer is attached; `testId` marks the test's seconds), `events` (joined, relay list, relays, peer
joined/connected/left, ICE and connection state, candidate pair changes, channel open/close/error,
visibility of both tabs, page freeze/resume, device slept or paused, test start/stop, stalls,
sequence problems, errors), `pairs` (candidate pair details by id) and `settings`. It contains the
room name but not the passphrase, and no IP addresses.

## Known limits

- The control channel has no cap on its `bufferedAmount`. Its traffic is small (ticks every 25 ms,
  an ack per bulk message, about 133 a second at 70 Mbps), but during a long outage those messages
  queue up until ICE gives up.
- A sleep or pause of the other device is only known once it wakes up and reports it, so its timing
  on this side is approximate (a 3 s margin either side).
- Both tabs hidden on one machine (round trip about 1 ms) batches a paced stream into once-a-second
  bursts; such runs are INCONCLUSIVE by design.
- The pause detector also fires on a wall-clock step of more than 2 s (an NTP correction or a manual
  clock change), and on more than 5 s with no code running in a heavily throttled tab. Either turns a
  paced run INCONCLUSIVE with the cause "device slept or paused". Rare, and shown in the summary.
- `?relays=` accepts any wss host, including loopback and LAN addresses (for example
  `wss://127.0.0.1:1`). Signaling is encrypted, so a crafted link can only change where the page
  opens WebSockets, not expose anything.

## Files

- `src/lib/session.ts`: trystero room, channels, test protocol, sampling, log.
- `src/lib/pacer.ts`: pacing and flow-control decisions (pure).
- `src/lib/aggregate.ts`: per-second byte counting by event time.
- `src/lib/receive.ts`: sequence and stall checks.
- `src/lib/pauses.ts`: sleep and pause detection.
- `src/lib/summary.ts`: summary math, verdict rule, plain-text summary.
- `src/lib/candidates.ts`: selected candidate pair from `getStats()`.
- `src/lib/relays.ts`: Nostr relay list and the `?relays=` override.
- `src/lib/protocol.ts`: bulk header and control messages.
- `src/lib/log.ts`: event log and the JSON file.
