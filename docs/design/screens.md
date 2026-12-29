# Screen inventory and interaction spec

Every screen and state from the brief, with the mockup frame that shows it. Frames are 1440 × 900 and live in [mockups/](mockups/index.html); open a page and its frame IDs match the ones here. Strings for every state are in [microcopy.md](microcopy.md).

## Screen inventory

### 0. The front page (no room yet, no invite) — [front-laptop-2.html](mockups/front-laptop-2.html), "door"

The window is the door of the app's corridor. After 0.7 s it opens, once in a visit, on one room that is half yours (brick) and half your friend's (wood): the two of you from behind, one film across both. The headline is the lit sign over the door, and the words and the button stand between the two chairs. Each half has its name with a pause and a popcorn button: a pause on either is for both, and the words beside the name say who did it. What the two write in the chat stands over their chairs. The little movie is drawn from its time alone (`front/scene.ts`), so there is nothing to download; it stands still out of sight, and with reduced motion (the door is open then) until someone presses play. Under it the three steps in portholes, a white notice with what to bring, and the button again.

- **Make a room** leads to the form (section 2), one step in the tab's history: Back returns here. In Safari and Firefox it leads to A4.
- **Join with a link** opens the same dialog as on the doors (section 2b). Not in Safari and Firefox.
- **A phone, a tablet or a window up to 1020 px wide** gets a layout of its own ([front-phone-2.html](mockups/front-phone-2.html), "door"): the corridor's door under a lit sign. It opens by itself after 0.7 s, or at a tap, on one room that is half yours and half your friend's, with one film across both. A tap on either half pauses it, and a chip says who did. One sentence and one button, all in the first view; under it the steps in portholes on the door's leather, a white notice with what to bring, and the button again. With reduced motion the door is open from the start. On a phone the button is "Share the link": the share menu, or else the clipboard, or else the address to read.
- Whoever has a room never sees it: they start at their doors. Removing the last room leads here.
- At the bottom, and under the doors: Privacy (`privacy.html`, which works without JavaScript) and Report a problem (GitHub's form), both in a new tab.

### 1. Invite and first open (viewer, first time) — [first-run.html](mockups/first-run.html)

| State | Frame | Notes |
|---|---|---|
| Link valid, Alex is here | A1 | Name prefilled from the invite. Enter joins. |
| Link valid, Alex isn't here | A2 | "Join and wait". Saves the room on this laptop. |
| Key missing or wrong | A3 | Paste-the-key field with inline error. The key carries a checksum, so cut-off and mistyped keys are caught at once. |
| Opened in Safari or Firefox, or on a phone | A4 | Copy link button. Names Chrome only; Edge isn't blocked, just not promised. Without an invite: the front page (section 0), and this only after "Make a room". |
| Browser can't play ordinary video | A5 | Only when even 1080p H.264 won't play, which is rare. Whether a certain movie plays (4K HDR, say) is asked on both laptops once it is chosen. Check again / Join anyway (voice and chat only). |

### 2. Room setup (host, first time) — [first-run.html](mockups/first-run.html)

| State | Frame | Notes |
|---|---|---|
| Make the room | B1 | Your name, who it's for (optional), a note on the invite (optional). |
| Room made | B2 | Invite link with copy, key in groups of four, warning that the key is the only lock. |

### 2b. Your rooms (everyone who has been in a room) — [rooms.html](mockups/rooms.html)

| State | Frame | Notes |
|---|---|---|
| Several rooms | H1 | The first screen when the site is opened without a link. Every room is a pair of doors under the other person's name, with the movie that was left unfinished. All are shut and dark at first. The one pointed at or focused lights up (sign, portholes, round the edges) and shows Copy link and Remove; a click or Enter swings it open in half a second, the rest goes dark, and you are in. From the fourth room on the doors are smaller, six beside each other, so that eleven rooms and "New room" are on the screen at once; past that it scrolls. |
| One room | H2 | |

A link goes to its own room, never here. A reload stays in the room the tab is in. "Join with a link" asks for the link, "New room" opens E7.

### 3. Lobby — [lobby-quiet.html](mockups/lobby-quiet.html), direction C

One thing is said once, and what goes well is not said at all. The board has everything there is to choose from, equally big: a movie or a folder from this laptop on one ticket, and the screen beside it; then the movie, on one line what it is, and "Change", which brings the choices back (the movie stays until something else is really picked). Under it one ticket for the two: who made the room at the left, the other at the right, Start or "I'm ready" between them. While the other one isn't here, their end is torn off. What a grey button waits for is in its title and for a screen reader.

The states below are drawn in [lobby.html](mockups/lobby.html), from before; what they say still counts, the layout doesn't.

| State | Frame | Notes |
|---|---|---|
| Waiting for the other person, no movie | C1 | Empty ticket for Alex with "Copy invite link". |
| Other person here but not ready | C2 | Start disabled with the reason underneath. |
| Both ready | C3 | READY stamps, Start focused, on both laptops. |
| Viewer's side, host choosing | C4 | "I'm ready". "Choose one yourself" lets the viewer host tonight. |
| Movie checks failed | C5 | Dolby Vision only shown; wrong format and unreadable use the same card. |
| Connection too slow, offer download first | C6 | Measured speed against what the movie needs, time estimate. |
| Download first in progress (host) | C7 | Progress, time left, marker for "enough to start", Start early. |
| Download first, viewer asked for space | C8 | Space needed, free space, time. |
| Couldn't connect (no direct route, no relay) | C9 | Steps to try, retries every 30 s. |
| Connection status, all states | C10 | Not here yet, connecting, testing, connected, slow, the long way round (relay), reconnecting, can't reach, offline. |

### 3a. The other screens, after the lobby

The same rule everywhere but in the player: once, and only what someone needs right now. The mockups are from before; what they say about states still counts.

- **Sharing a screen and the end of the movie** stand on the lobby's one long ticket, with "Stop sharing" or the next step between the two names. The less important way out is on the board, without a box. Sharing the only screen there is shows no small picture of it, which would hold this page over and over.
- **Making a room, the link, the invite:** the stub holds the one button. No steps, no second copy of the key: it is in the link, and in Settings.
- **Settings, chat, the doors:** no line under a control that its name explains already. A line stays where something is shared, gets lost or can go wrong.

### 3b. The bar over the lobby and the end screen — [topbar.html](mockups/topbar.html), direction B

- **The ticket in the middle**: the connection, and after the tear line the microphone and the headphones. White once the two are linked, a dashed outline until then. It keeps its size when a voice goes off.
- **The voice buttons are icons only.** Off is filled in and crossed out. A microphone nobody has asked for yet is crossed out but not filled. One that can't be used (blocked, none found) has a small "!" as well, so that it doesn't look like you muted yourself. Their names say how it is, then what a press does.
- **The microphone's question** is one line under the bar, and so is what to do when Chrome blocks it. "Not now" takes the line away; pressing the microphone brings it back.
- **Right**: chat, chat history, settings. A number on the chat icon, in the other person's colour, counts their messages since the chat or its history was last open. It starts again at none after a movie or a reload.
- **Left**: the name, and Rooms (not on the end screen). Where the bar itself is under 760 px wide (a small window, or a panel open beside it) the ticket goes below the row.

### 3c. The door

Someone comes on a laptop the room does not know (`app/src/ui/screens/Door.tsx`). In the lobby, on the page with the new link and
on the end screen: a ticket over the page, with the closed door in a picture of its own, someone behind one of the windows, and
the door number. The focus goes to its title, not to a button, because it comes unasked. During a movie or a shared screen: a strip at the
top, in the black bar if there is one. The movie is not touched. Outside: the closed, lit door with the same number on it; after
a no it is dark, and one can knock again.

### 4. Watching — [watching.html](mockups/watching.html)

| State | Frame | Notes |
|---|---|---|
| Controls shown | D1 | Seek bar shows played (white) and already on this laptop (rose). Hover tooltip. |
| Controls hidden | D2 | Nothing but the movie. |
| Chat pop-ups | D3 | Bottom right, in the black bar under the picture when there is one. |
| Writing a message | D4 | Movie keeps playing. Typing indicator. |
| Who did it | D5 | "Alex paused at 1:12:03". |
| Near-simultaneous actions | D6 | "Alex paused, just after you pressed play". |
| Jump note | D7 | "Jumped back to 1:02:40 from 1:12:03". |
| Both paused, catching up | D8 | Who's waiting, progress ring, a way out after 10 s. |
| Resume countdown | D9 | "Back in 2". |
| Subtitles and their timing, shared | D10 | The one subtitles button turns the control bar into the subtitles bar: the files of this movie, with a check on the one in use, and "Add another" (for both), the switch (just for you) and the timing (for both). Subtitles inside the movie file stand in the same row. A movie with several sounds has a row for them above it: the laptop with the file chooses, the other one reads which it is. |
| Connection | - | A globe in the control bar. Hover or focus shows what is loaded ahead, the speed now and what the movie needs. A rose dot when it is too slow and little is loaded. |
| Loading a jump | - | While the movie stands still: a small card on the laptop that is loading, a line at the top on the other. |
| Exit to the lobby | - | An icon, top left, with the controls and with every card. Asks first while the movie is playing for both; at once when it can't go on. |
| Voice: speaking, muted | D11 | Ring on the talking person's chip. |
| Microphone blocked | D12 | Steps that work in full screen. |
| Reconnecting | D13 | Paused for both. |
| Other person left | D14 | Wait for Alex / Keep watching alone. |
| Host's laptop asleep (viewer's side) | D15 | |
| Host warned: battery | D16 | |
| Host warned: tab was hidden | D16b | Tab title also changes while hidden. |
| Storage full on the viewer's laptop | D17 | |
| Movie file moved or closed on the host | D18 | Choose the file again, carry on from the same second. |
| Keyboard shortcuts | D19 | |

