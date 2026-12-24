// The chat history after "Get a new link", which makes a new room in the place of one. A history is stored under its room's name and passphrase,
// so the new room starts empty unless it is moved over. The laptop that makes the room moves its own.
// The other one moves theirs only when the new link proves that its maker had the room saved here: a
// hash of that room's key and the new one. Messages moved are marked with the person they were with,
// and are never sent to anyone else (chat/session.ts).
import { chatDbName, openIndexedDbStore, type ChatStore } from '../../chat/store.ts';
import type { Cleared } from '../../chat/messages.ts';
import { isDeleted, MAX_AUTHORS } from '../../chat/messages.ts';
import { deriveRoom } from '../key.ts';
import type { InviteLink } from '../link.ts';
import { loadRecord, MAX_PAST, pageStore, type RoomRecord } from '../record.ts';

export async function carryProof(oldKey: string, newKey: string): Promise<string> {
  const bytes = new TextEncoder().encode(`popcornsync-carry\u0000${oldKey}\u0000${newKey}`);
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)).subarray(0, 16);
  return [...hash].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The rooms before a new one made while `saved` was this laptop's room: what its record remembers. */
export async function madeFrom(saved: RoomRecord | null, key: string): Promise<Pick<RoomRecord, 'past' | 'proofs'>> {
  if (!saved) return {};
  const past = [saved.key, ...(saved.past ?? [])].slice(0, MAX_PAST);
  return { past, proofs: await Promise.all(past.map((old) => carryProof(old, key))) };
}

/**
 * Joining by `link` while `saved` is this laptop's room: the earlier rooms whose history comes along.
 * None unless the link proves that whoever made it had the saved room, or the one the saved room was made
 * from: both may have made a new room at the same time.
 */
export async function carriedFrom(saved: RoomRecord | null, link: InviteLink): Promise<string[]> {
  if (!saved || !link.key || saved.key === link.key || !link.from) return [];
  const known = [saved.key, ...(saved.role === 'maker' && saved.past ? [saved.past[0]!] : [])];
  const proofs = await Promise.all(known.map((key) => carryProof(key, link.key!)));
  if (!proofs.some((p) => link.from!.includes(p))) return [];
  return [saved.key, ...(saved.past ?? [])].slice(0, MAX_PAST);
}

/**
 * The saved room that `link` is a new link to (see carriedFrom), and the rooms whose history comes along.
 * Null when it is just another room, which goes beside the ones this laptop has.
 */
export async function renewedBy(rooms: readonly RoomRecord[], link: InviteLink): Promise<{ room: RoomRecord; past: string[] } | null> {
  for (const room of rooms) {
    const past = await carriedFrom(room, link);
    if (past.length) return { room, past };
  }
  return null;
}

/** Deletes the chat history of a room this laptop is not in. */
export async function dropHistory(key: string): Promise<void> {
  const room = await deriveRoom(key);
  indexedDB.deleteDatabase(await chatDbName(room.roomName, room.passphrase));
}

function mergeCleared(a: Cleared, b: Cleared | undefined): Cleared {
  if (!b) return a;
  const upto = { ...a.upto };
  for (const [author, n] of Object.entries(b.upto)) {
    if (upto[author] !== undefined || Object.keys(upto).length < MAX_AUTHORS) upto[author] = Math.max(upto[author] ?? 0, n);
  }
  return { at: Math.max(a.at, b.at), upto };
}

/**
 * Copies a room's history into another room's. Can be run again after being cut off anywhere: the
 * identity goes first, so that what follows is this side's own. True when everything is there and the
 * old one may be deleted; false when the new room already has a history of its own.
 */
export async function carryHistory(from: ChatStore, to: ChatStore): Promise<boolean> {
  const source = await from.load();
  const old = source.meta;
  if (!old) return source.messages.length === 0;
  const target = await to.load();
  const now = target.meta;
  if (now && now.self !== old.self && target.messages.length > 0) return false;
  const cleared = mergeCleared(old.cleared, now?.cleared);
  await to.setMeta({
    self: old.self,
    seq: Math.max(old.seq, now?.seq ?? 0),
    lastTs: Math.max(old.lastTs, now?.lastTs ?? 0),
    cleared,
    peer: now?.peer ?? old.peer,
    secret: old.secret ?? now?.secret,
  });
  const have = new Set(target.messages.map((m) => m.id));
  const add = source.messages
    .filter((m) => !have.has(m.id) && !isDeleted(m, cleared))
    .map((m) => {
      const peer = m.with ?? old.peer;
      return peer ? { ...m, with: peer } : { ...m };
    });
  if (add.length) await to.put(add);
  return true;
}

/** startBrowserChat's `prepare` for a room: moves in the history of the rooms it replaced. */
export function carryInto(roomName: string): (to: ChatStore) => Promise<void> {
  return async (to) => {
    const record = loadRecord(pageStore());
    if (!record?.past || (await deriveRoom(record.key)).roomName !== roomName) return;
    // Only what is there: opening a database makes it.
    const there = new Set((await indexedDB.databases()).map((d) => d.name));
    for (const key of record.past) {
      const room = await deriveRoom(key);
      const name = await chatDbName(room.roomName, room.passphrase);
      if (!there.has(name)) continue;
      const from = await openIndexedDbStore(name);
      try {
        // Moved, not copied: "delete the chat history" must leave none behind.
        if (await carryHistory(from, to)) indexedDB.deleteDatabase(name);
      } finally {
        from.close();
      }
    }
  };
}
