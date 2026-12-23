# Design rationale and open questions

## The direction: Marquee ticket

Three directions were mocked up first (Velvet curtain, Marquee ticket, Two windows); Marquee ticket was chosen. The idea is a night at a small cinema for two people in two homes.

- **A lit marquee says what's on.** The lobby's main object is a burgundy board ringed with bulbs, showing tonight's movie in big condensed capitals. When nothing is chosen, or something is wrong, the board dims. It answers the first question anyone has on arrival, "what are we watching?", before any controls.
- **Each person holds a ticket.** "Admit one" tickets carry a name and a READY stamp. Two tickets side by side say "two people, both here, both ready" with no status words needed. The invite is a ticket too ("Alex saved you a seat"), so the first thing a new viewer sees is something being handed to them, not a sign-up form. That's the warm, personal first-run moment the brief asks for.
- **Then it gets out of the way.** Once the movie starts there is no theme at all: black bars, white controls, notes that leave after 2.5 s. The style lives in the lobby and on the tickets, where people are deciding things, not over the film.
- **One signature motion.** The READY stamp landing (320 ms) is the only flourish. The bulbs don't chase and nothing pulses.

## Colour

- **Burgundy, black and white, as asked.** Burgundy #550000 is the marquee and the ink on white tickets. White is the ticket stock and the primary button. Black is the room and the letterbox.
- **Rose (#E8A0A6) is the second person.** The two people need two colours that are told apart instantly, in chat bubbles and notes. White and rose do that on black, and both carry burgundy ink at more than 8:1.
- **Colours belong to people, not to "me".** The person who made the room is always white and the other is always rose, on both laptops. If each laptop coloured "me" white, Alex's chat bubble would be rose on one laptop and white on the other, and any time the two of you compare screens ("did you see my message?") the colours would disagree.
- **Red can't mean "error" in a red theme.** So status is monochrome and spelled out: an icon plus words. Trouble uses rose on black and burgundy on white, always next to an icon and a sentence. Nothing depends on noticing a colour.
- **Contrast is measured, not guessed.** Every text pairing in use is listed and computed on [components.html](components.html#colour). All pass WCAG AA for text; most are above 7:1.

## Type

- **Condensed capitals for the marquee voice.** Bahnschrift Condensed (Windows), Avenir Next Condensed (macOS) and Arial Narrow as a fallback, all already on the laptops. No webfont to bundle, which keeps the GitHub Pages site small and avoids a flash of unstyled text. The condensed capitals carry the cinema feel almost by themselves.
- **The system sans for everything you read.** Segoe UI and San Francisco are tuned for their screens and are the most readable choice at 13 to 16 px.
- **Monospace for the room key,** in groups of four, so it can be read aloud or compared character by character.
- **Marquee headings are typed in sentence case and capitalised by CSS,** so screen readers read words, not letters.

## Layout and the subtitle rule

- **Positions are measured from the picture, not the window.** The app knows where the picture sits and passes `--pic-top` and `--pic-h` to CSS. Everything else follows: notes top-centre, chat on the right above the subtitle zone, state cards at 42% of the picture height. That keeps the layout right for 2.39:1, 1.85:1 and 16:9 films on any laptop.
- **Nothing anchors to the control bar except the bar itself.** A popover above the control bar would land in the subtitle zone, which is exactly where you're looking when you adjust subtitle timing. So subtitle timing turns the control bar into a timing bar, microphone help opens at the top under your own chip, and the shortcut list sits high on the screen.
- **Panels push, they don't cover.** Chat history and settings open on the right and the picture shrinks into the remaining space. The movie keeps playing and nothing covers it, which is what the brief means by "without disrupting it". It also means subtitle size changes show live next to the setting.
- **Chat in a lane, not a feed.** At most three messages, right-aligned, above the subtitle zone. They time out by length (5 s plus 60 ms a character, up to 12 s), so a long message isn't gone before you've read it.

## Sync behaviour

- **Both pause together.** When either laptop runs short of movie, both pause. Watching a few seconds apart breaks the reason for the product, so a short shared pause is better.
- **Nothing shows for the first 0.8 s.** Most hiccups are shorter than that, and a card that flashes up and away is more distracting than a tiny pause.
- **"Back in 2" before resuming** after any pause neither person chose, so nobody is caught mid-sentence or mid-sip. Space skips it.
- **Last action wins, and the note says so.** "Alex paused, just after you pressed play" tells you your button worked and why the movie did the other thing. Without it, a near-simultaneous press looks like a bug.
- **Jumps say where from** ("from 1:12:03"), so the other person can find their place and ask to go back.

## Plain words

- The interface never says peer, WebRTC, relay server, buffer, codec or bitrate. A relay connection is "the long way round", buffering is "catching up", and the rolling disk cache is "space for the movie while streaming".
- Numbers are concrete: "61 GB", "about 1 h 20 min", "140 MB free".
- Disabled buttons always have the reason written under them ("Waiting for Alex to say they're ready").

## Accessibility

- Keyboard first: single-key shortcuts that don't clash with Chrome, visible focus everywhere (white ring on black, burgundy on white), focus moves into panels and dialogs and back out.
- Live regions for notes and chat. Blocking problems take focus as alert dialogs.
- `prefers-reduced-motion` sets every duration to zero; the spinner becomes a still dotted ring.

## What the brief left out, on purpose

- **No lowering the movie while someone talks.** The brief lists it as not planned. Movie volume and voice volume are separate sliders instead.
- **No emoji reactions, screen sharing or resume-where-you-left-off.** Room is left for them. Reactions would use the notes spot (top-centre). Resume would be a line on the lobby's marquee ("You stopped at 1:12:03 last time").

## Decided

- **The inviter's name travels in the link.** The invite (A1) says "Alex saved you a seat" and can show a note before any connection exists, so the name and note go in the link after the `#`. That part of a link is never sent to GitHub's servers. The link is a little longer, and anyone who sees it sees the name, but anyone who has the link already has the key, which matters far more. With no name in the link, A1 says "Someone saved you a seat".
- **Old links get a hint, not a "this room moved" message.** A cut-off or mistyped key is caught at once by its checksum (A3). A well-formed key from an old room (after "Get a new link") looks exactly like "Alex is offline", so after 10 minutes of waiting the lobby suggests asking for a new link (F5). The host's laptop doesn't keep watching old rooms; a new link should be rare.
- **The rooms are doors.** Going back to someone is going into their screening room, so the first screen is a corridor: every door is shut, the one you point at gets its light, and a click swings it open. Tickets and a letterboard were drawn too; the user chose the doors.
- **Chrome only.** The screens name only Chrome. Edge uses the same engine and would probably work, and it isn't blocked, but version 1 is tested in Chrome only, so that's all the copy promises.

## Open questions

1. **Sleep and battery detection.** Chrome's Battery Status API works on Windows and macOS today but is not on every browser's roadmap. Screen Wake Lock keeps the screen on while playing, but it can't stop a lid from closing. Can the app reliably detect "the host's laptop slept" on the viewer's side, or only "the host stopped answering"? D15 assumes it can tell the difference from the way the connection drops; if it can't, D15 falls back to D14's wording.
2. **Download first needs far more than 1 GB.** Sending a 4K movie ahead means storing the whole file, often 40 to 80 GB, in the browser's private storage. The brief's 1 GB default is for streaming. C8 asks the viewer first, with real numbers, but Chrome may also show its own prompt or refuse quietly when the disk is near full. This needs testing on both operating systems before the copy is final.
3. **The tab icon has no sync badge.** At 16 px the badge turned to mush, so the favicon shows just the two kernels on a black tile. The full logo keeps the badge. Is that split acceptable?
4. **"Start early" margin.** The marker assumes the measured speed holds for the rest of the movie, plus 10 minutes. Real connections dip in the evening. Should the margin be larger, or adapt as sending goes on?
5. **Who can start.** Either person can press Start once both are ready (as the brief says). If both press it within a second, the movie still starts once. Should the host be able to start alone when the viewer is "here but not ready" for a long time? The design says no.
6. **Shortcut letters.** K for play and pause, and S for settings, are additions to the brief's examples. Are there any letters you already rely on in Chrome extensions or habits?
