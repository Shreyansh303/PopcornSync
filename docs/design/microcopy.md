# PopcornSync microcopy

Every string in version 1, grouped by screen. Keys are suggestions for the React app's string table. `{name}` is the other person's display name, `{you}` is yours, and `{time}` is a movie time like 1:12:03.

## Voice

- Short, warm and plain: the way you'd text a friend who's coming over.
- Say what happened and what to do next. Don't apologise, don't blame, and never leave someone with nothing to try.
- No technical words. Not "peer", "WebRTC", "ICE", "TURN", "codec", "buffer", "OPFS", "bitrate" or "sync error". The movie is "the movie", the connection is "the connection between your laptops", and a relay is "the long way round".
- Names over pronouns: "Alex paused", not "Your partner paused".
- Sentence case everywhere. Marquee headings are typed in sentence case and shown in capitals by CSS, so screen readers don't spell them out.
- Numbers people can act on: "61 GB", "about 1 h 20 min", not "large" or "a while".

## Brand

| Key | String |
|---|---|
| brand.name | PopcornSync |
| brand.owner | © 2026 Shreyansh Jain |
| brand.tagline | Watch movies together from your two homes. |
| tab.default | PopcornSync |
| tab.watching | {movie} with {name} |
| tab.hostHidden | {name} is watching. Keep this tab open |
| tab.chatUnread | ({count}) {movie} with {name} |

## The front page

For someone with no room and no invite. Phones, tablets and narrow windows get front.sayPhone in place of front.say, the …Phone lines of the steps, and the tap words in place of the buttons' own. A phone also gets front.send and front.freePhone in place of front.make and front.free.

| Where | Text |
|---|---|
| front.title | Movie night from two homes |
| front.say | Pick a movie file. It plays on both laptops at the same moment, while you talk. |
| front.sayPhone | Watch a movie together in sync, / and talk while it plays. |
| front.make | Make a room |
| front.free | Free, with no account and nothing to install |
| front.freePhone | It runs in Chrome on a laptop. / Send yourself the link and open it there. |
| front.send | Share the link |
| front.sendCopied | Link copied. Send it to yourself, then open it on your laptop. |
| front.sendFailed | Open this address on your laptop: |
| front.tapPause | Tap to pause |
| front.tapPlay | Tap to play |
| front.you | You |
| front.right | Alex |
| front.yourLaptop | Your laptop, a try-out |
| front.theirLaptop | Alex’s laptop, a try-out |
| front.play | Play on both |
| front.pause | Pause on both |
| front.pop | Throw popcorn |
| front.paused | {name} paused |
| front.played | {name} pressed play |
| front.bothPaused | Paused on both laptops |
| front.bothPlay | Playing on both laptops |
| front.how | How the evening goes |
| front.step1 | Send the link |
| front.step1Body | Make a room and send your friend the link. It’s the same room every time. |
| front.step2 | Choose a movie |
| front.step2Body | Most movie files work, with their subtitles. 4K HDR stays 4K HDR. |
| front.step3 | Press start |
| front.step3Body | It starts on both laptops at once. When one of you pauses, it pauses for both. |
| front.step1Phone | Make a room on your laptop. The link opens the same room every time. |
| front.step3Phone | It starts on both at once. Pause, and it pauses for both. |
| front.notice | Before you come in |
| front.laptops | Bring two laptops |
| front.laptopsBody | One each, Windows or Mac, with Chrome. It’s free, with no account. |
| front.file | Bring the movie |
| front.fileBody | As a file, like MKV, MP4 or AVI. Netflix and other streaming services block sharing. |
| front.upload | Check your internet |
| front.uploadBody | Whoever has the movie needs an upload of about 10 Mbps for 1080p, and 25 for 4K. Some office and school networks block the direct link. |
| front.private | Just the two of you |
| front.privateBody | Movie, voice and chat go straight from one laptop to the other. Nobody comes in unless you let them. |
| site.source | Source on GitHub |
| site.privacy | Privacy |
| site.credits | Credits |
| site.report | Report a problem |

## Invite and first open

| Key | String |
|---|---|
| invite.title | {name} saved you a seat |
| invite.body | Watch movies together, in sync, and talk while you do. Nothing to install. |
| invite.nameLabel | Your name |
| invite.nameEmpty | Type a name for {name} to see. |
| invite.join | Join {name} |
| invite.note | “{note}” (over Join, when there is one) |
| name.unknown | Your friend (as a name, while theirs is not known) |
| invite.joinWait | Join and wait |
| invite.present | {name} is here now |
| invite.absent | {name} isn’t here right now |
| invite.absentBody | Come in anyway. This tab connects as soon as {name} opens PopcornSync. |
| invite.privacy | Movies come straight from {name}’s laptop to yours. Nothing is uploaded. |
| invite.noName | Someone saved you a seat (when the link has no inviter name) |