### 4b. Sharing a screen — [sharing.html](mockups/sharing.html)

| State | Frame | Notes |
|---|---|---|
| In the lobby | J1 | Beside the movie and the folder, for both. With a movie chosen it is behind "Change". |
| Before Chrome's window | J2 | Size and frame rate, kept for next time. Where the sound switch is, and what comes out black. |
| The one sharing | J3 | A small picture of what goes out, the same two choices, "Show something else", "Stop sharing". |
| The one watching | J4 | The movie player without play, seek bar and subtitles. The globe says size, speed and how far behind. |
| The one watching, controls hidden | J5 | Only the picture. Chat as with a movie. |
| Exit | - | Asks first: it ends for both. |

### 5. Chat history — [panels.html](mockups/panels.html)

| State | Frame |
|---|---|
| With messages | E1 |
| Empty | E2 |

### 6. Settings — [panels.html](mockups/panels.html)

| Tab | Frame | Contains |
|---|---|---|
| You and sound | E3 | Name, microphone choice and level, output device, movie volume, voice volume. |
| Subtitles | E4 | Shared file, shared timing, size (just for you), dark box. |
| Storage | E5 | Space while streaming (default 1 GB), sent-ahead movies, keep after the movie, slow-connection default. |
| Room and chat | E6 | Copy invite link, show the key, delete chat history, get a new link (the old one stops working), make another room. |
| New room | E7 | Your name, theirs, a note. The rooms there are stay. |
| Your rooms | | The same list as the first screen (H1), for someone who is already in a room. From the lobby's top bar, not in the mockups: every room of this laptop with the other person's name, where the movie was stopped, Open, Copy link and Remove. |
| Confirm delete chat | E8 | |

