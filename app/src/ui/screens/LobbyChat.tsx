// The chat box (T or Enter) and the pop-ups: tickets in the lobby, plain lines beside the movie (in the
// black bar under it when there is one: .layer-chat in ui.css). The history is a panel.
import { useEffect, useLayoutEffect, useRef, useState, type FocusEvent, type FormEvent } from 'react';
import { MAX_CHAT_CHARS, textLength } from '../../chat/messages.ts';
import { POPUP_MAX, PopupLane, type Popup } from '../../chat/popups.ts';
import type { ChatSession } from '../../chat/session.ts';
import { realClock } from '../../net/channel.ts';
import { Big } from '../parts.tsx';
import { useEmojis } from '../emojiLine.tsx';
import { t } from '../strings.ts';
import { Icon } from '../icons.tsx';
import type { Seat } from '../night/messages.ts';

/** The box over the movie closes after this long without typing: empty (also just after sending), or with a draft. */
const EMPTY_CLOSE_MS = 5000;
const DRAFT_CLOSE_MS = 20_000;
/** With the box open, the last messages are back, if they are of this conversation. */
const RECENT_MS = 30 * 60_000;

/** A small ticket in the person's colour, the only mark a line has. */
const Stub = () => (
  <svg className="chat-line__stub" viewBox="0 0 20 13" aria-hidden="true">
    <path d="M1.500 0h17a1.500 1.500 0 0 1 1.500 1.500v2.700a2.300 2.300 0 0 0 0 4.600v2.700a1.500 1.500 0 0 1-1.500 1.500h-17A1.500 1.500 0 0 1 0 11.500V8.800a2.300 2.300 0 0 0 0-4.600V1.500A1.500 1.500 0 0 1 1.500 0z" />
    <line x1="13" y1="1.500" x2="13" y2="12" />
  </svg>
);