### Key missing or wrong

| Key | String |
|---|---|
| key.title | This link needs its key |
| key.body | Invite links end with a long room key. This one arrived without it, or part of it got cut off. Paste the key here, or ask {name} to send the link again. |
| key.label | Room key |
| key.placeholder | H7QM-2XPA-… |
| key.submit | Open the room |
| key.errShort | That key is one character short. It should be 7 groups of 4. |
| key.errShortMany | That key is {n} characters short. It should be 7 groups of 4. |
| key.errLong | That key has {n} characters too many. It should be 7 groups of 4. |
| key.errTypo | One of these characters is wrong. Check it against the link, or ask {name} to send it again. |
| key.errEmpty | Paste the room key here. |

### Safari and Firefox

| Key | String |
|---|---|
| browser.title | Open this in Chrome |
| browser.body | PopcornSync needs Chrome to play movies in full quality and keep the two of you in sync. Your invite is part of the link, so nothing gets lost. |
| browser.bodyPlain | PopcornSync needs Chrome to play movies in full quality and keep the two of you in sync. Open this address there and make your room. ("Make a room" pressed on the front page) |
| browser.linkLabel | Your invite link |
| browser.linkPlain | The address (opened without an invite) |
| browser.copy | Copy link |
| browser.copied | Copied |
| browser.hint | Then open Chrome on this laptop and paste it into the address bar. |
| browser.stubTitle | No Chrome? |
| browser.stubBody | It’s free from google.com/chrome and takes a couple of minutes. |
| phone.title | Open this on your laptop |
| phone.body | Movie night needs Chrome on a Windows or Mac laptop. Your invite is part of the link, so nothing gets lost. |
| phone.hint | Send the link to yourself, then open it in Chrome on your laptop. |

### Can't play this kind of video

| Key | String |
|---|---|
| codec.title | This laptop can’t play the movies yet |
| codec.body | The browser on this laptop can’t play ordinary movie files, so nothing {name} picks would show here. The newest Chrome from google.com/chrome can. |
| codec.retry | Check again |
| codec.continue | Join anyway |
| codec.continueHint | If you join anyway, you can still talk and chat with {name}. The movie won’t play here. |
| codec.stubTitle | Checked |
| codec.checkChrome | Chrome {version} |
| codec.checkSound | Sound and microphone |
| codec.checkVideo | Movie files |
| codec.howToUpdate | To update: Chrome menu, then Help, then About Google Chrome. |
| codec.stillNo | Still can’t play it. Try another laptop, or join anyway for voice and chat. |

## Room setup (host)

| Key | String |
|---|---|
| setup.title | A room for two |
| setup.youLabel | Your name |
| setup.themLabel | Who’s it for? (optional) |
| setup.noteLabel | A note on the invite (optional) |
| setup.notePlaceholder | Popcorn’s on me. Friday at 8? |
| setup.submit | Make the room |
| created.title | Send {name} the link (or "Send the link" with no name) |
| created.linkLabel | Invite link |
| created.copy | Copy link |
| created.copied | Copied |
| created.linkHint | Anyone with this link can knock, so send it only to {name}. You decide who comes in. |
| created.next | To the lobby |

## Lobby

| Key | String |
|---|---|
| lobby.tonight | Tonight’s movie |
| lobby.linking | {name} is online. Your laptops are finding a way to each other, which can take half a minute. |
| lobby.notChosen | Not chosen yet (only for a screen reader) |
| lobby.choose | Choose a movie (its accessible name) |
| lobby.chooseTip | Or drop it anywhere on this page |
| lobby.aMovie | A movie |
| lobby.aFolder | A folder |
| lobby.folderHint | Finds the subtitles for you |
| lobby.chooseFolder | Choose a folder: finds the subtitles next to the movie too (its accessible name) |
| lobby.keep | Keep {title} |
| lobby.back | Back (there is no movie to keep) |
| lobby.chooseOther | Choose something else |
| lobby.change | Change |
| lobby.dropHere | Drop the movie to choose it (shown while dragging) |
| lobby.checking | Checking the movie… |
| lobby.choosing | {name} is choosing |
| lobby.chooseYourself | Choose something yourself |
| lobby.copyInvite | Copy invite link |
| lobby.headphonesTip | Best with headphones on, both of you. (until the first movie) |
| stamp.ready | Ready |
| stamp.notReady | Not ready (this and the next three: only for a screen reader) |
| stamp.gettingReady | Getting ready |
| stamp.pickMovie | Pick a movie |
| stamp.picking | Picking a movie |
| stamp.seen | Seen |
| lobby.start | Start the movie |
| lobby.startEarly | Start early |
| lobby.ready | I’m ready |
| lobby.notReadyBtn | Not ready after all |
| lobby.startHint | Starts from the beginning. It goes full screen on both laptops. |
| lobby.startKey | Press Enter to start. |
| lobby.carryOn | Carry on from {time} (instead of lobby.start, for a movie they left unfinished) |
| lobby.fromStart | From the beginning (the second button then) |
| lobby.carryHint | It goes full screen here, and on {name}’s laptop after their next key or click. |
| lobby.carryKey | Press Enter to carry on. |
| lobby.left | You stopped at {time} (the viewer, before they are ready) |
| lobby.last | Last time: {title}, up to {time} (before a movie is chosen) |
| lobby.readyKey | Shortcut: R. It goes full screen, ready for the movie. |
| lobby.waitFor.movieAndThem | Waiting for: a movie, and {name}. |
| lobby.waitFor.movie | Waiting for a movie. |
| lobby.waitFor.them | Waiting for {name} to arrive. |
| lobby.waitFor.ready | Waiting for {name} to say they’re ready. |
| lobby.waitFor.download | Not enough has arrived yet to play without stopping. |
| bar.ticket | You and {name} |
| bar.mute | Mute (M) |
| bar.muted | Muted. Unmute (M) |
| bar.micAsk | Turn on the microphone (M) |
| bar.micBlocked | Blocked. Try the microphone again (M) |
| bar.micFailed | No microphone. Try again (M) |
| bar.deafened | Deafened. Undeafen: voices back on (D) |
| lobby.theirDeaf | {name} is deafened and can’t hear you right now. |
| lobby.countdown | Starting in {n} |
| lobby.startedBy | {name} started the movie (note, on the other laptop) |

