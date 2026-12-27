// E1 and E2: the chat history, with the same chat as the pop-ups at the bottom.
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { MAX_CHAT_CHARS, textLength } from '../../chat/messages.ts';
import type { ChatSession } from '../../chat/session.ts';
import type { StoredMessage } from '../../chat/store.ts';
import { formatTime } from '../../sync/notes.ts';
import { useEmojis } from '../emojiLine.tsx';
import { t } from '../strings.ts';
import { usePanels } from './context.ts';
import { groupByDay } from './history.ts';
import { PanelIcon } from './icons.tsx';

/** Renders again on every change of the chat. */
export function useChat(chat: ChatSession | null): void {
  const [, setVersion] = useState(0);
  useEffect(() => {
    if (!chat) return;
    const bump = () => setVersion((v) => v + 1);
    const offs = [chat.events.on('change', bump), chat.events.on('popup', bump), chat.events.on('cleared', bump)];
    bump();
    return () => offs.forEach((off) => off());
  }, [chat]);
}

const NONE: readonly StoredMessage[] = [];

export function History() {
  const { night, name, record } = usePanels();
  const chat = night?.chat ?? null;
  useChat(chat);
  const [text, setText] = useState('');
  const [deletedByThem, setDeletedByThem] = useState(false);
  const list = useRef<HTMLDivElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const emojis = useEmojis(input, text, (next) => { setText(next); chat?.typingInput(next); });
  const atEnd = useRef(true);
  const messages = chat?.messages() ?? NONE;
  // The same array until the messages change: typing must not sort a long history again.
  const days = useMemo(() => groupByDay(messages, Date.now()), [messages]);
  const last = messages.at(-1)?.id;

  useEffect(() => chat?.events.on('cleared', ({ byPeer }) => setDeletedByThem(byPeer)), [chat]);
  // New messages come into view, unless the person has scrolled back to read.
  useLayoutEffect(() => {
    if (atEnd.current) list.current!.scrollTop = list.current!.scrollHeight;
  }, [last]);
  useEffect(() => () => chat?.typingStop(), [chat]);

  const long = textLength(text) > MAX_CHAT_CHARS;
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (!chat?.send(text)) return;
    setText('');
    atEnd.current = true;
  };
  const other = record.role === 'maker' ? 'b' : 'a';

  return (
    <>
      <div ref={list} className={messages.length ? 'panel__body' : 'panel__body panel__body--empty'}
        onScroll={(e) => { const el = e.currentTarget; atEnd.current = el.scrollHeight - el.scrollTop - el.clientHeight < 40; }}
        // Scrolls by keyboard too.
        tabIndex={messages.length ? 0 : -1}>
        {messages.length === 0 ? (
          <div className="empty">
            <span className="panel__quiet"><PanelIcon name="chat" size="lg" /></span>
            <h3 className="empty__title mq">{t('history.emptyTitle')}</h3>
            <p className="empty__body">{t('history.emptyBody', { name })}</p>
          </div>
        ) : (
          <ol className="msgs" aria-label={t('history.messages')}>
            {days.map((g) => [
              <li key={g.key} className="msg-day">{g.movie ? t('history.day', { weekday: g.day, movie: g.movie }) : g.day}</li>,
              ...g.messages.map((m) => {
                const mine = chat!.isMine(m);
                const waiting = mine && !m.delivered && !chat!.linked;
                return (
                  <li key={m.id} className="msg">
                    <span className={`msg__who msg__who--${mine ? (other === 'a' ? 'b' : 'a') : other}`}>{mine ? t('lobby.you') : name || t('history.them')}</span>
                    <p className="msg__text" dir="auto">{m.text}</p>
                    {(m.at !== null || waiting) && <span className="msg__time">{[m.at !== null && t('history.at', { time: formatTime(m.at) }), waiting && t('chat.notSent')].filter(Boolean).join(' · ')}</span>}
                  </li>
                );
              }),
            ])}
          </ol>
        )}
        {chat && chat.hiddenCount() > 0 && <p className="fine">{t('history.hidden')}</p>}
      </div>
      <footer className="panel__footer">
        {deletedByThem && <p className="fine" role="status">{t('note.chatDeleted', { name })}</p>}
        {chat?.peerTyping && <p className="fine" role="status">{t('chat.typing', { name })}</p>}
        {chat?.storageFailed && <p className="fine" role="alert">{t('history.notSaved')}</p>}
        {emojis.line}
        <form className="chat-input" onSubmit={send}>
          <input ref={input} {...emojis.field} value={text} aria-label={t('chat.label', { name })} placeholder={t('chat.placeholder', { name })} autoComplete="off" data-history-input=""
            onKeyDown={emojis.keyDown} />
          <button className="icon-btn panel__send" aria-label={t('chat.send')} disabled={long || !text.trim()}><PanelIcon name="send" /></button>
        </form>
        {long && <p className="fine" role="alert">{t('chat.tooLong')}</p>}
        <p className="fine panel__private"><PanelIcon name="lock" size="sm" />{t('history.saved')}</p>
      </footer>
    </>
  );
}