### 7. End of movie — [end-and-errors.html](mockups/end-and-errors.html)

| State | Frame |
|---|---|
| Host | F1 |
| Viewer | F2 |

### 8. Errors and empty states

| Brief item | Frame |
|---|---|
| No internet | F3 |
| The other person is offline | F4 (and A2 on first open) |
| The room key is wrong | A3 (malformed), F5 (well formed but from an old room) |
| Storage full on the viewer's laptop | D17, and the "needs 61 GB, 40 GB free" message in flow 4 |
| Movie file moved or closed on the host | D18 |
| Browser doesn't support this video | A5 |
| No direct connection and no relay | C9 |
| Empty chat | E2 |
| No movie chosen | C1 |
| Second tab open | F6 |
| Unexpected error | F7 |

## Layout

- **Windows of every shape.** In a laptop's window (from about 1280x625 to 1920x950), on big and ultrawide screens and on a screen on its side, the first screens and the lobby need no scrolling, except a long list of rooms. Smaller windows and 200% zoom scroll downwards, never sideways. Short windows get less air and smaller titles; a movie's title gets smaller letters the longer it is, two lines at most on a laptop, and its full text as a tooltip. From 2200x1150 everything is a size up. `app/scripts/shapes-check.mjs` opens every screen at 15 shapes.
- **Picture.** The video is letterboxed to its own shape inside the window. The app knows the picture rectangle and exposes it to CSS as `--pic-top` and `--pic-h`. All overlay positions are relative to the picture, not the window, so they stay right for 2.39:1, 1.85:1 and 16:9 films. Many wide films are 16:9 files with the black bars in the video: the app looks at a small copy of a frame every few seconds, and rows that stay black from side to side do not count as picture. That takes about 4 to 20 seconds of film; if the picture ever grows into the bars, they are picture again within a few seconds.
- **Subtitle zone.** The bottom 20% of the picture. Nothing goes there except subtitles and, while it's showing, the control bar. Under a wide movie the subtitles reach into the black bar as well, and share it with the chat: up to three short lines of chat fit under them, and when it is taller they stand just above it. "Show subtitle zone" on the mockup pages draws it.
- **Notes** (who did it, warnings) sit top-centre, 92 px from the top of the window. For wide films that's in the black bar; for 16:9 it's over the top of the picture, well away from subtitles.
- **Chat** is plain lines without boxes, 40 px from the right edge: a small ticket in the person's colour, the name, the words. The picture never moves for it. A wide movie leaves a black bar under the picture, and the chat stands there, at the bottom right. The controls end before it, so it stays where it is when they come and go. In a window under 1160 px, and while the pointer is on the controls, the newest line stands in the free middle of their buttons instead. Writing a message does not bring the controls up. With no bar (a movie that fills the screen) it goes over the picture, above two lines of subtitles, with a dark edge round the letters. The box to write in closes by itself after 5 s without typing (20 s with a draft, which is kept). At most three messages, and only as many as fit; new ones push old ones up. The lobby and the end screen keep the filled tickets.
- **Emojis by name** (`mockups/chat-emoji.html`, way A). From `:so` on, up to five of them stand on one line just over the chat box, the chosen one as a white ticket with its name. In the black bar the line takes the room of one message; in a bar too thin for that it stands beside the box; without a bar it is on the picture, over the box. Arrows choose, Tab or Enter picks, Esc sends it away. The same in the lobby and the history.
- **Reading back** (`mockups/chat-scroll.html`, way B). With the chat box open, the wheel over the chat or ↑ and ↓ go through the older messages, one at a time. The chat opens to five lines, from the black bar up over a corner of the picture, on a dark ground (black, 78%), with a thin mark at the edge for how far back one is; the box stays where it is and the subtitles stand above it meanwhile. A new message moves nothing: "1 new ↓" in the box counts them. That button, sending, Esc or going down to the end lead back to the newest, and the chat has its usual size again. In a narrow window with the controls showing, the lines stand over the seek bar. Left alone, the box goes after 20 s instead of 5. With the box closed the wheel does nothing.
- **State cards** (catching up, reconnecting, errors) sit centred at 42% of the picture height.
- **Popovers** are never anchored to the control bar, because they would cover subtitles, except the globe's small card at the right end, and only while the pointer or the focus is on it. The subtitles' switch and timing become a mode of the control bar (D10). Microphone help opens under your own chip at the top (D12). The shortcut list sits in the upper part of the screen (D19).
- **Panels** (chat history, settings) push the picture left and shrink it to fit, instead of covering it (E1 to E6). Subtitles scale with the picture, so they shrink with it.
- **Subtitles** look and stand as in VLC: Arial, white, a black edge 4% of the letter size with round corners, a half dark shadow down to the right. All of it is measured from the height a 16:9 picture as wide as the movie's would have (H): the letters are 6.25% of H at 100%, 51 px in a window 1440 px wide, and go from 50% to 200% of that in eleven steps, with − and + in the subtitles bar and in the settings; and the last line ends 10% of H above the bottom of the window. In a very tall window they stay near the picture: at most 8.5% of H under it. The dark box takes the place of edge and shadow.

