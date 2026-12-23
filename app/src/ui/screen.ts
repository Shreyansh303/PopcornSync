// Which screen shows. Pure, so every combination is unit tested.

import type { InviteLink } from './link.ts';
import type { RoomRecord } from './record.ts';

export type ScreenId =
  | 'browser' // A4
  | 'key' // A3
  | 'checking' // while the video check runs
  | 'codec' // A5
  | 'invite' // A1/A2
  | 'home' // the rooms of this laptop
  | 'setup' // B1
  | 'created' // B2
  | 'elsewhere' // F6
  | 'lobby';

export interface ScreenInput {
  /** False in Safari and Firefox. */
  browserOk: boolean;
  saved: RoomRecord | null;
  link: InviteLink | null;
  /** Can this laptop play ordinary video; null while checking. */
  playable: boolean | null;
  joinAnyway: boolean;
  /** This laptop has rooms. */
  rooms: boolean;
  /** This tab went into its room: a reload goes back there, and not to the list. */
  inside: boolean;
  /** The link is into another room this laptop has: it opens without asking. */
  known: boolean;
  /** A room was just made and its link is being shown. */
  created: boolean;
  /** The room is open in another tab. */
  elsewhere: boolean;
}

export function decideScreen(s: ScreenInput): ScreenId {
  if (!s.browserOk) return 'browser';
  if (s.link && !s.link.key) return 'key';
  if (s.link && s.link.key !== s.saved?.key) {
    if (s.known) return 'checking'; // nothing to see: the room is about to open
    if (s.playable === null) return 'checking';
    return s.playable || s.joinAnyway ? 'invite' : 'codec';
  }
  if (!s.link && s.rooms && !(s.saved && s.inside)) return 'home';
  if (!s.saved) return 'setup';
  if (s.elsewhere) return 'elsewhere';
  return s.created ? 'created' : 'lobby';
}
