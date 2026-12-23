# PopcornSync user flows

Four flows from the brief. Each box names the mockup frame it lands on (for example `A1`); the frames are in [mockups/](mockups/index.html). "You" is whoever is holding the laptop in that flow, and Alex is the other person.

## 1. First-time viewer, from an invite link

Alex made the room and sent you the link. The goal is to get from "what is this?" to watching together in under a minute, with nothing to install and nothing to set up.

```mermaid
flowchart TD
  L([You open the invite link]) --> B{Which browser?}
  B -- Safari or Firefox --> S[A4: Open this in Chrome<br/>copy link button]
  S --> L
  B -- Chrome --> K{Key in the link<br/>and its checksum OK?}
  K -- No --> KM[A3: This link needs its key<br/>paste the key, or ask Alex]
  KM -- valid key pasted --> V
  K -- Yes --> V{Can this laptop<br/>play ordinary video?}
  V -- No --> VX[A5: This laptop can't play the movies yet<br/>Check again / Join anyway]
  VX -- Join anyway: voice and chat only --> P
  V -- Yes --> P{Is Alex here?}
  P -- Yes --> J1[A1: Alex saved you a seat<br/>name prefilled, Join Alex]
  P -- No --> J2[A2: Join and wait]
  J1 -- Enter --> LB[C4: Lobby, viewer<br/>Alex is choosing]
  J2 -- Enter --> W[F4: Alex isn't online<br/>connects by itself]
  W -- Alex opens PopcornSync --> LB
  W -- 10 min with no one --> OLD[F5: maybe an old link<br/>paste a new link]
  LB -- Alex picks a movie --> R[C4 then C3: I'm ready]
  R -- both ready, either presses Start --> M[D1: Watching, full screen]
```

What you have to do: press Enter once to join and press "I'm ready" once. Your name is prefilled from the invite and can be left as it is.

## 2. Host starting a movie night

The room already exists (B1 and B2 happen once, the first time).

```mermaid
flowchart TD
  O([You open PopcornSync]) --> R{Room saved<br/>on this laptop?}
  R -- No --> B1[B1: Make the room] --> B2[B2: Send Alex the link] --> C1
  R -- Yes --> C1[C1: Lobby, no movie yet]
  C1 -- Choose movie, or drop a file or folder --> CHK{Checks on the file<br/>a few seconds}
  CHK -- Dolby Vision only / wrong format / unreadable --> C5[C5: This file won't play<br/>choose another file] --> C1
  CHK -- OK --> AL{Alex here?}
  AL -- No --> WAIT[C1 with the movie on the marquee<br/>copy invite link] --> AL
  AL -- Yes --> T[Connection test, about 10 s]
  T -- fast enough --> C2[C2: Alex getting ready]
  T -- too slow --> C6[C6: Send it to Alex first?]
  C6 -- Stream anyway --> C2
  C6 -- Send it ahead --> DL[Flow 4]
  C2 -- Alex presses I'm ready --> C3[C3: Both ready, Start focused]
  C3 -- either presses Start --> CD[3-2-1 on the marquee,<br/>full screen on both] --> D1[D1: Watching]
  D1 -- video ends --> F1[F1: That's a wrap]
  F1 -- Pick another movie --> C1
  F1 -- Watch again --> CD
```

## 3. Reconnecting mid-movie

The link between the laptops drops while the movie plays. The same flow applies whichever side lost the connection.

```mermaid
flowchart TD
  P([Playing in sync]) --> X[Link drops]
  X --> BOTH[Both pause on the same frame<br/>D13: Reconnecting to Alex]
  BOTH --> Q{Back within 60 s?}
  Q -- Yes --> N[Note: Alex is back] --> CD[D9: Back in 2] --> P
  Q -- No --> G[D14: Alex dropped out<br/>Wait for Alex, focused / Keep watching alone]
  G -- Wait --> W[Keeps listening, no time limit] -- Alex returns --> CD
  G -- Keep watching alone --> SOLO[Host plays on.<br/>Alex's chip shows 'left']
  SOLO -- Alex returns --> J[Alex joins at the host's spot.<br/>Note: Alex is back, missed 4 min] --> P
  X -. the host's laptop slept or the tab closed .-> SL[D15 on the viewer's laptop:<br/>Alex's laptop is asleep] -- wakes --> CD
```

Why both pause: keeping one person playing while the other is stuck would leave you out of sync, and that is worse than a short pause.

## 4. Download-first night

The connection test showed the link is slower than the movie needs (C6). The host sends the movie ahead to the viewer's laptop, and you start as soon as the rest can arrive faster than you watch.

```mermaid
flowchart TD
  C6([C6 on the host: Send it to Alex first?]) -- Send it ahead --> ASK[C8 on Alex's laptop:<br/>Save the movie here first? 61 GB]
  ASK -- Not tonight --> BACK[Host sees: Alex chose not to save it.<br/>Stream anyway, or choose a smaller file]
  ASK -- Save 61 GB --> SPACE{Enough free space?}
  SPACE -- No --> FULL[Alex sees: needs 61 GB, 40 GB free.<br/>Host sees the same]
  SPACE -- Yes --> SEND[C7: Sending to Alex<br/>progress, time left, marker]
  SEND -- tab closed or connection lost --> RES[Sending pauses.<br/>Picks up where it stopped next time]
  RES --> SEND
  SEND -- enough has arrived to play through --> EARLY[Start early unlocks on both]
  EARLY -- Start --> D1[D1: Watching, rest keeps arriving]
  SEND -- 100% --> FULLDONE[Start the movie] --> D1
  D1 --> END[F2 on Alex's laptop:<br/>saved copy deleted, or kept if chosen in Settings]
```

"Enough to start" is when what has arrived, plus what will arrive during the rest of the movie at the measured speed, covers the whole runtime with a 10-minute margin. The marker on the progress bar shows that point.