### What the checks found (one line; what goes well is not said)

| Key | String |
|---|---|
| movie.length | {h} h {m} min |
| movie.picture.4khdr | 4K HDR |
| movie.picture.4k | 4K |
| movie.picture.1080 | 1080p |
| movie.subs.none | No subtitles |
| movie.subs.unknown | Subtitles |
| movie.subs.add | Add subtitles (.srt), for both of you |
| movie.subs.change | Change the subtitles |
| movie.notThere | Won’t play on {name}’s laptop |

### Movie checks failed

| Key | String |
|---|---|
| fail.eyebrow | This file won’t play |
| fail.why | Why it won’t play |
| fail.checked | Checked |
| fail.chooseAnother | Choose another file |
| fail.dv.body | This copy is in Dolby Vision only, a kind of HDR that Chrome can’t show. Colours would come out green and purple. |
| fail.dv.fix | Look for a version of the movie labelled HDR10 or HDR. Files labelled “DV HDR10” work too. |
| fail.format.body | This isn’t a kind of video PopcornSync can play. |
| fail.format.fix | MKV, MP4, MOV, WebM, AVI, WMV, MPG and TS files work. |
| fail.unreadable.body | This file can’t be read. It may be damaged, or still downloading. |
| fail.unreadable.fix | If it’s still downloading, wait for it to finish and choose it again. Otherwise try another copy. |
| fail.audio.body | The movie plays, but its sound is in a format Chrome can’t play (DTS or TrueHD only). |
| fail.audio.fix | Look for another copy of the movie. |
| fail.heavy.body | Chrome can’t play this kind of video directly, and converting it while you watch is too much for this laptop. |
| fail.heavy.fix | Look for an MKV or MP4 copy of the movie, or one in 720p. |
| fail.protected.body | This file is copy protected. Only the shop’s own app can play it. |
| fail.protected.fix | Choose a file without copy protection. |
| fail.them.body | It plays here, but {name}’s laptop can’t play this kind of video. |
| fail.them.fix | {name} can update Chrome, or you can choose a copy labelled H.264 or x264. Those play almost everywhere. |
| check.file | The file is readable |
| check.picture | 4K picture, {length} |
| check.sound | Sound: 5.1, plays as stereo |
| check.hdr | HDR type: {type} |

### Connection status

| Key | String |
|---|---|
| status.away | {name} isn’t here yet |
| status.offlineThem | {name} isn’t online |
| status.connecting | Connecting to {name} |
| status.testing | Testing your connection |
| status.connected | Connected to {name} |
| status.relay | Connected the long way round |
| status.relayTip | Your laptops couldn’t link directly, so the connection goes through a relay. Usually fine; the bars say whether it’s fast enough. |
| status.reconnecting | Reconnecting to {name} |
| status.noRoute | Can’t reach {name} |
| status.offline | You’re offline |
| status.barsTip | Connection speed: {speed} Mbps. This movie needs about {need}. |

### Slow connection and download first

