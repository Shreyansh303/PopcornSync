// Chat: text messages beside the movie. See app/README.md, "Chat".
import type { ExtensionValidator } from '../net/protocol.ts';
import { CHAT_EXTENSIONS } from './messages.ts';
import { ChatSession, type ChatSessionOptions } from './session.ts';
import type { LockManagerLike } from '../net/tabs.ts';
import { chatDbName, openIndexedDbStore, openLocked, type ChatStore } from './store.ts';
import type { Role } from '../net/protocol.ts';

export { CHAT_EXTENSIONS, cleanText, MAX_CHAT_CHARS, textLength } from './messages.ts';
export type { ChatMessage } from './messages.ts';
export { ChatSession } from './session.ts';
export type { ChatStats } from './session.ts';
export type { StoredMessage } from './store.ts';
export { PopupLane, type Popup } from './popups.ts';
export { chatKeyAction } from './keys.ts';
export { installChatHook } from './hook.ts';

/** Other extension maps plus the chat message, for RoomOptions.extensions. */
export function withChat(other: ReadonlyMap<string, ExtensionValidator>): ReadonlyMap<string, ExtensionValidator> {
  return new Map([...other, ...CHAT_EXTENSIONS]);
}

/**
 * A ChatSession with this room's history in IndexedDB. The passphrase only goes into the database name's
 * hash. `apart`: see chatDbName.
 */
export function startBrowserChat(
  opts: Omit<ChatSessionOptions, 'store'> & {
    roomName: string;
    passphrase: string;
    apart?: Role;
    /** Runs on the history, under its lock, before the session reads it. If it rejects, chat keeps to memory. */
    prepare?: (store: ChatStore) => Promise<void>;
  },
): ChatSession {
  const { roomName, passphrase, apart, prepare, ...rest } = opts;
  const locks = (globalThis.navigator as (Navigator & { locks?: LockManagerLike }) | undefined)?.locks ?? null;
  const store = chatDbName(roomName, passphrase, apart)
    .then((db) => openLocked(locks, db, () => openIndexedDbStore(db)))
    .then(async (s) => {
      try {
        await prepare?.(s);
      } catch (e) {
        s.close();
        throw e;
      }
      return s;
    });
  return new ChatSession({ ...rest, store });
}
