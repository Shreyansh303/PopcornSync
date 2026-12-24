// Where chat history lives: IndexedDB on each laptop, behind a small interface.
import { roomKey, type LockManagerLike } from '../net/tabs.ts';
import type { Role } from '../net/protocol.ts';
import type { ChatMessage, Cleared } from './messages.ts';

export interface StoredMessage extends ChatMessage {
  /** False while the other side has not acknowledged one of this side's messages. */
  delivered: boolean;
  /** Carried from an earlier room: the chat identity it was with. Never sent to anyone else. Not on the wire. */
  with?: string;
}

export interface ChatMeta {
  /** This side's chat identity in this room. */
  self: string;
  /** The last sequence number used. */
  seq: number;
  lastTs: number;
  cleared: Cleared;
  /** The other side's identity, once known. */
  peer: string | null;
  /** What this side seals its own messages with (seal.ts). Never sent. Missing in histories from before there was one. */
  secret?: string;
}

export interface ChatStore {
  load(): Promise<{ messages: StoredMessage[]; meta: ChatMeta | null }>;
  put(messages: StoredMessage[]): Promise<void>;
  remove(ids: string[]): Promise<void>;
  setMeta(meta: ChatMeta): Promise<void>;
  close(): void;
}

/** In memory: the tests' fake, and what chat falls back to without IndexedDB. */
export class MemoryChatStore implements ChatStore {
  readonly messages = new Map<string, StoredMessage>();
  meta: ChatMeta | null = null;
  /** Tests: make every write fail, as a full disk does. */
  full = false;

  async load() {
    return { messages: [...this.messages.values()].map((m) => ({ ...m })), meta: this.meta && structuredClone(this.meta) };
  }
  async put(messages: StoredMessage[]) {
    this.check();
    for (const m of messages) this.messages.set(m.id, { ...m });
  }
  async remove(ids: string[]) {
    this.check();
    for (const id of ids) this.messages.delete(id);
  }
  async setMeta(meta: ChatMeta) {
    this.check();
    this.meta = structuredClone(meta);
  }
  close() {}
  private check() {
    if (this.full) throw new Error('QuotaExceededError');
  }
}

export const CHAT_DB_PREFIX = 'popcornsync-chat-';

/**
 * One database per room, whoever hosts: the history stays when the two swap roles. `apart` splits it by
 * role, only for testing with both people in one browser. No room name or passphrase in it.
 */
export async function chatDbName(room: string, passphrase: string, apart?: Role): Promise<string> {
  return `${CHAT_DB_PREFIX}${await roomKey(`chat\u0000${room}`, passphrase)}${apart ? `-${apart}` : ''}`;
}

/**
 * Opens a history that only one tab may have open: waits for the lock (another tab of this browser may hold
 * the room), and lets it go on close. Two tabs with one history would write over each other's delete mark
 * and sequence numbers. Without Web Locks it just opens.
 */
export function openLocked(locks: LockManagerLike | null, name: string, open: () => Promise<ChatStore>): Promise<ChatStore> {
  if (!locks) return open();
  return new Promise((resolve, reject) => {
    locks
      .request(`${name}.lock`, {}, async () => {
        const store = await open();
        await new Promise<void>((release) => {
          const close = store.close.bind(store);
          store.close = () => {
            close();
            release();
          };
          resolve(store);
        });
      })
      .catch(reject);
  });
}

/** An open that has not settled by then is given up (chat then works in memory). */
const OPEN_TIMEOUT_MS = 5000;

const done = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = tx.onabort = () => reject(tx.error ?? new Error('IndexedDB transaction failed'));
  });

/** Rejects when IndexedDB is missing or will not open. */
export async function openIndexedDbStore(name: string): Promise<ChatStore> {
  const db = await new Promise<IDBDatabase>((resolve, reject) => {
    const open = indexedDB.open(name, 1);
    open.onupgradeneeded = () => {
      open.result.createObjectStore('messages', { keyPath: 'id' });
      open.result.createObjectStore('meta');
    };
    let late = false;
    const timer = setTimeout(() => {
      late = true;
      reject(new Error('IndexedDB did not open in time'));
    }, OPEN_TIMEOUT_MS);
    open.onsuccess = () => {
      clearTimeout(timer);
      if (late) open.result.close();
      else resolve(open.result);
    };
    open.onerror = () => {
      clearTimeout(timer);
      reject(open.error ?? new Error('IndexedDB did not open'));
    };
  });
  db.onversionchange = () => db.close();
  const write = async (store: 'messages' | 'meta', fn: (s: IDBObjectStore) => void) => {
    const tx = db.transaction(store, 'readwrite');
    const finished = done(tx);
    fn(tx.objectStore(store));
    await finished;
  };
  return {
    async load() {
      const tx = db.transaction(['messages', 'meta'], 'readonly');
      const messages = tx.objectStore('messages').getAll();
      const meta = tx.objectStore('meta').get('meta');
      await done(tx);
      return { messages: messages.result as StoredMessage[], meta: (meta.result as ChatMeta | undefined) ?? null };
    },
    put: (messages) => write('messages', (s) => messages.forEach((m) => s.put(m))),
    remove: (ids) => write('messages', (s) => ids.forEach((id) => s.delete(id))),
    setMeta: (meta) => write('meta', (s) => s.put(meta, 'meta')),
    close: () => db.close(),
  };
}