| Key | String |
|---|---|
| slow.speed | Your link to {name}: about {speed} Mbps |
| slow.need | This movie needs about {need} Mbps |
| slow.title | Send it to {name} first? |
| slow.body | The connection between your laptops is slower than this movie needs, so it would keep pausing. Sending it ahead takes about {duration}, and you can start before it’s finished, once enough has arrived to play through. |
| slow.space | It needs {size} of space on {name}’s laptop. {name} is asked first. |
| slow.sendAhead | Send it ahead |
| slow.streamAnyway | Stream anyway |
| slow.smaller | Or pick a smaller copy of the movie, such as 1080p. |
| send.eyebrow | Sending to {name} |
| send.amount | {sent} of {total} GB |
| send.progress | {percent}% sent, about {duration} left |
| send.startAt | You can start at the marker, in about {duration} |
| send.canStart | Enough has arrived. You can start now. |
| send.hostSub | Sending. Keep this tab open and the laptop plugged in. |
| send.viewerSub | Saving it on their laptop. {size} of {free} free. |
| send.wait | Talk or chat while you wait. Closing this tab pauses sending; it carries on where it left off. |
| send.paused | Sending paused. It carries on when you’re both back. |
| send.done | All sent. Start whenever you’re ready. |
| save.title | Save the movie here first? |
| save.body | Your connection to {name} is too slow to stream this one. {name} wants to send it ahead so it plays smoothly. It’s saved privately in Chrome and deleted when the movie ends. |
| save.needed | Space needed |
| save.free | Free on this laptop |
| save.time | Time to send |
| save.timeValue | About {duration}, you can start sooner |
| save.decline | Not tonight |
| save.accept | Save {size} |
| save.declined | {name} chose not to save it. Stream anyway, or choose a smaller file. (host) |
| save.noSpace | Not enough space: it needs {size} and this laptop has {free} free. Free up some space, or ask {name} to choose a smaller file. |
| save.noSpaceHost | {name}’s laptop doesn’t have room for it: needs {size}, {free} free. |

### Couldn't connect

| Key | String |
|---|---|
| noroute.eyebrow | {name} is online, but |
| noroute.title | Your laptops can’t reach each other |
| noroute.body | Some home and office networks block direct links between computers. Usually one of these fixes it: |
| noroute.tips | 1. Turn off any VPN, on either laptop. 2. Try a different Wi-Fi, or a phone hotspot, on one side. 3. If one of you is at work or school, try from home. |
| noroute.retry | Try again |
| noroute.stubTitle | Status |
| noroute.you | You’re online |
| noroute.them | {name} is online |
| noroute.direct | Direct link |
| noroute.auto | Trying again by itself. |

## Watching

### Controls (visible labels and screen-reader labels)

| Key | String |
|---|---|
| ctl.play | Play (Space) |
| ctl.pause | Pause (Space) |
| ctl.seek | Seek |
| ctl.seekValue | {time} of {length} |
| ctl.volume | Movie volume |
| jump.title | Loading |
| jump.you | Getting the movie at {time}. |
| jump.them | {name}’s laptop is loading {time} |
| exit.button | Exit to the lobby (the label of an icon button) |
| exit.title | Exit the movie? |
| exit.body | It stops for {name} too, and you both go back to the lobby. You can carry on from {time} whenever you like. |
| exit.bodyPlain | It stops for {name} too, and you both go back to the lobby. (in the first minute, and in the credits) |
| exit.keep | Keep watching |
| exit.ok | Exit for both |
| ctl.mute | Mute your voice (M) |
| ctl.unmute | Unmute your voice (M) |
| ctl.deafen | Deafen: both voices off, the movie stays on (D) |
| ctl.undeafen | Undeafen: voices back on (D) |
| ctl.micBlocked | Microphone blocked. Show how to fix it |
| ctl.subs | Subtitles and their timing |
| ctl.soundSubs | Sound and subtitles (when the movie has several sounds) |
| sound.title | Sound |
| sound.of | Sound for {name} and you |
| sound.theirs | Sound: {label}. Only {name} can change it, with the movie on that laptop. |
| sound.failed | That sound can’t be played. |
| note.sound | Sound: {label} |
| subs.inMovie | in the movie file |
| subs.reading | Reading from the movie, {percent}% |
| subs.pictures | This movie’s own subtitles are pictures, which can’t be shown here. Add an .srt file. |
| movie.subs.inside | Subtitles in the file |
| movie.sound.change | Change the sound |
| ctl.timingLabel | Subtitles, and their timing for {name} and you |
| ctl.chat | Chat (T) |
| ctl.react | React (1 to 6) |
| react.1 to react.6 | Laughing, Surprised, Scared, Crying, Love, Clapping |
| react.said | {name}: {what} (for screen readers only) |
| ctl.history | Chat history (H) |
| ctl.settings | Settings (S) |
| ctl.help | Keyboard shortcuts (?) |
| ctl.fullscreen | Full screen (F) |
| ctl.exitFullscreen | Exit full screen (F) |
| ctl.presence | Who is watching |
| presence.talking | {name} is talking |
| presence.muted | {name} is muted |
| presence.deaf | {name} is deafened |
| presence.reconnecting | {name} reconnecting |
| presence.left | {name} left |
| presence.asleep | {name} asleep |