export function LobbyChat({ chat, seat, name, open, onClose, watching, onPlay, onActive, historyOpen }: { chat: ChatSession; seat: Seat; name: string; open: boolean; onClose: () => void; watching?: boolean; /** Space in the empty box over the movie. */ onPlay?: () => void; /** Whether there is anything of the chat on the screen. */ onActive?: (active: boolean) => void; /** It says who is typing itself. */ historyOpen?: boolean }) {
  const [popups, setPopups] = useState<Popup[]>([]);
  const [text, setText] = useState('');
  const [, setVersion] = useState(0);
  const lane = useRef<PopupLane | null>(null);
  const input = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const l = new PopupLane(realClock, setPopups);
    lane.current = l;
    const offs = [
      chat.events.on('popup', (m) => l.add(m.id, m.text, !chat.isMine(m))),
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
  // Over the movie the box goes by itself once nobody writes in it. What was typed is there the next time.
  const leave = useRef(close);
  leave.current = close;
  useEffect(() => {
    if (!open || !watching) return;
    const timer = window.setTimeout(() => leave.current(), text.trim() ? DRAFT_CLOSE_MS : EMPTY_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, watching, text]);
  const long = textLength(text) > MAX_CHAT_CHARS;
  const now = Date.now();
  const recent = watching && open ? chat.messages().slice(-POPUP_MAX).filter((m) => now - m.ts < RECENT_MS).map((m): Popup => ({ id: m.id, fading: false })) : [];
  const shown = recent.length ? recent : popups;
  const typing = chat.peerTyping && !historyOpen;
  const active = open || typing || shown.length > 0;
  useLayoutEffect(() => onActive?.(active), [active, onActive]);
  // How tall it stands, for the subtitles: they keep above it in the black bar. Only what shows counts:
  // a message that does not fit is wrapped out of sight, beside the lane.
  const layer = useRef<HTMLDivElement>(null);
  const tell = useRef(() => {
    const el = layer.current;
    const lines = el?.querySelector('.chat-lane');
    const stage = el?.closest<HTMLElement>('.player__stage');
    if (!el || !lines || !stage) return;
    const right = lines.getBoundingClientRect().right;
    const tops = [...lines.children, ...el.querySelectorAll(':scope > form, :scope > .emoji-line')].map((x) => x.getBoundingClientRect()).filter((r) => r.width > 0 && r.left < right - 1).map((r) => r.top);
    stage.style.setProperty('--chat-h', `${tops.length ? Math.ceil(el.getBoundingClientRect().bottom - Math.min(...tops)) : 0}px`);
  }).current;
  useLayoutEffect(tell);
  useLayoutEffect(() => {
    if (!layer.current) return;
    const watch = new ResizeObserver(tell);
    watch.observe(layer.current);
    return () => watch.disconnect();
  }, [watching, tell]);
  const emojis = useEmojis(input, text, (next) => { setText(next); chat.typingInput(next); });
  const field = (
    <input ref={input} {...emojis.field} value={text} aria-label={t('chat.label', { name })} placeholder={t('chat.placeholder', { name })} autoComplete="off"
      onKeyDown={(e) => {
        if (emojis.keyDown(e)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          close();
        } else if (watching && e.key === ' ' && !text && !e.nativeEvent.isComposing) {
          // No message begins with a space: it plays or pauses, as ever.
          e.preventDefault();
          if (e.repeat) return;
          close();
          onPlay?.();
        }
      }} />
  );
  const send = (e: FormEvent) => {
    e.preventDefault();
    if (chat.send(text)) {
      setText('');
      lane.current?.hold(false);
    } else if (watching && !text.trim()) close();
  };

  /** A click on the movie: done with an empty box. */
  const left = (e: FocusEvent) => {
    const to = e.relatedTarget as HTMLElement | null;
    if (!text.trim() && document.hasFocus() && (!to || to.classList.contains('player'))) close();
  };

  if (watching) {
    const lines = shown.flatMap((p) => {
      const m = chat.message(p.id);
      return m ? [{ p, m, mine: chat.isMine(m) }] : [];
    });
    const waiting = !chat.linked && lines.some(({ m, mine }) => mine && !m.delivered);
    return (
      <div ref={layer} className={open ? 'layer-chat is-writing' : 'layer-chat'}>
        {/* Newest first, drawn from the bottom up: the ones that no longer fit are left out whole. The
            pointer does nothing here: in full screen it rests anywhere, and would keep a message for good. */}
        <div className="chat-lane" aria-live="polite">
          {open && long && <p className="chat-line chat-line--say is-problem">{t('chat.tooLong')}</p>}
          {waiting && <p className="chat-line chat-line--say">{t('chat.notSent')}</p>}
          {typing && <p className={`chat-line chat-line--say chat-line--${seat === 'maker' ? 'b' : 'a'}`}><Stub />{t('chat.typing', { name })}</p>}
          {lines.reverse().map(({ p, m, mine }) => (
            <p key={p.id} className={`chat-line chat-line--${(seat === 'maker') === mine ? 'a' : 'b'}`} style={{ opacity: p.fading ? 0 : 1 }}>
              <Stub />
              <span className="chat-line__who">{mine ? t('lobby.you') : name || t('name.unknown')}</span>{' '}
              <span className="chat-line__text" dir="auto">{m.text}</span>
            </p>
          ))}
        </div>
        {open && emojis.line}
        {open && (
          <form onSubmit={send} onBlur={left} className={`chat-write chat-line--${seat === 'maker' ? 'a' : 'b'}`}>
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
      <div className="chat-lane" aria-live="polite" onMouseMove={() => lane.current?.hold(true)} onMouseLeave={() => lane.current?.hold(false)}>
        {popups.map((p) => {
          const m = chat.message(p.id);
          if (!m) return null;
          const mine = chat.isMine(m);
          const author = mine ? seat : seat === 'maker' ? 'joiner' : 'maker';
          return (
            <p key={p.id} className={`bubble bubble--${author === 'maker' ? 'a' : 'b'}`} style={{ opacity: p.fading ? 0 : 1 }}>
              <span className="bubble__who">{mine ? t('lobby.you') : name || t('name.unknown')}</span>
              <span className="bubble__text" dir="auto">{m.text}</span>
              {mine && !m.delivered && !chat.linked && <em className="bubble__who">{t('chat.notSent')}</em>}
            </p>
          );
        })}
      </div>
      {typing && <p className="chat-input__hint" role="status">{t('chat.typing', { name })}</p>}
      {open && emojis.line}
      {open && (
        <form onSubmit={send}>
          <div className="chat-input">
            {field}
            <button className="btn btn--primary btn--sm" disabled={long}><Big>{t('chat.send')}</Big></button>
          </div>
          <p className="chat-input__hint">{t(long ? 'chat.tooLong' : 'chat.hint')}</p>
        </form>
      )}
    </div>
  );
}
