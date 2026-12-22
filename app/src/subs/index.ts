// Subtitles: an .srt file shared by both, shown over each side's own picture. See app/README.md,
// "Subtitles".
import type { ExtensionValidator } from '../net/protocol.ts';
import { SUBS_EXTENSIONS } from './messages.ts';

export { SubsSession } from './session.ts';
export type { SubsNote, SubsView } from './session.ts';
export { movieKey } from './files.ts';

/** Other extension maps plus the subtitle message, for RoomOptions.extensions. */
export function withSubs(other: ReadonlyMap<string, ExtensionValidator>): ReadonlyMap<string, ExtensionValidator> {
  return new Map([...other, ...SUBS_EXTENSIONS]);
}