### Connection (the globe)

| Key | String |
|---|---|
| conn.label | Connection |
| conn.ahead | Loaded ahead |
| conn.aheadThem | Loaded ahead on {name}’s laptop |
| conn.speed | Speed now |
| conn.need | The movie needs |
| conn.mbps | {n} Mbps |
| conn.sec | {s} s |
| conn.min | {m} min {s} s |
| conn.toEnd | Up to the end |
| conn.plenty | Plenty is loaded. A slow moment won’t stop the movie. |
| conn.fine | It loads as fast as it needs to. |
| conn.short | Slower than the movie needs. It may stop to catch up. |

### Sharing a screen

| Key | String |
|---|---|
| share.button | Share your screen |
| share.tile | Your screen |
| share.tip | A tab, a game or everything on it, live on {name}’s laptop |
| share.endedByThem | {name} ended the screen sharing. |
| share.title | Share your screen |
| share.size | Picture |
| share.lines | {n}p |
| share.fps | Movement |
| share.rate | {n} fps |
| share.picture | {lines}, {fps} fps |
| share.tooMuch | This screen is {width} × {height}. {asked}p won’t look sharper than {size}p from here. |
| share.sound | For sound, share a tab or your entire screen, and switch the sound on in Chrome’s window. |
| share.black | Netflix and the like come out black: those sites block sharing. |
| share.cancel | Cancel |
| share.choose | Choose what to share |
| share.blocked | Chrome isn’t allowed to record this screen. On a Mac: System Settings, Privacy & Security, Screen & System Audio Recording, switch Chrome on. Then start Chrome again. |
| share.failed | Chrome couldn’t start sharing that. Try again, or choose something else. |
| share.on | Your screen is on |
| share.all | All of your screen (instead of the small picture, when it is the only screen: this page would be in it) |
| share.preview | What {name} sees |
| share.sees.monitor | {name} sees your entire screen. |
| share.sees.window | {name} sees one window of yours. |
| share.sees.browser | {name} sees one tab of yours. |
| share.sees.any | {name} sees what you share. |
| share.silent | Without sound. That is a switch in Chrome’s window. |
| share.else | Show something else |
| share.held.bandwidth | The line is slow right now, so {name} gets a softer picture. |
| share.held.cpu | This laptop can’t keep up. A smaller picture or 30 fps makes it easier. |
| share.connecting | Connecting |
| share.away | Not here right now |
| share.keepOpen | Keep this tab open: the picture goes to {name} from here. |
| share.stop | Stop sharing |
| live.title | {name}’s screen |
| live.coming | {name}’s screen is on its way… |
| live.waiting | The connection to {name} dropped. Their screen comes back with it. |
| live.press | Press any key or click to start {name}’s screen here. |
| live.volume | Volume of {name}’s screen |
| live.noSound | No sound shared |
| live.picture | Picture |
| live.behind | Behind {name} |
| live.say | If the line gets slow, the picture gets softer. It doesn’t stop. |
| live.exitTitle | Stop watching? |
| live.exitBody | The sharing ends for {name} too, and you both go back to the lobby. |
| live.exitOk | End for both |
| help.volumeLive | Volume of the shared screen |
| help.deafenLive | Both voices off or on, the screen’s sound stays on |

### Subtitles bar

| Key | String |
|---|---|
| timing.title | Subtitles |
| timing.show | Show subtitles on this laptop (C) |
| timing.none | No subtitles yet |
| subs.files | Subtitles for {name} and you |
| subs.add | Add subtitles (.srt) |
| subs.another | Add another (.srt) |
| subs.use | Use |
| subs.dropHere | Drop subtitles to use them |
| timing.label | Timing |
| timing.back | Back to the controls |
| timing.earlier | Show subtitles earlier, [ |
| timing.later | Show subtitles later, ] |
| timing.value | +0.4 s / −0.4 s / 0.0 s |
| timing.hintLater | Showing {n} s later |
| timing.hintEarlier | Showing {n} s earlier |
| timing.hintZero | As the file says |
| timing.reset | Reset |
| timing.shared | {name} sees the same timing. Shortcut: [ and ] |
| timing.done | Done |

### Who-did-it notes

Shown on both laptops. On the laptop of the person who did it, `{who}` is "You".

