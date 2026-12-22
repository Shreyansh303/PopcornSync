// The string table: keys and words from docs/design/microcopy.md. "\n" marks the design's line
// break in a headline. Strings are only ever rendered as text, never as HTML.
// Later screens add their keys in their own block.

export const STRINGS = {
  // Brand
  'brand.name': 'PopcornSync',

  // Invite and first open
  'invite.eyebrow': 'A private screening, from {name}',
  'invite.title': '{name} saved\nyou a seat',
  'invite.body': 'Watch movies together from your two homes, in sync, and talk while you do. Nothing to install, no account.',
  'invite.nameLabel': 'Your name',
  'invite.nameHint': '{name} will see this name. You can change it later.',
  'invite.nameEmpty': 'Type a name for {name} to see.',
  'invite.join': 'Join {name}',
  'invite.stubTitle': 'Admit two',
  'invite.step1': '1. Tell {name} your name.',
  'invite.step2': '2. {name} picks a movie.',
  'invite.step3': '3. It plays here, in sync.',
  // Not in microcopy.md: whether they are here can't be known before joining.
  'invite.maybeAbsent': 'If {name} isn’t here yet, come in anyway. This tab connects as soon as {name} opens PopcornSync.',
  'invite.privacy': 'The movie comes straight from {name}’s laptop to yours. It’s never uploaded anywhere, and the parts you’ve watched are deleted as it plays.',
  'invite.noteFrom': '{name} wrote: “{note}”',
  'invite.noName': 'Someone saved\nyou a seat',

  // Not in microcopy.md: a link to another room than the saved one
  'invite.replaces': 'You already have a room with {name}. Joining this one replaces it on this laptop.',
  'invite.replacesOwn': 'You already have a room. Joining this one replaces it on this laptop.',
  'invite.keep': 'Keep my room',

  // Key missing or wrong
  'key.eyebrow': 'Almost there',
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
  'key.stubTitle': 'Lost key?',
  'key.stubBody': 'Only {name} has it. Ask them to copy the invite link from Settings and send it again.',
  'key.stubHint': 'Keys look like H7QM-2XPA-… and come at the end of the link, after #k=',

  // Safari and Firefox
  'browser.eyebrow': '{name} saved you a seat, but first',
  'browser.title': 'Open this in\nChrome',
  'browser.body': 'PopcornSync needs Chrome to play 4K HDR movies and keep the two of you in sync. Your invite is part of the link, so nothing gets lost.',
  'browser.linkLabel': 'Your invite link',
  'browser.copy': 'Copy link',
  'browser.copied': 'Copied',
  'browser.hint': 'Then open Chrome on this laptop and paste it into the address bar.',
  // On a phone (not in microcopy.md)
  'phone.title': 'Open this on\nyour laptop',
  'phone.body': 'PopcornSync plays 4K HDR movies in Chrome, on a Windows or Mac laptop. Your invite is part of the link, so nothing gets lost.',
  'phone.hint': 'Send the link to yourself, then open it in Chrome on your laptop.',
  'browser.stubTitle': 'No Chrome?',
  'browser.stubBody': 'It’s free from google.com/chrome and takes a couple of minutes.',
  'browser.stubAccount': 'It works on Windows and Mac, and you don’t need a Google account.',

  // Can't play this kind of video
  'codec.eyebrow': '{name} saved you a seat, but first',
  'codec.title': 'This laptop can’t\nplay the movies yet',
  'codec.body': '{name}’s movies are in 4K HDR, and the Chrome on this laptop can’t play that kind of video. Updating Chrome fixes it most of the time. If it doesn’t, this laptop’s graphics may be too old, and another laptop will work.',
  'codec.retry': 'Check again',
  'codec.continue': 'Join anyway',
  'codec.continueHint': 'If you join anyway, you can still talk and chat with {name}. The movie won’t play here.',
  'codec.stubTitle': 'Checked',
  'codec.checkChrome': 'Chrome {version}',
  'codec.checkSound': 'Sound and microphone',
  'codec.checkVideo': '4K HDR video',
  'codec.checkFailed': 'not working', // not in microcopy.md: read out beside a failed check
  'codec.checkPassed': 'works', // not in microcopy.md
  'codec.howToUpdate': 'To update: Chrome menu, then Help, then About Google Chrome.',
  'codec.stillNo': 'Still can’t play it. Try another laptop, or join anyway for voice and chat.',

  // Room setup
  'setup.eyebrow': 'Set up your room',
  'setup.title': 'A room\nfor two',
  'setup.body': 'A private room for you and one other person. It stays the same every time, so you only do this once.',
  'setup.youLabel': 'Your name',
  'setup.themLabel': 'Who’s it for?',
  'setup.noteLabel': 'A note on the invite',
  'setup.optional': '(optional)',
  'setup.notePlaceholder': 'Popcorn’s on me. Friday at 8?',
  'setup.submit': 'Make the room',
  'setup.stubTitle': 'How it works',
  'setup.step1': '1. Make the room.',
  'setup.step2': '2. Send {name} the link.',
  'setup.step3': '3. Pick a movie on this laptop.',
  'setup.step4': '4. It plays on both, in sync.',
  'setup.stubNote': 'No account and no upload. The room lives in its link.',
  'setup.nameEmpty': 'Type a name for {name} to see.',

  // Room made
  'created.eyebrow': 'Your room is ready',
  'created.title': 'Send {name} the link',
  'created.titleNoName': 'Send the link',
  'created.linkLabel': 'Invite link',
  'created.copy': 'Copy link',
  'created.copied': 'Copied',
  'created.copyFailed': 'Couldn’t copy. Select the link and copy it.', // not in microcopy.md
  'created.linkHint': 'Send it in a private message, like a text. {name} opens it in Chrome and is in.',
  'created.keyLabel': 'Room key',
  'created.warnTitle': 'The key is the only lock on this room.',
  'created.warnBody': 'Anyone who has it can join, watch with you and read your chat. Share it only with {name}. If it ever gets out, make a new room in Settings.',
  'created.nextTitle': 'Next',
  'created.nextBody': 'Head to the lobby and pick a movie while you wait for {name}.',
  'created.next': 'To the lobby',

  // Lobby (the parts T20 shows)
  'lobby.tonight': 'Tonight’s movie',
  'lobby.notChosen': 'Not chosen yet',
  'lobby.admitOne': 'Admit one',
  'lobby.you': 'You',
  'lobby.hosting': 'Hosting. The movie plays from this laptop.',
  'lobby.hostingThem': 'Hosting tonight.',
  'lobby.here': 'Here.', // not in microcopy.md: readiness comes with the lobby
  'lobby.hereYou': 'You’re in.', // not in microcopy.md
  'lobby.notHere': 'Not here yet. This changes as soon as {name} opens the invite.',
  'themOffline.ticket': 'Not online right now.',
  'lobby.copyInvite': 'Copy invite link',
  'lobby.who': 'Who’s coming',
  'lobby.roomFull': 'This room already has two people. Close PopcornSync on the other laptop, then reload this page.', // not in microcopy.md
  'lobby.noVideo': 'The movie won’t play on this laptop. You can still talk and chat with {name}.', // not in microcopy.md
  'storage.blocked': 'This browser won’t let PopcornSync save anything, so this room is forgotten when you close or reload the page. Keep the invite link.', // not in microcopy.md

  // Connection status
  'status.away': '{name} isn’t here yet',
  'status.offlineThem': '{name} isn’t online',
  'status.connecting': 'Connecting to {name}',
  'status.connected': 'Connected to {name}',
  'status.reconnecting': 'Reconnecting to {name}',
  'status.offline': 'You’re offline',

  // Waiting too long (F5)
  'themOffline.eyebrow': 'Waiting for {name}',
  'themOffline.title': '{name} isn’t online',
  'themOffline.waited': 'Waiting for {minutes} minutes. You’ll connect by yourselves as soon as {name} opens PopcornSync.',
  'oldLink.title': '{name} says they’re online but you can’t see each other?',
  'oldLink.body': 'The link may be from an old room. Ask {name} to copy the invite link from Settings and send it again.',
  'oldLink.paste': 'Paste a new link',
  'oldLink.label': 'New invite link', // not in microcopy.md
  'oldLink.same': 'That’s the link to the room you’re already in. Ask {name} for the newest one.', // not in microcopy.md

  // Another tab (F6)
  'tabs.eyebrow': 'One tab at a time',
  'tabs.title': 'PopcornSync is open\nin another tab',
  'tabs.body': 'Only one tab can talk to {name} at once. Switch to the other tab, or use this one instead and the other one stops.',
  'tabs.use': 'Use this tab',

  // New room (E7)
  'settings.newRoomBtn': 'Make a new room',
  'confirm.newRoom.title': 'Make a new room?',
  'confirm.newRoom.body': '{name}’s link stops working right away, and they’ll be disconnected if they’re here. You’ll get a new link to send them. Your chat history stays.',
  'confirm.newRoom.cancel': 'Keep this room',
  'confirm.newRoom.ok': 'Make a new room',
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
