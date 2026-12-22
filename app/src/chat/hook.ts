// window.popcornChat: the chat stats hook for checks from a script (T17).
//
//   popcornChat.ready()     resolves when history has loaded.
//   popcornChat.send(text)  send a message; its id, or null if refused (empty, too long, not loaded).
//   popcornChat.messages()  all messages in order: { id, mine, from, seq, ts, at, text, delivered }.
//   popcornChat.stats()     sent, acked, resent, duplicates, rejected, pending, count, linked,
//                           peerTyping, storageFailed.
//   popcornChat.deleteAll() delete for both, without the confirm step.
import type { ChatSession, ChatStats } from './session.ts';
import type { StoredMessage } from './store.ts';

export interface ChatHook {
  ready(): Promise<void>;
  send(text: string): string | null;
  messages(): (StoredMessage & { mine: boolean })[];
  stats(): ChatStats & { linked: boolean; peerTyping: boolean; storageFailed: boolean };
  deleteAll(): void;
}

declare global {
  interface Window {
    popcornChat?: ChatHook;
  }
}

/** Installs window.popcornChat for this session; returns the uninstall. */
export function installChatHook(session: ChatSession): () => void {
  const hook: ChatHook = {
    ready: () => session.ready,
    send: (text) => session.send(text)?.id ?? null,
    messages: () => session.messages().map((m) => ({ ...m, mine: session.isMine(m) })),
    stats: () => ({ ...session.stats(), linked: session.linked, peerTyping: session.peerTyping, storageFailed: session.storageFailed }),
    deleteAll: () => session.deleteAll(),
  };
  if (typeof window !== 'undefined') window.popcornChat = hook;
  return () => {
    if (typeof window !== 'undefined' && window.popcornChat === hook) delete window.popcornChat;
  };
}