| Key | String |
|---|---|
| note.played | {who} pressed play |
| note.paused | {who} paused at {time} |
| note.jumped | {who} jumped to {time} |
| note.jumpedBack | {who} jumped back to {time} from {from} |
| note.jumpedAhead | {who} jumped ahead to {time} from {from} |
| note.jumpedMerged | {who} jumped back {n} s / {who} jumped ahead {n} s |
| note.subsTiming | {who} moved subtitles {n} s later / earlier |
| note.subsReset | {who} reset the subtitle timing |
| note.subsAdded | {who} added subtitles: {language} |
| note.subsChanged | {who} changed subtitles: {language} |
| note.subsRemoved | {who} removed the subtitles |
| note.justAfter | {who} paused, just after you pressed play (and every pairing of play, pause and jump) |
| note.muted | You muted. Press M to talk. |
| note.unmuted | You’re talking again |
| note.deaf | You deafened. Voices are off, the movie stays on. Press D to undo. |
| note.undeaf | You hear {name} again, and {name} hears you |
| note.undeafMuted | You hear {name} again. You’re still muted. |
| note.back | {name} is back |
| note.backMissed | {name} is back. They missed {duration}, so they’ve jumped to you. |
| note.joined | {name} joined |
| note.chatDeleted | {name} deleted the chat history |

### Chat

| Key | String |
|---|---|
| chat.placeholder | Message {name} |
| chat.label | Message to {name} |
| chat.send | Send |
| chat.emojis | Emojis |
| chat.newest | Newest ↓ |
| chat.new | {count} new ↓ |
| chat.hint | Enter to send. Esc to close. The movie keeps playing. |
| chat.typing | {name} is typing |
| chat.notSent | Not sent. It goes when you’re connected again. |
| chat.tooLong | Messages can be up to 500 characters. |

### Catching up and resuming

| Key | String |
|---|---|
| buffer.title | Catching up |
| buffer.bodyThem | Paused for both of you while the next part of the movie reaches {name}. |
| buffer.bodyYou | Paused for both of you while the next part of the movie reaches this laptop. |
| buffer.bodyHost | Paused for both of you while your laptop reads the next part of the movie. |
| buffer.slowExtra | It’s been slow for a few minutes. If it keeps happening, sending the movie ahead fixes it. |
| buffer.sendAhead | Send the rest ahead |
| buffer.keep | Keep streaming |
| resume.title | Back in {n} |
| resume.body | Space to start now, or to stay paused. |

### Voice

