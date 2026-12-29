// The chat box (T or Enter) and the pop-ups: tickets in the lobby, plain lines beside the movie (in the
// black bar under it when there is one: .layer-chat in ui.css). The history is a panel.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type FocusEvent, type FormEvent } from 'react';
import { flushSync } from 'react-dom';
import { MAX_CHAT_CHARS, textLength } from '../../chat/messages.ts';
import { POPUP_MAX, PopupLane, type Popup } from '../../chat/popups.ts';
import { step, view, WheelSteps, type Reading } from '../../chat/readBack.ts';
import type { ChatSession } from '../../chat/session.ts';
import { realClock } from '../../net/channel.ts';
import { Big } from '../parts.tsx';
import { useEmojis } from '../emojiLine.tsx';
import { t } from '../strings.ts';
import { Icon } from '../icons.tsx';
import type { Seat } from '../night/messages.ts';

/** The box over the movie closes after this long without typing: empty (also just after sending), or with a draft or reading back. */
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
  /** Over the movie, with the box open: where one is in the older messages. */
  const [reading, setReading] = useState<Reading | null>(null);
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
    else setReading(null);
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
    const timer = window.setTimeout(() => leave.current(), text.trim() || reading ? DRAFT_CLOSE_MS : EMPTY_CLOSE_MS);
    return () => window.clearTimeout(timer);
  }, [open, watching, text, reading]);
  const long = textLength(text) > MAX_CHAT_CHARS;
  const now = Date.now();
  const recent = watching && open ? chat.messages().slice(-POPUP_MAX).filter((m) => now - m.ts < RECENT_MS).map((m): Popup => ({ id: m.id, fading: false })) : [];
  const back = watching && open && reading ? view(chat.messages(), reading, (m) => chat.isMine(m)) : null;
  const shown = back ? back.shown.map((m): Popup => ({ id: m.id, fading: false })) : recent.length ? recent : popups;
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
    const { right, top } = lines.getBoundingClientRect();
    // Reading back it may stand over the picture, and its lines slide: its own top counts, from the bottom of the stage.
    if (el.classList.contains('is-reading')) stage.style.setProperty('--chat-top', `${Math.ceil(stage.getBoundingClientRect().bottom - top)}px`);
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

  /** Whether a message can be read now, all of it: what has no room is wrapped out of sight. */
  const inSight = (id: string | undefined) => {
    const lines = layer.current?.querySelector('.chat-lane');
    const line = [...(lines?.children ?? [])].find((x) => (x as HTMLElement).dataset.id === id);
    if (!lines || !line) return false;
    const [l, r] = [lines.getBoundingClientRect(), line.getBoundingClientRect()];
    return r.width > 0 && r.left < l.right - 1 && r.top > l.top - 30 && l.height > 1;
  };
  const go = (up: boolean) => {
    const all = chat.messages();
    const last = all.at(-1)?.id;
    if (!last || (up && inSight(all[0]!.id))) return;
    if (back && reading) return flushSync(() => setReading(step(all, reading, up)));
    if (!up) return;
    // It opens first. If the newest could be read already, this goes one further, as every other time.
    const seen = inSight(last);
    const opened = { at: last, from: last };
    flushSync(() => setReading(opened));
    if (seen && !inSight(all[0]!.id)) flushSync(() => setReading(step(all, opened, true)));
  };
  const turned = useRef(go);
  turned.current = go;
  useEffect(() => {
    const stage = layer.current?.closest<HTMLElement>('.player__stage');
    if (!open || !watching || !stage) return;
    const steps = new WheelSteps();
    const wheel = (e: WheelEvent) => {
      if (e.ctrlKey || !layer.current) return;
      // On the chat, and in the corner where it stands: without room beside the controls it is among them while they show.
      const [s, l, m] = [stage, layer.current, layer.current.querySelector('.chat-lane')!].map((x) => x.getBoundingClientRect()) as [DOMRect, DOMRect, DOMRect];
      const top = m.height ? Math.min(l.top, m.top) : l.top;
      const onIt = e.clientX > l.left - 12 && e.clientX < l.right + 40 && e.clientY > top - 12 && e.clientY < l.bottom + 20;
      if (!onIt && !(e.clientX > s.right - 480 && e.clientY > s.bottom - 160)) return;
      e.preventDefault();
      const n = steps.push(e);
      for (let i = 0; i < Math.abs(n); i++) turned.current(n < 0);
    };
    stage.addEventListener('wheel', wheel, { passive: false });
    return () => stage.removeEventListener('wheel', wheel);
  }, [open, watching]);
  // A step slides: the messages that stay come from where they were.
  const stood = useRef(new Map<string, number>());
  useLayoutEffect(() => {
    const lines = layer.current?.querySelector<HTMLElement>('.chat-lane');
    const before = stood.current;
    stood.current = new Map();
    if (!back || !lines) return;
    const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
    for (const el of lines.children as HTMLCollectionOf<HTMLElement>) {
      const id = el.dataset.id;
      if (!id) continue;
      const now = el.offsetTop - lines.offsetTop - lines.offsetHeight; // from the bottom: where it opens, the top moves
      const was = before.get(id);
      stood.current.set(id, now);
      if (was !== undefined && was !== now && !still) el.animate([{ transform: `translateY(${was - now}px)` }, { transform: 'none' }], { duration: 120, easing: 'ease-out' });
    }
  });
  const emojis = useEmojis(input, text, (next) => { setText(next); chat.typingInput(next); });
  const field = (
    <input ref={input} {...emojis.field} value={text} aria-label={t('chat.label', { name })} placeholder={t('chat.placeholder', { name })} autoComplete="off"
      onKeyDown={(e) => {
        if (emojis.keyDown(e)) return;
        if (e.key === 'Escape') {
          e.preventDefault();
          if (back) setReading(null);
          else close();
        } else if (watching && (e.key === 'ArrowUp' || e.key === 'ArrowDown') && !e.nativeEvent.isComposing && !e.shiftKey && !e.ctrlKey && !e.metaKey && !e.altKey) {
          e.preventDefault();
          go(e.key === 'ArrowUp');
        } else if (watching && e.key === 'Backspace' && !text && !e.nativeEvent.isComposing) {
          // Nothing left to delete: a new press closes the box, one held down since the last letter does not.
          e.preventDefault();
          if (!e.repeat) close();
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
      setReading(null);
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
      <div ref={layer} className={`layer-chat${open ? ' is-writing' : ''}${back ? ' is-reading' : ''}`}>
        {/* Newest first, drawn from the bottom up: the ones that no longer fit are left out whole. The
            pointer does nothing here: in full screen it rests anywhere, and would keep a message for good.
            Reading back, a press on them leaves the focus in the box. */}
        <div className="chat-lane" aria-live="polite" onMouseDown={(e) => e.preventDefault()}>
          {open && long && <p className="chat-line chat-line--say is-problem">{t('chat.tooLong')}</p>}
          {waiting && !back && <p className="chat-line chat-line--say">{t('chat.notSent')}</p>}
          {typing && !back && <p className={`chat-line chat-line--say chat-line--${seat === 'maker' ? 'b' : 'a'}`}><Stub />{t('chat.typing', { name })}</p>}
          {lines.reverse().map(({ p, m, mine }) => (
            <p key={p.id} data-id={p.id} className={`chat-line chat-line--${(seat === 'maker') === mine ? 'a' : 'b'}`} style={{ opacity: p.fading ? 0 : 1 }}>
              <Stub />
              <span className="chat-line__who">{mine ? t('lobby.you') : name || t('name.unknown')}</span>{' '}
              <span className="chat-line__text" dir="auto">{m.text}</span>
            </p>
          ))}
        </div>
        {back && back.part < 1 && <i className="chat-far" aria-hidden="true"><b style={{ '--part': back.part, '--down': back.down } as CSSProperties} /></i>}
        {open && emojis.line}
        {open && (
          <form onSubmit={send} onBlur={left} className={`chat-write chat-line--${seat === 'maker' ? 'a' : 'b'}`}>
            <Stub />
            <span className="chat-line__who">{t('lobby.you')}</span>
            {field}
            {back && (back.fresh > 0 || !back.newest) && (
              <button type="button" className={`chat-now${back.fresh ? ' has-new' : ''}`} onMouseDown={(e) => e.preventDefault()} onClick={() => { setReading(null); input.current?.focus(); }}>
                {back.fresh ? t('chat.new', { count: back.fresh }) : t('chat.newest')} <span aria-hidden="true">↓</span>
              </button>
            )}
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