## Keyboard

Everything works with the keyboard. Focus is always visible: a 3 px white ring on black, a burgundy ring on white tickets and dialogs.

### Shortcuts while watching

| Keys | Action | Shared with Alex? |
|---|---|---|
| Space, K | Play or pause | Yes |
| ← / → | Back or ahead 10 s | Yes |
| ↑ / ↓ | Movie volume ±10% | No |
| M | Mute or unmute your voice | No (Alex sees your chip change) |
| D | Deafen or undeafen: your microphone and Alex's voice off on your side, the movie's sound as it was. M ends it too. Afterwards you are muted only if you were before. | No (Alex sees your chip change) |
| C | Subtitles on or off | No |
| [ / ] | Subtitles 0.1 s earlier or later | Yes |
| T, Enter | Open the chat box | No |
| Backspace in the empty chat box | Close it. Held down since the last letter, it does not | No |
| ↑ / ↓ in the chat box, the wheel over the chat | Older and newer messages, one at a time | No |
| 1 – 6 | React: 😂 😮 😱 😭 ❤️ 👏. They pop up like popcorn on both laptops and fall back in: your own out of the bottom left corner, the other person's out of the bottom right one, or from just beside the chat while it stands there. The smiley in the controls has the same six. Holding a key gives more. Reduced motion: it just shows for 1.6 s. | Yes |
| H | Chat history | No |
| S | Settings | No |
| F | Full screen on or off | No |
| ? | Keyboard shortcuts | No |
| Esc | Close whatever is open: the emojis, the older messages (back to the newest), chat box, popover, panel, shortcut list, in that order. Full screen stays; with nothing open, Esc leaves it. | No |