| Key | String |
|---|---|
| mic.blockedTitle | Chrome is blocking your microphone |
| mic.steps | 1. Press F to leave full screen. 2. Click the icon at the left of the address bar. 3. Turn Microphone on, then come back here. |
| mic.stepsWindowed | 1. Click the icon at the left of the address bar. 2. Turn Microphone on. |
| mic.stepsLine | Click the icon at the left of the address bar, then turn Microphone on. |
| mic.stepsLineFull | Press Esc to leave full screen, click the icon at the left of the address bar, then turn Microphone on. |
| chat.open | Chat (T) |
| chat.openOne | Chat, 1 new message (T) |
| chat.openNew | Chat, {count} new messages (T) |
| mic.reassure | The movie keeps playing for both of you, and chat still works. |
| mic.later | Not now |
| mic.retry | Try again |
| mic.none | No microphone found. Plug one in, or keep chatting by text. |
| mic.ask | Chrome will ask to use your microphone so you and {name} can talk. (shown in the lobby before the browser's own prompt) |

### Connection trouble

| Key | String |
|---|---|
| reconnect.title | Reconnecting to {name} |
| reconnect.body | Paused at {time} for both of you. It picks up from here as soon as you’re connected again. Usually a few seconds. |
| lost.title | {name} dropped out |
| lost.body | {name}’s laptop stopped answering a minute ago. It could be their Wi-Fi, or the tab was closed. When {name} opens the invite again, they come straight back here. |
| lost.wait | Wait for {name} |
| lost.alone | Keep watching alone |
| lost.bodyViewer | {name}’s laptop stopped answering a minute ago. The movie is paused here at {time} and carries on when {name} is back. |
| asleep.title | {name}’s laptop is asleep |
| asleep.body | The movie comes from {name}’s laptop, and it stopped sending. It’s paused here at {time} and carries on when {name}’s laptop wakes up. You can still send {name} a chat message. |
| battery.low | Battery at {percent}%. Plug in: if this laptop sleeps, the movie stops for {name} too. |
| battery.ok | OK |
| hidden.back | Welcome back. Keep this tab open while you watch: the movie plays to {name} from here. |
| hidden.start | Keep this tab open and your laptop awake while you watch: the movie plays from here. (one-time note when the host first starts a movie) |
| storage.title | This laptop is full |
| storage.body | The movie needs about {need} free here to keep playing smoothly, and there’s {free}. Empty the Recycle Bin or delete a few large files, then try again. Paused for both of you. |
| storage.bodyMac | The movie needs about {need} free here to keep playing smoothly, and there’s {free}. Empty the Bin or delete a few large files, then try again. Paused for both of you. |
| storage.host | {name}’s laptop is out of space. Paused until they free some up. |
| storage.retry | Try again |
| file.title | Can’t find the movie |
| file.body | The file was moved, renamed or its drive unplugged. Choose it again and you’ll both carry on from {time}. |
| file.choose | Choose the file |
| file.wrongFile | That’s a different file. Choose {filename} to carry on. |
| file.viewer | {name} needs to find the movie file again. Paused at {time}. |

### Keyboard shortcuts overlay

| Key | String |
|---|---|
| help.title | Keyboard shortcuts |
| help.close | Close (Esc) |
| help.playPause | Play or pause, for both |
| help.seek | Back or ahead 10 s |
| help.volume | Movie volume |
| help.mute | Mute or unmute your voice |
| help.deafen | Both voices off or on, movie stays on |
| help.subs | Subtitles on or off |
| help.timing | Subtitles earlier or later, for both |
| help.chat | Chat |
| help.react | React with an emoji |
| help.history | Chat history |
| help.fullscreen | Full screen |
| help.settings | Settings |
| help.list | This list |
| help.esc | Close whatever is open |
| help.footer | While you write a message shortcuts pause, and ↑ ↓ or the mouse wheel scroll the chat. |

## Chat history

| Key | String |
|---|---|
| history.title | Chat |
| history.close | Close chat history (Esc) |
| history.day | {weekday}, {movie} |
| history.at | At {time} |
| history.saved | Saved only on your two laptops. |
| history.emptyTitle | No messages yet |
| history.emptyBody | Say something to {name}. |

## Settings

| Key | String |
|---|---|
| settings.title | Settings |
| settings.close | Close settings (Esc) |
| settings.tab.you | You and sound |
| settings.tab.subs | Subtitles |
| settings.tab.storage | Storage |
| settings.tab.room | Room and chat |
| settings.name | Your name |
| settings.mic | Microphone |
| settings.micLevel | Your level |
| settings.micTest | Talk to see your level. |
| settings.output | Sound comes out of |
| settings.movieVolume | Movie volume |
| settings.voiceVolume | {name}’s voice |
| settings.subsFile | Subtitles file, shared with {name} |
| settings.subsAddedBy | Added by {who}. {other}’s laptop got a copy. |
| settings.subsAdd | Add a subtitles file (.srt) |
| settings.subsUse | Use {file} |
| settings.subsRemove | Remove |
| settings.subsTiming | Timing, shared with {name} |
| settings.subsTimingHint | Showing {n} s later than the file says. [ and ] change it during the movie. |
| settings.subsSize | Size, just for you |
| subs.size | Size |
| subs.smaller / bigger | Smaller subtitles, just for you / Bigger subtitles, just for you |
| settings.subsBox | Dark box behind subtitles |
| settings.space | Space for the movie while streaming |
| settings.spaceOption | 1 GB (recommended) / 2 GB / 5 GB |
| settings.spaceUse | Using {used} right now, about {minutes} minutes ahead. |
| settings.saved | Movies sent ahead |
| settings.savedNone | None. Movies sent ahead show up here. |
| settings.savedDelete | Delete |
| settings.keep | Keep it after the movie |
| settings.keepHint | Off: it’s deleted when the movie ends. On: watch it again without waiting. |
| settings.slow | When the connection is too slow to stream |
| settings.slowOption | Ask each time (recommended) / Always send the movie ahead / Always stream anyway |
| settings.slowHint | Used when the connection test says the movie would keep pausing. Set on the host’s laptop. |
| settings.disk | This laptop |
| settings.diskValue | {free} free. PopcornSync is using {used}. |
| settings.invite | Invite link |
| settings.inviteCopy | Copy invite link |
| settings.key | Room key |
| settings.keyShow | Show |
| settings.keyShowLabel | Show the room key (its accessible name) |
| settings.keyHideLabel | Hide the room key (its accessible name) |
| settings.keyHide | Hide |
| settings.keyHint | Anyone with the link or the key can knock. You decide who comes in. |
| settings.chatCount | {count} messages |
| settings.chatOne | 1 message |
| settings.chatDelete | Delete chat history |
| settings.newLinkHint | The old one stops working |
| settings.newLinkBtn | Get a new link |
| confirm.newLink.title | Get a new link? |
| confirm.newLink.body | {name}’s link stops working right away, and they’ll be disconnected if they’re here. You’ll get a new link to send them. Your chat history stays. |
| confirm.newLink.keep | Keep this link |
| confirm.newLink.ok | Get a new link |
| settings.newRoomBtn | Make a new room |
| confirm.newRoom.title | Make a new room |
| confirm.newRoom.body | The rooms you have stay in your list. |
| (fields) | The first room's three, with your own name filled in: setup.youLabel, setup.themLabel, setup.noteLabel |
| confirm.newRoom.cancel | Not now |
| confirm.newRoom.ok | Make the room |
| rooms.button | Rooms (in the lobby, beside the name of the site) |
| rooms.title | Your rooms |
| rooms.close | Close your rooms (Esc) |
| rooms.here | You’re in this one |
| rooms.last | Last opened {day} (today, yesterday, 18 December) |
| rooms.spot | Stopped at {time} in {title} |
| rooms.open | Open |
| rooms.copy | Copy link |
| rooms.copyFailed | Couldn’t copy. Open this room, then look under Room and chat in Settings. |
| rooms.remove | Remove |
| home.enter | Go into the room with {name} (for screen readers) |
| home.stopped | Stopped at {time} |
| home.new | New room |
| home.join | Join with a link |
| home.joinBody | Paste the link you were sent. The room key alone works too. |
| home.joinOk | Open the link |
| rooms.moved | {name} was waiting in this room, so you’re in it now too. |
| rooms.movedNoName | You were both waiting, in different rooms. This is the one for both. |
| rooms.saved | This list is only on this laptop. |
| confirm.remove.title | Remove the room with {name}? |
| confirm.remove.body | Its chat history and the places where you stopped are deleted from this laptop. {name} keeps theirs. To get back in you’d need the link again. |
| confirm.remove.keep | Keep it |
| confirm.remove.ok | Remove it |
| invite.beside | Your room with {name} stays in your list of rooms. (a link into another room than the ones on this laptop) |
| invite.renews | This is the new link to your room with {name}. It takes the old one’s place, and your chat comes along. |
| invite.keep | Not now |
| confirm.chat.title | Delete all {count} messages? |
| confirm.chat.body | They’re deleted from this laptop and from {name}’s. This can’t be undone. |
| confirm.chat.cancel | Keep them |
| confirm.chat.ok | Delete for both |
| toast.copied | Invite link copied |
| toast.chatDeleted | Chat history deleted |

## End of the movie

| Key | String |
|---|---|
| end.title | That’s a wrap |
| end.summary | You watched it together, {length}, and sent each other {count} messages. |
| end.summaryNoChat | You watched it together, {length}. |
| end.another | Pick another movie |
| end.again | Watch again |
| end.credits | Back to the credits |
| end.deletedYou | The parts of the movie on this laptop have been deleted. |
| end.savedDeleted | The saved copy ({size}) was deleted from this laptop. |
| end.savedKept | The saved copy ({size}) is kept on this laptop. Delete it any time in Settings. |
| end.stay | Stay and talk |
| end.leave | Leave |

## Errors and empty states

| Key | String |
|---|---|
| offline.title | This laptop is offline |
| offline.body | PopcornSync needs the internet to find {name}, even though the movie itself goes straight between your laptops. Check the Wi-Fi, then come back. This page reconnects on its own. |
| offline.retry | Try again |
| themOffline.title | {name} isn’t online |
| themOffline.body | You’ll connect by yourselves as soon as {name} opens PopcornSync. Keep this tab open, or come back to the same link later. |
| themOffline.waited | Waiting for {minutes} minutes. You’ll connect by yourselves as soon as {name} opens PopcornSync. |
| oldLink.title | {name} says they’re online but you can’t see each other? |
| oldLink.body | The link may be from an old room. Ask {name} to copy the invite link from Settings and send it again. |
| oldLink.paste | Paste a new link |
| tabs.title | PopcornSync is open in another tab |
| tabs.body | Only one tab can talk to {name} at once. Switch to the other tab, or use this one instead and the other one stops. |
| tabs.use | Use this tab |
| crash.title | PopcornSync stopped working |
| crash.body | Something unexpected went wrong on this page. Reloading fixes it almost every time, and brings you back to {name} and the same spot in the movie. |
| crash.reload | Reload |
| crash.copy | Copy details |
| crash.copied | Details copied. They don’t include your chat or names. |

## The door

| Key | Text |
| --- | --- |
| knock.title | {name} is at the door |
| knock.someone | your friend |
| knock.body | They came with your link, on a laptop this room hasn’t seen before. |
| knock.check | Ask {name} for their door number. If it isn’t this one, it isn’t {name}. |
| knock.strip | New laptop. Their door number should be |
| knock.no | Keep it shut |
| knock.later | Not now |
| knock.yes | Let {name} in |
| knock.yesShort | Let in |
| outside.sign | {name}’s room |
| outside.title | {name} has to let you in |
| outside.body | Only the first time on this laptop. If {name} asks, your door number is {number}. |
| outside.shut | The door stayed shut |
| outside.shutBody | Tell {name} you’re here, then knock again. You’ll get a new door number. |
| outside.leave | Leave |
| outside.again | Knock again |
| status.atDoor | {name} is at the door |
| lobby.oldPage | The other laptop still has an older version of PopcornSync open. Reload the page there. |
