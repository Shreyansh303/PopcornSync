// The string table: keys and words from docs/design/microcopy.md. "\n" marks the design's line
// break in a headline. Strings are only ever rendered as text, never as HTML.
// Later screens add their keys in their own block.

export const STRINGS = {
  // Brand
  'brand.name': 'PopcornSync',
  'brand.owner': '© 2026 Shreyansh Jain',

  // The front page (front/Front.tsx)
  'front.title': 'Movie night from two homes',
  'front.say': 'Pick a movie file. It plays on both laptops at the same moment, while you talk.',
  'front.sayPhone': 'Watch a movie together in sync,\nand talk while it plays.',
  'front.make': 'Make a room',
  'front.free': 'Free, with no account and nothing to install',
  'front.freePhone': 'It runs in Chrome on a laptop.\nSend yourself the link and open it there.',
  'front.send': 'Share the link',
  'front.sendCopied': 'Link copied. Send it to yourself, then open it on your laptop.',
  'front.sendFailed': 'Open this address on your laptop:',
  'front.tapPause': 'Tap to pause',
  'front.tapPlay': 'Tap to play',
  'front.you': 'You',
  'front.right': 'Alex',
  'front.yourLaptop': 'Your laptop, a try-out',
  'front.theirLaptop': 'Alex’s laptop, a try-out',
  'front.play': 'Play on both',
  'front.pause': 'Pause on both',
  'front.pop': 'Throw popcorn',
  'front.paused': '{name} paused',
  'front.played': '{name} pressed play',
  'front.bothPaused': 'Paused on both laptops',
  'front.bothPlay': 'Playing on both laptops',
  'front.how': 'How the evening goes',
  'front.step1': 'Send the link',
  'front.step1Body': 'Make a room and send your friend the link. It’s the same room every time.',
  'front.step2': 'Choose a movie',
  'front.step2Body': 'Most movie files work, with their subtitles. 4K HDR stays 4K HDR.',
  'front.step3': 'Press start',
  'front.step3Body': 'It starts on both laptops at once. When one of you pauses, it pauses for both.',
  'front.step1Phone': 'Make a room on your laptop. The link opens the same room every time.',
  'front.step3Phone': 'It starts on both at once. Pause, and it pauses for both.',
  'front.notice': 'Before you come in',
  'front.laptops': 'Bring two laptops',
  'front.laptopsBody': 'One each, Windows or Mac, with Chrome. It’s free, with no account.',
  'front.file': 'Bring the movie',
  'front.fileBody': 'As a file, like MKV, MP4 or AVI. Netflix and other streaming services block sharing.',
  'front.upload': 'Check your internet',
  'front.uploadBody': 'Whoever has the movie needs an upload of about 10 Mbps for 1080p, and 25 for 4K. Some office and school networks block the direct link.',
  'front.private': 'Just the two of you',
  'front.privateBody': 'Movie, voice and chat go straight from one laptop to the other. Nobody comes in unless you let them.',
  'site.source': 'Source on GitHub',
  'site.privacy': 'Privacy',
  'site.credits': 'Credits',
  'site.report': 'Report a problem',

  // Invite and first open
  'invite.title': '{name} saved\nyou a seat',
  'invite.body': 'Watch movies together, in sync, and talk while you do. Nothing to install.',
  'invite.nameLabel': 'Your name',
  'invite.nameEmpty': 'Type a name for {name} to see.',
  'invite.join': 'Join {name}',
  'name.unknown': 'Your friend',
  // Not in microcopy.md: whether they are here can't be known before joining.
  'invite.privacy': 'Movies come straight from {name}’s laptop to yours. Nothing is uploaded.',
  'invite.note': '“{note}”',
  'invite.noName': 'Someone saved\nyou a seat',

  // Not in microcopy.md: a link to another room than the saved one
  'invite.beside': 'Your room with {name} stays in your list of rooms.',
  'invite.besideOwn': 'The room you have stays in your list of rooms.',
  'invite.renews': 'This is the new link to your room with {name}. It takes the old one’s place, and your chat comes along.',
  'invite.keep': 'Not now',

  // Key missing or wrong
  'key.title': 'This link needs\nits key',
  'key.body': 'Invite links end with a long room key. This one arrived without it, or part of it got cut off. Paste the key here, or ask {name} to send the link again.',
  'key.label': 'Room key',
  'key.submit': 'Open the room',
  'key.errShort': 'That key is one character short. It should be 7 groups of 4.',
  'key.errShortMany': 'That key is {n} characters short. It should be 7 groups of 4.',
  'key.errLongOne': 'That key has one character too many. It should be 7 groups of 4.', // not in microcopy.md
  'key.errLong': 'That key has {n} characters too many. It should be 7 groups of 4.',
  'key.errTypo': 'One of these characters is wrong. Check it against the link, or ask {name} to send it again.',
  'key.errEmpty': 'Paste the room key here.',
  'key.placeholder': 'H7QM-2XPA-…',

  // Safari and Firefox
  'browser.title': 'Open this in\nChrome',
  'browser.body': 'PopcornSync needs Chrome to play movies in full quality and keep the two of you in sync. Your invite is part of the link, so nothing gets lost.',
  'browser.linkLabel': 'Your invite link',
  'browser.copy': 'Copy link',
  'browser.copied': 'Copied',
  'browser.hint': 'Then open Chrome on this laptop and paste it into the address bar.',
  // The same without an invite, for someone who wants to make a room
  'browser.bodyPlain': 'PopcornSync needs Chrome to play movies in full quality and keep the two of you in sync. Open this address there and make your room.',
  'browser.linkPlain': 'The address',
  // On a phone
  'phone.title': 'Open this on\nyour laptop',
  'phone.body': 'Movie night needs Chrome on a Windows or Mac laptop. Your invite is part of the link, so nothing gets lost.',
  'phone.hint': 'Send the link to yourself, then open it in Chrome on your laptop.',
  'browser.stubTitle': 'No Chrome?',
  'browser.stubBody': 'It’s free from google.com/chrome and takes a couple of minutes.',

  // Can't play this kind of video
  'codec.title': 'This laptop can’t\nplay the movies yet',
  'codec.body': 'The browser on this laptop can’t play ordinary movie files, so nothing {name} picks would show here. The newest Chrome from google.com/chrome can.',
  'codec.retry': 'Check again',
  'codec.continue': 'Join anyway',
  'codec.continueHint': 'If you join anyway, you can still talk and chat with {name}. The movie won’t play here.',
  'codec.stubTitle': 'Checked',
  'codec.checkChrome': 'Chrome {version}',
  'codec.checkSound': 'Sound and microphone',
  'codec.checkVideo': 'Movie files',
  'codec.checkFailed': 'not working', // not in microcopy.md: read out beside a failed check
  'codec.checkPassed': 'works', // not in microcopy.md
  'codec.howToUpdate': 'To update: Chrome menu, then Help, then About Google Chrome.',
  'codec.stillNo': 'Still can’t play it. Try another laptop, or join anyway for voice and chat.',

  // Room setup
  'setup.title': 'A room\nfor two',
  'setup.youLabel': 'Your name',
  'setup.themLabel': 'Who’s it for?',
  'setup.noteLabel': 'A note on the invite',
  'setup.optional': '(optional)',
  'setup.notePlaceholder': 'Popcorn’s on me. Friday at 8?',
  'setup.submit': 'Make the room',
  'setup.nameEmpty': 'Type a name for {name} to see.',

  // Room made
  'created.title': 'Send {name} the link',
  'created.titleNoName': 'Send the link',
  'created.linkLabel': 'Invite link',
  'created.copy': 'Copy link',
  'created.copied': 'Copied',
  'created.copyFailed': 'Couldn’t copy. Select the link and copy it.', // not in microcopy.md
  'created.linkHint': 'Anyone with this link can knock, so send it only to {name}. You decide who comes in.',
  'created.next': 'To the lobby',

  // Lobby (the parts T20 shows)
  'lobby.tonight': 'Tonight’s movie',
  'lobby.notChosen': 'Not chosen yet',
  'lobby.you': 'You',
  'lobby.copyInvite': 'Copy invite link',
  'lobby.who': 'Who’s coming',
  'lobby.roomFull': 'This room already has two people. Close PopcornSync on the other laptop, then reload this page.', // not in microcopy.md
  'lobby.noVideo': 'The movie won’t play on this laptop. You can still talk and chat with {name}.', // not in microcopy.md
  'lobby.cantPlay': 'This movie won’t play on this laptop. {name} can see which kind of copy would.',
  'storage.blocked': 'This browser won’t let PopcornSync save anything, so this room is forgotten when you close or reload the page. Keep the invite link.', // not in microcopy.md

  // Lobby: the movie, readiness and Start (T21)
  'lobby.choose': 'Choose a movie',
  'lobby.chooseFolder': 'Choose a folder: finds the subtitles next to the movie too',
  'lobby.chooseTip': 'Or drop it anywhere on this page',
  'lobby.aMovie': 'A movie',
  'lobby.aFolder': 'A folder',
  'lobby.folderHint': 'Finds the subtitles for you',
  'lobby.chooseOther': 'Choose something else',
  'lobby.keep': 'Keep {title}',
  'lobby.back': 'Back',
  'lobby.change': 'Change',
  'lobby.dropHere': 'Drop the movie to choose it',
  'lobby.checking': 'Checking the movie…',
  'lobby.which': 'Which movie?', // not in microcopy.md
  'lobby.whichNone': 'None of these', // not in microcopy.md
  'lobby.noMovie': 'No movie found there.', // not in microcopy.md
  'lobby.choosing': '{name} is choosing',
  'lobby.chooseYourself': 'Choose something yourself',
  'lobby.linking': '{name} is online. Your laptops are finding a way to each other, which can take half a minute.',
  'lobby.keepOpen': 'You’ll connect by yourselves as soon as {name} opens PopcornSync. Keep this tab open, or come back to the same link later.', // from mockup F4
  'stamp.ready': 'Ready',
  'stamp.notReady': 'Not ready',
  'stamp.gettingReady': 'Getting ready',
  'stamp.pickMovie': 'Pick a movie',
  'stamp.picking': 'Picking a movie',
  'lobby.start': 'Start the movie',
  'lobby.ready': 'I’m ready',
  'lobby.notReadyBtn': 'Not ready after all',
  'lobby.startHint': 'Starts from the beginning. It goes full screen here, and on {name}’s laptop after their next key or click.', // changed: Chrome needs a press on each laptop
  'lobby.startKey': 'Press Enter to start.',
  // A movie they left unfinished
  'lobby.carryOn': 'Carry on from {time}',
  'lobby.fromStart': 'From the beginning',
  'lobby.carryHint': 'It goes full screen here, and on {name}’s laptop after their next key or click.',
  'lobby.carryKey': 'Press Enter to carry on.',
  'lobby.left': 'You stopped at {time}',
  'lobby.last': 'Last time: {title}, up to {time}',
  'lobby.readyKey': 'Shortcut: R. It goes full screen, ready for the movie.',
  'lobby.waitFor.movieAndThem': 'Waiting for: a movie, and {name}.',
  'lobby.waitFor.movie': 'Waiting for a movie.',
  'lobby.waitFor.them': 'Waiting for {name} to arrive.',
  'lobby.waitFor.ready': 'Waiting for {name} to say they’re ready.',
  'lobby.waitFor.checking': 'Checking the movie…',
  'lobby.waitFor.cant': 'Choose a file that plays on both laptops.', // not in microcopy.md
  // The ticket in the bar: how it is, then what a press does
  'bar.ticket': 'You and {name}',
  'bar.mute': 'Mute (M)',
  'bar.muted': 'Muted. Unmute (M)',
  'bar.micAsk': 'Turn on the microphone (M)',
  'bar.micBlocked': 'Blocked. Try the microphone again (M)',
  'bar.micFailed': 'No microphone. Try again (M)',
  'bar.deafened': 'Deafened. Undeafen: voices back on (D)',
  'lobby.theirDeaf': '{name} is deafened and can’t hear you right now.',
  'lobby.countdown': 'Starting in {n}',
  'lobby.startedBy': '{name} started the movie',

  // What the checks found
  'movie.length': '{h} h {min} min',
  'movie.minutes': '{min} min', // not in microcopy.md: under an hour
  'movie.picture.4khdr': '4K HDR',
  'movie.picture.4k': '4K',
  'movie.picture.1080': '1080p',
  'movie.picture.other': '{height}p', // not in microcopy.md
  'movie.subs.unknown': 'Subtitles',
  'movie.subs.inside': 'Subtitles in the file',
  'movie.sound.change': 'Change the sound',
  'movie.subs.none': 'No subtitles',
  'movie.subs.add': 'Add subtitles (.srt), for both of you',
  'movie.subs.change': 'Change the subtitles',
  'movie.notThere': 'Won’t play on {name}’s laptop',

  // Movie checks failed
  'fail.eyebrow': 'This file won’t play',
  'fail.why': 'Why it won’t play',
  'fail.checked': 'Checked',
  'fail.chooseAnother': 'Choose another file',
  'fail.dv.body': 'This copy is in Dolby Vision only, a kind of HDR that Chrome can’t show. Colours would come out green and purple.',
  'fail.dv.fix': 'Look for a version of the movie labelled HDR10 or HDR. Files labelled “DV HDR10” work too.',
  'fail.format.body': 'This isn’t a kind of video PopcornSync can play.',
  'fail.format.fix': 'MKV, MP4, MOV, WebM, AVI, WMV, MPG and TS files work.',
  'fail.unreadable.body': 'This file can’t be read. It may be damaged, or still downloading.',
  'fail.unreadable.fix': 'If it’s still downloading, wait for it to finish and choose it again. Otherwise try another copy.',
  'fail.audio.body': 'The movie’s sound is in a format PopcornSync can’t play.', // changed
  'fail.audio.fix': 'Look for another copy of the movie.',
  'fail.heavy.body': 'Chrome can’t play this kind of video directly, and converting it while you watch is too much for this laptop.',
  'fail.heavy.fix': 'Look for an MKV or MP4 copy of the movie, or one in 720p.',
  'fail.protected.body': 'This file is copy protected. Only the shop’s own app can play it.',
  'fail.protected.fix': 'Choose a file without copy protection.',
  'fail.cant.body': 'This laptop can’t play this kind of video.', // not in microcopy.md
  'fail.cant.fix': 'Update Chrome, or choose a copy labelled H.264 or x264. Those play almost everywhere.', // not in microcopy.md
  'fail.them.body': 'It plays here, but {name}’s laptop can’t play this kind of video.',
  'fail.them.fix': '{name} can update Chrome, or you can choose a copy labelled H.264 or x264. Those play almost everywhere.',
  'check.file': 'The file is readable',
  'check.picture': '4K picture, {length}',
  'check.pictureOther': '{height}p picture, {length}', // not in microcopy.md
  'check.sound': 'Sound: 5.1, plays as stereo',
  'check.soundStereo': 'Sound: stereo', // not in microcopy.md
  'check.hdr': 'HDR type: {type}',
  'check.dvOnly': 'Dolby Vision only',

  // Slow connection (no "send it ahead" in this version)
  'slow.speed': 'Your link to {name}: about {speed} Mbps',
  'slow.need': 'This movie needs about {need} Mbps',
  'slow.title': 'It may keep pausing', // not in microcopy.md
  'slow.body': 'The connection between your laptops is slower than this movie needs, so it would keep pausing.',
  'slow.streamAnyway': 'Stream anyway',
  'slow.chooseSmaller': 'Choose a smaller file', // not in microcopy.md
  'slow.smaller': 'Or pick a smaller copy of the movie, such as 1080p.',

  // Couldn't connect, offline
  'noroute.eyebrow': '{name} is online, but',
  'noroute.title': 'Your laptops can’t\nreach each other',
  'noroute.body': 'Some home and office networks block direct links between computers. Usually one of these fixes it:',
  'noroute.tip1': '1. Turn off any VPN, on either laptop.',
  'noroute.tip2': '2. Try a different Wi-Fi, or a phone hotspot, on one side.',
  'noroute.tip3': '3. If one of you is at work or school, try from home.',
  'noroute.retry': 'Try again',
  'noroute.stubTitle': 'Status',
  'noroute.you': 'You’re online',
  'noroute.them': '{name} is online',
  'noroute.direct': 'Direct link',
  'noroute.auto': 'Trying again by itself.', // changed: the room has its own pace
  'offline.title': 'This laptop is offline',
  'offline.body': 'PopcornSync needs the internet to find {name}, even though the movie itself goes straight between your laptops. Check the Wi-Fi, then come back. This page reconnects on its own.',
  'status.testing': 'Testing your connection',
  'status.relay': 'Connected the long way round',
  'status.relayTip': 'Your laptops couldn’t link directly, so the connection goes through a relay. Usually fine; the bars say whether it’s fast enough.',
  'status.noRoute': 'Can’t reach {name}',
  'status.barsTip': 'Connection speed: {speed} Mbps. This movie needs about {need}.',

  // Microphone and chat in the lobby
  'mic.ask': 'Chrome will ask to use your microphone so you and {name} can talk.',
  'mic.allow': 'Turn on the microphone', // not in microcopy.md
  'mic.blockedTitle': 'Chrome is blocking your microphone',
  'mic.stepsWindowed': '1. Click the icon at the left of the address bar. 2. Turn Microphone on.',
  'mic.stepsLine': 'Click the icon at the left of the address bar, then turn Microphone on.',
  'mic.stepsLineFull': 'Press Esc to leave full screen, click the icon at the left of the address bar, then turn Microphone on.',
  'mic.reassure': 'The movie keeps playing for both of you, and chat still works.',
  'mic.later': 'Not now',
  'mic.retry': 'Try again',
  'mic.none': 'No microphone found. Plug one in, or keep chatting by text.',
  'mic.failed': 'The microphone did not start.', // not in microcopy.md
  'chat.open': 'Chat (T)',
  'chat.openOne': 'Chat, 1 new message (T)',
  'chat.openNew': 'Chat, {count} new messages (T)',
  'chat.placeholder': 'Message {name}',
  'chat.label': 'Message to {name}',
  'chat.send': 'Send',
  'chat.emojis': 'Emojis',
  'chat.newest': 'Newest',
  'chat.new': '{count} new',
  'chat.hint': 'Enter to send. Esc to close.',
  'chat.typing': '{name} is typing',
  'chat.tooLong': 'Messages can be up to 500 characters.',

  // Watching, as far as T21 goes (T22 draws the rest)
  'watch.fullscreenHint': 'Press any key or click to go full screen.', // not in microcopy.md
  'watch.pressToPlay': 'Press any key or click to start the movie here.', // not in microcopy.md
  'watch.loading': 'Getting the movie ready…', // not in microcopy.md
  'watch.playerError': 'The movie could not start here. Trying again.', // not in microcopy.md
  'watch.backToLobby': 'Back to the lobby', // not in microcopy.md
  'jump.title': 'Loading',
  'jump.you': 'Getting the movie at {time}.',
  'jump.them': '{name}’s laptop is loading {time}',
  'exit.button': 'Exit to the lobby',
  'exit.title': 'Exit the movie?',
  'exit.body': 'It stops for {name} too, and you both go back to the lobby. You can carry on from {time} whenever you like.',
  'exit.bodyPlain': 'It stops for {name} too, and you both go back to the lobby.', // the first minute, and the credits
  'exit.keep': 'Keep watching',
  'exit.ok': 'Exit for both',
  'file.title': 'Can’t find the movie',
  'file.body': 'The file was moved, renamed or its drive unplugged. Choose it again and you’ll both carry on from {time}.',
  'file.choose': 'Choose the file',
  'file.wrongFile': 'That’s a different file. Choose {filename} to carry on.',
  'file.viewer': '{name} needs to find the movie file again. Paused at {time}.',

  // Connection status
  // The door (screens/Door.tsx)
  'knock.title': '{name} is at the door',
  'knock.someone': 'your friend',
  'knock.body': 'They came with your link, on a laptop this room hasn’t seen before.',
  'knock.check': 'Ask {name} for their door number. If it isn’t this one, it isn’t {name}.',
  'knock.strip': 'New laptop. Their door number should be',
  'knock.no': 'Keep it shut',
  'knock.later': 'Not now',
  'knock.yes': 'Let {name} in',
  'knock.yesShort': 'Let in',
  'outside.sign': '{name}’s room',
  'outside.title': '{name} has to let you in',
  'outside.body': 'Only the first time on this laptop. If {name} asks, your door number is {number}.',
  'outside.shut': 'The door stayed shut',
  'outside.shutBody': 'Tell {name} you’re here, then knock again. You’ll get a new door number.',
  'outside.leave': 'Leave',
  'outside.again': 'Knock again',
  'status.atDoor': '{name} is at the door',
  'lobby.oldPage': 'The other laptop still has an older version of PopcornSync open. Reload the page there.',

  'status.away': '{name} isn’t here yet',
  'status.offlineThem': '{name} isn’t online',
  'status.connecting': 'Connecting to {name}',
  'status.connected': 'Connected to {name}',
  'status.reconnecting': 'Reconnecting to {name}',
  'status.offline': 'You’re offline',

  // Waiting too long (F5)
  'themOffline.title': '{name} isn’t online',
  'themOffline.waited': 'Waiting for {minutes} minutes. You’ll connect by yourselves as soon as {name} opens PopcornSync.',
  'oldLink.title': '{name} says they’re online but you can’t see each other?',
  'oldLink.body': 'The link may be from an old room. Ask {name} to copy the invite link from Settings and send it again.',
  'oldLink.paste': 'Paste a new link',
  'oldLink.label': 'Invite link', // not in microcopy.md
  'oldLink.same': 'That’s the link to the room you’re already in. Ask {name} for the newest one.', // not in microcopy.md

  // Another tab (F6)
  'tabs.title': 'PopcornSync is open\nin another tab',
  'tabs.body': 'Only one tab can talk to {name} at once. Switch to the other tab, or use this one instead and the other one stops.',
  'tabs.use': 'Use this tab',

  // New room (E7), new link
  'settings.newRoomBtn': 'Make a new room',
  'confirm.newRoom.title': 'Make a new room',
  'confirm.newRoom.body': 'The rooms you have stay in your list.',
  'confirm.newRoom.cancel': 'Not now',
  'confirm.newRoom.ok': 'Make the room',
  'settings.newLinkBtn': 'Get a new link',
  'confirm.newLink.title': 'Get a new link?',
  'confirm.newLink.body': '{name}’s link stops working right away, and they’ll be disconnected if they’re here. You’ll get a new link to send them. Your chat history stays.',
  'confirm.newLink.keep': 'Keep this link',
  'confirm.newLink.ok': 'Get a new link',

  // The list of rooms. Not in the mockups.
  'rooms.button': 'Rooms',
  'rooms.title': 'Your rooms',
  'rooms.close': 'Close your rooms (Esc)',
  'rooms.name': '{name}',
  'rooms.here': 'You’re in this one',
  'rooms.last': 'Last opened {day}',
  'rooms.spot': 'Stopped at {time} in {title}',
  'rooms.open': 'Open',
  'rooms.openLabel': 'Open the room with {name}',
  'rooms.copy': 'Copy link',
  'rooms.copyLabel': 'Copy the link to the room with {name}',
  'rooms.copyFailed': 'Couldn’t copy. Open this room, then look under Room and chat in Settings.',
  'rooms.remove': 'Remove',
  'rooms.removeLabel': 'Remove the room with {name}',
  'home.enter': 'Go into the room with {name}',
  'home.stopped': 'Stopped at {time}',
  'home.new': 'New room',
  'home.join': 'Join with a link',
  'home.joinBody': 'Paste the link you were sent. The room key alone works too.',
  'home.joinOk': 'Open the link',
  'rooms.moved': '{name} was waiting in this room, so you’re in it now too.',
  'rooms.movedNoName': 'You were both waiting, in different rooms. This is the one for both.',
  'rooms.saved': 'This list is only on this laptop.',
  'confirm.remove.title': 'Remove the room with {name}?',
  'confirm.remove.body': 'Its chat history and the places where you stopped are deleted from this laptop. {name} keeps theirs. To get back in you’d need the link again.',
  'confirm.remove.keep': 'Keep it',
  'confirm.remove.ok': 'Remove it',

  // ---- Chat history and settings (T23) ----
  'ctl.history': 'Chat history (H)',
  'ctl.settings': 'Settings (S)',
  'lobby.headphonesTip': 'Best with headphones on, both of you.',
  'history.title': 'Chat',
  'history.close': 'Close chat history (Esc)',
  'history.messages': 'Messages', // not in microcopy.md
  'history.day': '{weekday}, {movie}',
  'history.at': 'At {time}',
  'history.saved': 'Saved only on your two laptops.',
  'history.them': 'Them', // not in microcopy.md: their name is not known
  'history.emptyTitle': 'No messages yet',
  'history.emptyBody': 'Say something to {name}.',
  'history.notSaved': 'Chat isn’t being saved on this laptop. Messages are kept until you close this page.', // not in microcopy.md
  'history.hidden': 'Messages from your earlier room are kept here, and hidden: this isn’t the laptop you had them with.', // not in microcopy.md
  'chat.notSent': 'Not sent. It goes when you’re connected again.',
  'note.chatDeleted': '{name} deleted the chat history',
  'settings.title': 'Settings',
  'settings.close': 'Close settings (Esc)',
  'settings.tab.you': 'You and sound',
  'settings.tab.subs': 'Subtitles',
  'settings.tab.storage': 'Storage',
  'settings.tab.room': 'Room and chat',
  'settings.name': 'Your name',
  'settings.nameFeltHost': 'A new name joins the room again, so you’ll need to choose the movie again.', // not in microcopy.md, like the next two
  'settings.nameFeltWatching': 'A new name joins the room again, so the movie stops here for a moment.',
  'settings.nameFeltReady': 'A new name joins the room again, so you’ll need to say you’re ready again.',
  'settings.noSound': 'This browser has no way to use a microphone here.', // not in microcopy.md
  'settings.mic': 'Microphone',
  'settings.micLevel': 'Your level',
  'settings.micTest': 'Talk to see your level.',
  'settings.default': 'Default', // not in microcopy.md
  'settings.output': 'Sound comes out of',
  'settings.movieVolume': 'Movie volume',
  'settings.voiceVolume': '{name}’s voice',
  'settings.subsFile': 'Subtitles file, shared with {name}',
  'settings.subsGetting': 'Getting the subtitles… {percent}%', // not in microcopy.md
  'settings.subsAdd': 'Add a subtitles file (.srt)',
  'settings.subsUse': 'Use {file}',
  'settings.subsRemove': 'Remove',
  'settings.subsTiming': 'Timing, shared with {name}',
  'settings.subsTimingLater': '{n} s later than the file says',
  'settings.subsTimingEarlier': '{n} s earlier than the file says',
  'timing.earlier': 'Show subtitles earlier, [',
  'timing.later': 'Show subtitles later, ]',
  'timing.reset': 'Reset',
  'settings.subsSize': 'Size, just for you',
  'settings.subsBox': 'Dark box behind subtitles',
  'settings.space': 'Space for the movie while streaming',
  'settings.spaceRecommended': '{n} GB (recommended)',
  'settings.spaceOption': '{n} GB',
  'settings.spaceUse': 'Using {used} right now, about {minutes} minutes ahead.',
  'settings.spaceIdle': 'Watched parts are deleted as you go.',
  'settings.spaceNext': 'Applies from the next movie.', // not in microcopy.md
  'settings.disk': 'This laptop',
  // Changed: a page can't know the disk's free space, only what Chrome would let it use.
  'settings.diskValue': 'PopcornSync is using {used}. Chrome lets it use up to {free} more.',
  'settings.diskUnknown': 'Chrome doesn’t say how much PopcornSync is using.', // not in microcopy.md
  'settings.invite': 'Invite link',
  'settings.inviteCopy': 'Copy invite link',
  'settings.copyFailed': 'Couldn’t copy. Press Show below, then select the link here.', // not in microcopy.md
  'settings.key': 'Room key',
  'settings.keyShow': 'Show',
  'settings.keyHide': 'Hide',
  'settings.keyShowLabel': 'Show the room key',
  'settings.keyHideLabel': 'Hide the room key',
  'settings.keyHint': 'Anyone with the link or the key can knock. You decide who comes in.',
  'settings.chatCount': '{count} messages',
  'settings.chatOne': '1 message',
  'settings.chatDelete': 'Delete chat history',
  'settings.newLinkHint': 'The old one stops working',
  'confirm.chat.title': 'Delete all {count} messages?',
  'confirm.chat.body': 'They’re deleted from this laptop and from {name}’s. This can’t be undone.',
  'confirm.chat.cancel': 'Keep them',
  'confirm.chat.ok': 'Delete for both',

  // The watching screen
  'ctl.play': 'Play (Space)',
  'ctl.pause': 'Pause (Space)',
  'ctl.seek': 'Seek',
  'ctl.seekValue': '{time} of {length}',
  'ctl.volume': 'Movie volume',
  'ctl.mute': 'Mute your voice (M)',
  'ctl.unmute': 'Unmute your voice (M)',
  'ctl.deafen': 'Deafen: both voices off, the movie stays on (D)',
  'ctl.undeafen': 'Undeafen: voices back on (D)',
  'ctl.micBlocked': 'Microphone blocked. Show how to fix it',
  'ctl.subs': 'Subtitles and their timing',
  'ctl.soundSubs': 'Sound and subtitles',
  'ctl.timingLabel': 'Subtitles, and their timing for {name} and you',
  'ctl.chat': 'Chat (T)',
  'ctl.react': 'React (1 to 6)',
  'react.1': 'Laughing',
  'react.2': 'Surprised',
  'react.3': 'Scared',
  'react.4': 'Crying',
  'react.5': 'Love',
  'react.6': 'Clapping',
  'react.said': '{name}: {what}',
  'ctl.help': 'Keyboard shortcuts (?)',
  'ctl.fullscreen': 'Full screen (F)',
  'ctl.exitFullscreen': 'Exit full screen (F)',
  'ctl.presence': 'Who is watching',
  'presence.talking': '{name} is talking',
  'presence.muted': '{name} is muted',
  'presence.deaf': '{name} is deafened',
  'presence.reconnecting': '{name} reconnecting',
  'presence.left': '{name} left',
  'timing.title': 'Subtitles',
  'timing.show': 'Show subtitles on this laptop (C)',
  'timing.none': 'No subtitles yet',
  'subs.files': 'Subtitles for {name} and you',
  'subs.add': 'Add subtitles (.srt)',
  'subs.another': 'Add another (.srt)',
  'subs.use': 'Use',
  'subs.size': 'Size',
  'subs.smaller': 'Smaller subtitles, just for you',
  'subs.bigger': 'Bigger subtitles, just for you',
  'subs.inMovie': 'in the movie file',
  'subs.reading': 'Reading from the movie, {percent}%',
  'subs.pictures': 'This movie’s own subtitles are pictures, which can’t be shown here. Add an .srt file.',
  'sound.title': 'Sound',
  'sound.of': 'Sound for {name} and you',
  'sound.theirs': 'Sound: {label}. Only {name} can change it, with the movie on that laptop.',
  'sound.failed': 'That sound can’t be played.',
  'note.sound': 'Sound: {label}',
  'subs.dropHere': 'Drop subtitles to use them',
  'timing.label': 'Timing',
  'timing.back': 'Back to the controls',
  'timing.hintLater': 'Showing {n} s later',
  'timing.hintEarlier': 'Showing {n} s earlier',
  'timing.hintZero': 'As the file says',
  'timing.shared': '{name} sees the same timing. Shortcut: [ and ]',
  'timing.done': 'Done',
  // Sharing a screen
  'share.button': 'Share your screen',
  'share.tile': 'Your screen',
  'share.tip': 'A tab, a game or everything on it, live on {name}’s laptop',
  'share.endedByThem': '{name} ended the screen sharing.',
  'share.title': 'Share your screen',
  'share.size': 'Picture',
  'share.lines': '{n}p',
  'share.fps': 'Movement',
  'share.rate': '{n} fps',
  'share.picture': '{lines}, {fps} fps',
  'share.tooMuch': 'This screen is {width} × {height}. {asked}p won’t look sharper than {size}p from here.',
  'share.sound': 'For sound, share a tab or your entire screen, and switch the sound on in Chrome’s window.',
  'share.black': 'Netflix and the like come out black: those sites block sharing.',
  'share.cancel': 'Cancel',
  'share.choose': 'Choose what to share',
  'share.blocked': 'Chrome isn’t allowed to record this screen. On a Mac: System Settings, Privacy & Security, Screen & System Audio Recording, switch Chrome on. Then start Chrome again.',
  'share.failed': 'Chrome couldn’t start sharing that. Try again, or choose something else.',
  'share.on': 'Your screen is on',
  'share.all': 'All of your screen',
  'share.preview': 'What {name} sees',
  'share.sees.monitor': '{name} sees your entire screen.',
  'share.sees.window': '{name} sees one window of yours.',
  'share.sees.browser': '{name} sees one tab of yours.',
  'share.sees.any': '{name} sees what you share.',
  'share.silent': 'Without sound. That is a switch in Chrome’s window.',
  'share.else': 'Show something else',
  'share.held.bandwidth': 'The line is slow right now, so {name} gets a softer picture.',
  'share.held.cpu': 'This laptop can’t keep up. A smaller picture or 30 fps makes it easier.',
  'share.connecting': 'Connecting',
  'share.away': 'Not here right now',
  'share.keepOpen': 'Keep this tab open: the picture goes to {name} from here.',
  'share.stop': 'Stop sharing',
  'live.title': '{name}’s screen',
  'live.coming': '{name}’s screen is on its way…',
  'live.waiting': 'The connection to {name} dropped. Their screen comes back with it.',
  'live.press': 'Press any key or click to start {name}’s screen here.',
  'live.volume': 'Volume of {name}’s screen',
  'live.noSound': 'No sound shared',
  'live.picture': 'Picture',
  'live.behind': 'Behind {name}',
  'live.say': 'If the line gets slow, the picture gets softer. It doesn’t stop.',
  'live.exitTitle': 'Stop watching?',
  'live.exitBody': 'The sharing ends for {name} too, and you both go back to the lobby.',
  'live.exitOk': 'End for both',
  'help.volumeLive': 'Volume of the shared screen',
  'help.deafenLive': 'Both voices off or on, the screen’s sound stays on',

  'conn.label': 'Connection',
  'conn.ahead': 'Loaded ahead',
  'conn.aheadThem': 'Loaded ahead on {name}’s laptop',
  'conn.speed': 'Speed now',
  'conn.need': 'The movie needs',
  'conn.mbps': '{n} Mbps',
  'conn.sec': '{s} s',
  'conn.min': '{m} min {s} s',
  'conn.toEnd': 'Up to the end',
  'conn.plenty': 'Plenty is loaded. A slow moment won’t stop the movie.',
  'conn.fine': 'It loads as fast as it needs to.',
  'conn.short': 'Slower than the movie needs. It may stop to catch up.',
  'note.muted': 'You muted. Press M to talk.',
  'note.unmuted': 'You’re talking again',
  'note.deaf': 'You deafened. Voices are off, the movie stays on. Press D to undo.',
  'note.undeaf': 'You hear {name} again, and {name} hears you',
  'note.undeafMuted': 'You hear {name} again. You’re still muted.',
  'buffer.title': 'Catching up',
  'buffer.bodyThem': 'Paused for both of you while the next part of the movie reaches {name}.',
  'buffer.bodyYou': 'Paused for both of you while the next part of the movie reaches this laptop.',
  'buffer.bodyHost': 'Paused for both of you while your laptop reads the next part of the movie.',
  'resume.title': 'Back in {n}',
  'mic.steps': '1. Press F to leave full screen. 2. Click the icon at the left of the address bar. 3. Turn Microphone on, then come back here.',
  'reconnect.title': 'Reconnecting to {name}',
  'reconnect.body': 'Paused at {time} for both of you. It picks up from here as soon as you’re connected again. Usually a few seconds.',
  'lost.title': '{name} dropped out',
  'lost.body': '{name}’s laptop stopped answering a minute ago. It could be their Wi-Fi, or the tab was closed. When {name} opens the invite again, they come straight back here.',
  'lost.wait': 'Wait for {name}',
  'lost.alone': 'Keep watching alone',
  'lost.bodyViewer': '{name}’s laptop stopped answering a minute ago. The movie is paused here at {time} and carries on when {name} is back.',
  'help.title': 'Keyboard shortcuts',
  'help.close': 'Close (Esc)',
  'help.playPause': 'Play or pause, for both',
  'help.seek': 'Back or ahead 10 s',
  'help.volume': 'Movie volume',
  'help.mute': 'Mute or unmute your voice',
  'help.deafen': 'Both voices off or on, movie stays on',
  'help.subs': 'Subtitles on or off',
  'help.timing': 'Subtitles earlier or later, for both',
  'help.chat': 'Chat',
  'help.react': 'React with an emoji',
  'help.history': 'Chat history',
  'help.fullscreen': 'Full screen',
  'help.settings': 'Settings',
  'help.list': 'This list',
  'help.esc': 'Close whatever is open',
  'help.footer': 'While you write a message shortcuts pause, and ↑ ↓ or the mouse wheel scroll the chat.',
  'tab.chatUnread': '({count}) {movie} with {name}',
  'resume.body': 'Space to start now. Pause to stay paused.', // microcopy.md: "Space to start now, or to stay paused."; Space only starts
  'buffer.bodyTheirHost': 'Paused for both of you while {name}’s laptop reads the next part of the movie.', // not in microcopy.md
  'buffer.slow': 'This is taking a while. You can keep waiting, or go back to the lobby.', // not in microcopy.md: sending ahead is not there yet
  'lost.bodyLeft': '{name} left, or their tab was closed. When {name} opens the invite again, they come straight back here.', // not in microcopy.md
  'lost.bodyLeftViewer': '{name} left, or their tab was closed. The movie is paused here at {time} and carries on when {name} is back.', // not in microcopy.md
  'lost.waiting': 'Waiting for {name}', // not in microcopy.md
  'friend.title': 'Waiting for {name}', // not in microcopy.md
  'friend.body': 'The movie is not running on {name}’s laptop yet. It may still be loading there.', // not in microcopy.md
  // The end of the movie (F1, F2)
  'end.title': 'That’s a wrap',
  'end.summary': 'You watched it together, {length}, and sent each other {count} messages.',
  'end.summaryOne': 'You watched it together, {length}, and sent each other 1 message.', // not in microcopy.md
  'end.summaryNoChat': 'You watched it together, {length}.',
  'end.summaryAlone': '{length}',
  'end.another': 'Pick another movie',
  'end.again': 'Watch again',
  'end.deletedYou': 'The parts of the movie on this laptop have been deleted.',
  'end.stay': 'Stay and talk',
  'stamp.seen': 'Seen',

  // Warnings (D16, D16b) and a full disk (D17)
  'battery.low': 'Battery at {percent}%. Plug in: if this laptop sleeps, the movie stops for {name} too.',
  'battery.ok': 'OK',
  'hidden.back': 'Welcome back. Keep this tab open while you watch: the movie plays to {name} from here.',
  'hidden.start': 'Keep this tab open and your laptop awake while you watch: the movie plays from here.',
  'tab.hostHidden': '{name} is watching. Keep this tab open',
  'storage.title': 'This laptop is full',
  'storage.body': 'The movie needs about {need} free here to keep playing smoothly, and there’s {free}. Empty the Recycle Bin or delete a few large files, then try again. Paused for both of you.',
  'storage.bodyMac': 'The movie needs about {need} free here to keep playing smoothly, and there’s {free}. Empty the Bin or delete a few large files, then try again. Paused for both of you.',
  'storage.bodyAgain': 'The movie couldn’t be saved on this laptop. Delete a few large files, then try again. Paused for both of you.', // not in microcopy.md: space is there when looked at
  'storage.host': '{name}’s laptop is out of space. Paused until they free some up.',
  'storage.retry': 'Try again',

  // An unexpected error (F7). The words say "should": what a reload brings back cannot be promised.
  'crash.title': 'PopcornSync stopped working',
  'crash.body': 'Something unexpected went wrong on this page. Reload it: that should bring you back to {name} and the movie.',
  'crash.bodyHost': 'Something unexpected went wrong on this page. Reload it, then choose the movie file again to carry on with {name}.', // not in microcopy.md
  'crash.bodyRoom': 'Something unexpected went wrong on this page. Reload it: that should bring you back to your room.', // not in microcopy.md
  'crash.bodyPage': 'Something unexpected went wrong on this page. Reload it to try again.', // not in microcopy.md
  'crash.reload': 'Reload',
  'crash.copy': 'Copy details',
  'crash.copied': 'Details copied. They don’t include your chat or names.',
  'crash.copyFailed': 'Couldn’t copy. Select the text below and copy it.', // not in microcopy.md
  'crash.details': 'Details', // not in microcopy.md
  'details.hint': 'For when something is wrong. No chat, names or room key in it.',

} as const;

export type StringKey = keyof typeof STRINGS;

/** Used where the other person's name is not known. */
const UNNAMED = 'your friend';

/** The string with its {placeholders} filled in. An empty {name} reads "your friend". */
export function t(key: StringKey, vars: Record<string, string | number> = {}): string {
  return STRINGS[key].replace(/\{(\w+)\}/g, (all, id: string, at: number) => {
    if (!(id in vars)) return all;
    const value = String(vars[id]);
    if (id !== 'name' || value) return value;
    return at === 0 ? UNNAMED[0].toUpperCase() + UNNAMED.slice(1) : UNNAMED;
  });
}