### Shortcuts in the lobby

| Keys | Action |
|---|---|
| Enter | The focused button, which is Start when both are ready |
| R | I'm ready / Not ready (viewer) |
| M | Mute or unmute your voice (also a button in the top bar, here and on the end screen) |
| D | Deafen or undeafen (the button beside it) |
| T, Enter | Chat box |
| S, H, ? | Settings, chat history, shortcuts |

### Rules

- Shortcuts are single keys with no modifiers, so they never clash with Chrome's own.
- While the chat box or any text field has focus, shortcuts are off and keys type. Esc leaves the field.
- Holding ← or →, or [ or ], repeats every 250 ms after a 500 ms delay. Repeated presses send one shared action when you stop (after 400 ms), not one for each step.
- Opening a panel moves focus to its first control. Closing it returns focus to whatever opened it.
- Dialogs trap focus and start on the safe choice (E7, E8). Esc is the same as the safe choice.
- The seek bar is a slider: ←/→ move 10 s, Page Up/Down 60 s, Home/End jump to the start or end. Its value is spoken as "1:12:03 of 1:58:42".

### Full screen

- Start and "I'm ready" both go full screen, in the lobby: Chrome allows it only on a press, and this is the last one it is sure to get on the laptop that does not press Start. "Not ready after all" leaves it.
- Leaving the movie leaves full screen.

