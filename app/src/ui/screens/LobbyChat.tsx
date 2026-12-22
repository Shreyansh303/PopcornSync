// The chat box (T or Enter) and the pop-ups: tickets in the lobby, plain lines beside the movie (in the
// black bar under it when there is one: .layer-chat in ui.css). The history is a panel.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_CHAT_CHARS, textLength } from '../../chat/messages.ts';
import { PopupLane, type Popup } from '../../chat/popups.ts';
import type { ChatSession } from '../../chat/session.ts';
import { realClock } from '../../net/channel.ts';
import { t } from '../strings.ts';
import { Icon } from '../icons.tsx';
import type { Seat } from '../night/messages.ts';

/** A small ticket in the person's colour, the only mark a line has. */
const Stub = () => (
  <svg className="chat-line__stub" viewBox="0 0 20 13" aria-hidden="true">
    <path d="M1.500 0h17a1.500 1.500 0 0 1 1.500 1.500v2.700a2.300 2.300 0 0 0 0 4.600v2.700a1.500 1.500 0 0 1-1.500 1.500h-17A1.500 1.500 0 0 1 0 11.500V8.800a2.300 2.300 0 0 0 0-4.600V1.500A1.500 1.500 0 0 1 1.500 0z" />
    <line x1="13" y1="1.500" x2="13" y2="12" />
  </svg>
);

export function LobbyChat({ chat, seat, name, open, onClose, watching, historyOpen }: { chat: ChatSession; seat: Seat; name: string; open: boolean; onClose: () => void; watching?: boolean; /** It says who is typing itself. */ historyOpen?: boolean }) {
  const [popups, setPopups] = useState<Popup[]>([]);
  const [text, setText] = useState('');
  const [, setVersion] = useState(0);
  const lane = useRef<PopupLane | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const l = new PopupLane(realClock, setPopups);
    lane.current = l;
    const offs = [
      chat.events.on('popup', (m) => l.add(m.id, m.text)),
      chat.events.on('change', () => setVersion((v) => v + 1)),
      chat.events.on('cleared', () => l.retain((id) => Boolean(chat.message(id)))),
    ];
    return () => {
      offs.forEach((off) => off());
      l.dispose();
      setPopups([]);
    };
  }, [chat]);

  useEffect(() => {
    if (open) input.current?.focus();
  }, [open]);

  const close = () => {
    chat.typingStop();
    onClose();
  };
  const long = textLength(text) > MAX_CHAT_CHARS;
  const field = (
    <input ref={input} value={text} aria-label={t('chat.label', { name })} placeholder={t('chat.placeholder', { name })} autoComplete="off"
      onChange={(e) => { setText(e.target.value); chat.typingInput(e.target.value); }}
      onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }} />
  );
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (chat.send(text)) {
      setText('');
      lane.current?.hold(false);
    }
  };

  const hint = long ? t('chat.tooLong') : t(watching ? 'chat.hintWatching' : 'chat.hint');
  const typing = chat.peerTyping && !historyOpen && <p className="chat-input__hint" role="status">{t('chat.typing', { name })}</p>;

  if (watching) {
    const lines = popups.flatMap((p) => {
      const m = chat.message(p.id);
      return m ? [{ p, m, mine: chat.isMine(m) }] : [];
    });
    const waiting = !chat.linked && lines.some(({ m, mine }) => mine && !m.delivered);
    return (
      <div className={open ? 'layer-chat is-writing' : 'layer-chat'}>
        {/* Newest first, drawn from the bottom up: the ones that no longer fit are left out whole. */}
        <div className="chat-lane" aria-live="polite" onMouseEnter={() => lane.current?.hold(true)} onMouseLeave={() => lane.current?.hold(false)}>
          {lines.reverse().map(({ p, m, mine }) => (
            <p key={p.id} className={`chat-line chat-line--${(seat === 'maker') === mine ? 'a' : 'b'}`} style={{ opacity: p.fading ? 0 : 1 }}>
              <Stub />
              <span className="chat-line__who">{mine ? t('lobby.you') : name || t('invite.stubTitle')}</span>{' '}
              <span className="chat-line__text" dir="auto">{m.text}</span>
            </p>
          ))}
        </div>
        <div className="chat-status">
          {typing}
          {waiting && <p className="chat-input__hint">{t('chat.notSent')}</p>}
          {open && <p className={long ? 'chat-input__hint is-problem' : 'chat-input__hint chat-input__keys'}>{hint}</p>}
        </div>
        {open && (
          <form onSubmit={send} className={`chat-write chat-line--${seat === 'maker' ? 'a' : 'b'}`}>
            <Stub />
            <span className="chat-line__who">{t('lobby.you')}</span>
            {field}
            <button className="icon-btn chat-send" disabled={long} aria-label={t('chat.send')}><Icon name="send" /></button>
          </form>
        )}
      </div>
    );
  }

  return (
    <div className="lobby-chat">
      <div className="chat-lane" aria-live="polite" onMouseEnter={() => lane.current?.hold(true)} onMouseLeave={() => lane.current?.hold(false)}>
        {popups.map((p) => {
          const m = chat.message(p.id);
          if (!m) return null;
          const mine = chat.isMine(m);
          const author = mine ? seat : seat === 'maker' ? 'joiner' : 'maker';
          return (
            <p key={p.id} className={`bubble bubble--${author === 'maker' ? 'a' : 'b'}`} style={{ opacity: p.fading ? 0 : 1 }}>
              <span className="bubble__who">{mine ? t('lobby.you') : name || t('invite.stubTitle')}</span>
              <span className="bubble__text" dir="auto">{m.text}</span>
              {mine && !m.delivered && !chat.linked && <em className="bubble__who">{t('chat.notSent')}</em>}
            </p>
          );
        })}
      </div>
      {typing}
      {open && (
        <form onSubmit={send}>
          <div className="chat-input">
            {field}
            <button className="btn btn--primary btn--sm" disabled={long}>{t('chat.send')}</button>
          </div>
          <p className="chat-input__hint">{hint}</p>
        </form>
      )}
    </div>
  );
}
