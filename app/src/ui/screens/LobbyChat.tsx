// The chat box (T or Enter) and the pop-ups, in the lobby and over the movie. The history is a panel.
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { MAX_CHAT_CHARS, textLength } from '../../chat/messages.ts';
import { PopupLane, type Popup } from '../../chat/popups.ts';
import type { ChatSession } from '../../chat/session.ts';
import { realClock } from '../../net/channel.ts';
import { t } from '../strings.ts';
import { Icon } from '../icons.tsx';
import type { Seat } from '../night/messages.ts';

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
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (chat.send(text)) {
      setText('');
      lane.current?.hold(false);
    }
  };

  return (
    <div className={watching ? 'layer-chat' : 'lobby-chat'}>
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
      {chat.peerTyping && !historyOpen && <p className="chat-input__hint" role="status">{t('chat.typing', { name })}</p>}
      {open && (
        <form onSubmit={send}>
          <div className="chat-input">
            <input ref={input} value={text} aria-label={t('chat.label', { name })} placeholder={t('chat.placeholder', { name })} autoComplete="off"
              onChange={(e) => { setText(e.target.value); chat.typingInput(e.target.value); }}
              onKeyDown={(e) => { if (e.key === 'Escape') { e.preventDefault(); close(); } }} />
            {watching
              ? <button className="icon-btn chat-send" disabled={long} aria-label={t('chat.send')}><Icon name="send" /></button>
              : <button className="btn btn--primary btn--sm" disabled={long}>{t('chat.send')}</button>}
          </div>
          <p className="chat-input__hint">{long ? t('chat.tooLong') : t(watching ? 'chat.hintWatching' : 'chat.hint')}</p>
        </form>
      )}
    </div>
  );
}