## Whose site it is

"© 2026 Shreyansh Jain" stands small at the bottom of every screen and of Settings (Room and chat), never over a movie or a shared screen.

## Timings

All in tokens.css as `--t-*` and `--dur-*`.

| What | Timing |
|---|---|
| Controls hide while playing | 3 s after the last mouse move or key press. They stay while paused (not while a message is being written), while the pointer is over them, while a field other than the chat box has focus, and while the timing bar is open. |
| Controls show and hide | 240 ms fade |
| Pointer hides | Together with the controls |
| Who-did-it note | 2.5 s, then a 400 ms fade |
| Merging notes | Same person, same kind of action within 1.5 s: one note, updated ("jumped back 30 s") |
| Near-simultaneous | Two actions from different people within 1 s: "just after you" |
| Chat pop-up | 5 s + 60 ms per character, up to 12 s, then a 600 ms fade. Hovering the lane holds every message in it. |
| Typing indicator | Shows after 1 s of typing, goes 3 s after the last key |
| Catching up | Nothing for the first 0.8 s. Then the card. After 10 s it adds the reason and choices. |
| Resume countdown | 2 s ("Back in 2"), after any pause neither person chose |
| Reconnecting | Retries for 60 s, then "Alex dropped out" |
| Couldn't connect | Retries every 30 s |
| Tooltips | After 500 ms hovering, or at once on keyboard focus |
| "Copied" on copy buttons | 2 s |
| Old-link hint (F5) | After 10 minutes waiting |
| Host "welcome back" note | After the tab was hidden for more than 60 s |
| Battery warning | At 15% while not plugged in, once, and again at 5% |

## When both people act at once

The last action wins, on both laptops. Each action carries the time it was pressed (by a shared clock the two laptops agree on when they connect), so both laptops pick the same winner even when messages cross.

What you see:

- The movie does what the later action said, on both laptops.
- One note, from the later person, with "just after you" when the earlier action was yours and less than 1 s before (D6). Examples: "Alex paused, just after you pressed play" and "Alex jumped to 0:48:10, just after you jumped to 1:02:00".
- If you were the later one, your laptop shows "You paused, just after Alex pressed play". Nobody is left wondering whether their button worked.
- Holding ← or → counts as one action that ends when you let go.

## Motion

- Motion is small and answers what someone did. Controls fade in and out (240 ms), notes and chat slide 24 px in from where they sit (400 ms), panels slide in from the right (400 ms).
- The one signature moment: the READY stamp lands on a ticket (320 ms, slight rotation and scale).
- The marquee's bulbs don't chase or blink.
- With `prefers-reduced-motion: reduce` every duration is 0: things appear and disappear without sliding, fading or stamping. The spinner turns into a still dotted ring.

## Accessibility notes

- Contrast: every text pairing is listed and measured on [components.html](components.html#colour). All pass AA; the lowest is subtle text in panels at 6.7:1. Control borders are 4.6:1 against black.
- Status never relies on colour alone. Every state has words, and icons repeat them. Rose and burgundy mark trouble, together with an icon and words.
- The two people are told apart by name first, and by ticket colour second. Person A (who made the room) is white and person B is rose on both laptops.
- Notes and chat pop-ups are announced politely (`aria-live="polite"`). Blocking states (lost Alex, file can't be read, storage full) use `role="alertdialog"` and take focus.
- Every icon button has a label that includes its shortcut, for example "Chat history (H)".
- Text can be zoomed to 200% in the lobby and on tickets without anything being cut off. The player's chrome scales with the window.
