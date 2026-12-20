# PopcornSync: UI/UX design brief

You are designing the user interface for PopcornSync, a small private website where two people watch a movie together from different homes. Produce a complete, implementable UI design for version 1. Read this whole brief before starting, and ask about anything that is genuinely ambiguous instead of guessing.

## 1. The product in one paragraph

One person (the host) picks a movie file on their laptop. The other person (the viewer) opens the website on their laptop and joins. The movie streams directly from the host's browser to the viewer's browser in original quality, and both see it in sync. Either person can play, pause and seek, and the other sees a note saying who did it. They can talk by voice and send short text messages that pop up over the movie and fade. Subtitles (`.srt` files) are shared. Nothing is uploaded to a server, and the parts of the movie the viewer has watched are deleted as it plays.

## 2. Who uses it, and the moment that matters most

- Exactly two people, always the same two, in one permanent private room. Either can be the host on a given night.
- The first time the second person ever opens it is a surprise: they get a link and should go from "what is this?" to watching together within a minute, with no account, no install, no settings. Design that first-run moment with special care. It should feel warm and personal, not like a tool.
- Both are comfortable with computers but are here to relax. The UI should get out of the way once the movie starts.

## 3. Platform and technical constraints

- Desktop website, used on laptops (13 to 16 inch screens, 1280x800 up to 2560x1600), mostly in fullscreen while watching. Windows and macOS, in Chrome. No mobile or tablet layouts are needed for version 1.
- If the page is opened in Safari, show a friendly note asking to open the same link in Chrome, with a copy-link button. Design this note.
- Built with React and plain CSS (no UI component library). Deliver design tokens as CSS custom properties. Use system fonts or fonts that can be bundled with the site (no font CDNs).
- Dark theme first: it is watched in a dark room on a movie. A light theme is not needed.
- Static site on GitHub Pages: no server-side anything, no accounts, no email.
- Everything must work with keyboard only, and meet WCAG 2.2 AA contrast for text and controls. Respect `prefers-reduced-motion`.
- The video is 4K HDR, shown letterboxed in a black area. Overlays must never cover the subtitle area (bottom ~20% of the picture) except the control bar while it is showing.
- Use neutral placeholder names ("You" and "Alex") in mockups. Do not imitate any real streaming service's branding or layout closely; it should feel like its own thing. The name is PopcornSync; you may propose a simple wordmark and icon.

## 4. Screens and flows to design

For each, design the default state plus the states listed.

1. **Invite and first open (viewer, first time).** The viewer arrives from a link that already contains the room key, so normally there is nothing to type. Show who invited them and what is about to happen. Ask for a display name (optional, prefilled). States: link valid; key missing or wrong (paste the key or ask for a new link); opened in Safari; browser cannot play this kind of video (explain kindly).
2. **Room setup (host, first time).** Create the permanent room: generate the long random key, show the invite link with a copy button, set a display name. Make it clear the key is the only thing protecting the room.
3. **Lobby.** Shown when one or both are present and no movie is playing.
   - Who is here: two slots (you, the other person), with presence and connection status.
   - Connection status in plain words: connecting, connected directly, connected through a relay, reconnecting, offline. A small quality indicator.
   - Host: pick a movie (file or folder picker). Show what was found: title from the file name, length, resolution/HDR, audio, and whether a matching subtitle file was found. A check that the other person's browser can play it.
   - Option for slow connections: "download first" (sends the movie ahead of time, then deletes it afterwards), with an estimate of how long it would take.
   - Start button (either person can start once both are ready).
   - States: waiting for the other person; the other person is here but not ready; movie checks failed (wrong format, Dolby Vision only, unreadable file); download-first in progress (progress, time left, start early when enough is ready).
4. **Watching (the main screen).** Full-bleed video. Controls appear on mouse move or key press and hide after ~3 s of inactivity.
   - Control bar: play/pause, seek bar with buffered-ahead indication, current time / length, movie volume, voice mute/unmute, subtitle on/off, subtitle timing adjustment (applies to both people; show it is shared), fullscreen, chat, settings.
   - "Who did it" notes: "Alex paused", "You jumped to 1:12:03". Brief, non-blocking.
   - Both-paused buffering state: when either side is waiting for data, both pause together. Show who is waiting and a short countdown or progress, then resume together.
   - Voice: who is speaking (subtle indicator), muted state, microphone permission denied.
   - Text chat: incoming messages pop over the movie (not over subtitles), stay a few seconds, then fade. Opening the chat input (keyboard shortcut) must not pause the movie. Typing indicator optional.
   - Connection trouble: reconnecting (movie paused for both), the other person left, the host's tab was hidden or the host's laptop is going to sleep (warn the host: the host must keep the tab open and the laptop awake).
5. **Chat history panel.** Earlier messages, saved only on the two laptops. Can be opened over the paused or playing movie without disrupting it.
6. **Settings.** Display name; microphone choice and test; movie volume and voice volume (independent); subtitle size and style; how much disk the viewer may use for the movie (default about 1 GB); download-first default; room key (show/copy, create a new room, with a clear warning); delete saved chat history.
7. **End of movie.** A calm end state after the credits: watch again, pick another movie, and a reassurance line that the downloaded parts were deleted from the viewer's laptop.
8. **Errors and empty states.** At minimum: no internet; the other person is offline; the room key is wrong; storage is full on the viewer's laptop; the movie file was moved or closed on the host; the browser does not support this video; the connection could not be made directly and no relay is available.

## 5. Interaction details to specify

- Keyboard shortcuts (for example: space play/pause, arrows seek ±10 s, M mute voice, C subtitles, Enter or T chat, F fullscreen, Esc close panels). Show them in a help overlay (?).
- Timings: control auto-hide, note duration, chat message duration and fade, buffering-pause messaging after how long.
- What happens when both people press play/pause or seek at nearly the same moment (the last action wins; how is that shown?).
- Motion: subtle fades and slides only; no motion with `prefers-reduced-motion`.
- Microcopy: warm, short, plain words. No jargon (no "WebRTC", "ICE", "peer"). Write every string in the screens above.

## 6. Out of scope for version 1 (do not design, but leave room for)

Screen sharing, emoji reactions and resume-where-you-left-off come in version 2. Not planned at all: accounts, mobile apps, more than two people, lowering the movie volume when someone talks, protected streaming services.

## 7. What to deliver

1. User flows for: first-time viewer via invite link; host starting a movie night; reconnecting mid-movie; download-first night.
2. A screen inventory with every state listed above.
3. Mockups for every screen and key state, at 1440x900, as HTML/CSS (preferred, so they can be reused) or images. Include the watching screen with controls shown, hidden, with a chat pop-up, with a "who did it" note, and in the buffering-pause state.
4. A component inventory (buttons, inputs, status pills, toasts/notes, chat bubble, seek bar, panels, dialogs) with states (default, hover, focus, active, disabled, error).
5. Design tokens as CSS custom properties: colours, type scale, spacing, radii, shadows, z-index layers, motion durations and easings.
6. All microcopy in one place.
7. A short rationale for the main choices, and a list of open questions.
