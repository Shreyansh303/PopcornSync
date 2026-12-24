import { type KeyboardEvent as ReactKeyboardEvent, type ReactElement, useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { chatKeyAction } from '../chat/keys.ts';
import { MAX_CHAT_CHARS, textLength } from '../chat/messages.ts';
import { PopupLane, type Popup } from '../chat/popups.ts';
import type { ChatSession } from '../chat/session.ts';
import type { StoredMessage } from '../chat/store.ts';
import { realClock } from '../net/channel.ts';
import { formatTime } from '../sync/notes.ts';

// Plain dev UI for chat (no design work), in the words of docs/design/microcopy.md: the pop-up lane over
// the movie, the box (T or Enter; Enter sends, Esc closes), the history (H) and delete with its confirm
// step. Every text is rendered as text.

/** Where the lane goes: 40 px inside the picture's right edge, above the bottom 20% (the subtitles). */
function useLanePosition(video: HTMLVideoElement | null) {
  const [pos, setPos] = useState({ right: 40, bottom: 120 });
  useEffect(() => {
    if (!video) return;
    const place = () => {
      const r = video.getBoundingClientRect();
      if (!r.height) return;
      // The picture, letterboxed inside the element.
      const shape = video.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : r.width / r.height;
      const w = Math.min(r.width, r.height * shape);
      const h = Math.min(r.height, r.width / shape);
      const right = Math.max(0, window.innerWidth - (r.left + (r.width + w) / 2)) + 40;
      const above = window.innerHeight - (r.top + (r.height + h) / 2) + 0.2 * h + 16;
      // Stays on screen when the page is scrolled away from the picture.
      const bottom = Math.min(Math.max(16, above), Math.max(16, window.innerHeight - 160));
      setPos((p) => (p.right === right && p.bottom === bottom ? p : { right, bottom }));
    };
    place();
    const tick = setInterval(place, 250);
    window.addEventListener('scroll', place, { passive: true });
    window.addEventListener('resize', place);
    return () => {
      clearInterval(tick);
      window.removeEventListener('scroll', place);
      window.removeEventListener('resize', place);
    };
  }, [video]);
  return pos;
}

/** The element in full screen that the lane and the box can go into (a bare video holds nothing). */
export function useFullscreenHost(): Element | null {
  const [host, setHost] = useState<Element | null>(null);
  useEffect(() => {
    const update = () => {
      const el = document.fullscreenElement;
      setHost(el && el.tagName !== 'VIDEO' ? el : null);
    };
    update();
    document.addEventListener('fullscreenchange', update);
    return () => document.removeEventListener('fullscreenchange', update);
  }, []);
  return host;
}

export function ChatPanel({ session, peerName, video }: { session: ChatSession; peerName: string; video: HTMLVideoElement | null }) {
  const [, setVersion] = useState(0);
  const [popups, setPopups] = useState<Popup[]>([]);
  const [boxOpen, setBoxOpen] = useState(false);
  const [historyOpen, setHistoryOpen] = useState(false);
  const [confirming, setConfirming] = useState(false);
  const [text, setText] = useState('');
  const [note, setNote] = useState('');
  const input = useRef<HTMLInputElement>(null);
  const pos = useLanePosition(video);
  const lane = useRef<PopupLane | null>(null);
  const fullscreen = useFullscreenHost();
  const peer = useRef(peerName);
  peer.current = peerName;

  useEffect(() => {
    const l = new PopupLane(realClock, setPopups);
    lane.current = l;
    const offs = [
      session.events.on('change', () => setVersion((v) => v + 1)),
      session.events.on('popup', (m) => l.add(m.id, m.text, !session.isMine(m))),
      session.events.on('cleared', ({ byPeer }) => {
        l.retain((id) => Boolean(session.message(id)));
        setConfirming(false); // nothing left to confirm
        setNote(byPeer ? `${peer.current} deleted the chat history` : 'Chat history deleted');
      }),
    ];
    setVersion((v) => v + 1);
    return () => {
      offs.forEach((off) => off());
      l.dispose();
      setPopups([]);
    };
  }, [session]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(''), 4000);
    return () => clearTimeout(t);
  }, [note]);

  useEffect(() => {
    if (boxOpen) input.current?.focus();
  }, [boxOpen, fullscreen]);

  const closeBox = () => {
    session.typingStop();
    setBoxOpen(false);
  };
  const showHistory = (open: boolean) => {
    setHistoryOpen(open);
    if (!open) setConfirming(false);
  };

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const action = chatKeyAction(e);
      if (!action || (confirming && action !== 'close')) return;
      e.preventDefault();
      if (action === 'open-box') {
        setBoxOpen(true);
        input.current?.focus();
      } else if (action === 'toggle-history') showHistory(!historyOpen);
      else if (confirming) setConfirming(false);
      else if (boxOpen) closeBox();
      else showHistory(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const length = textLength(text.trim());
  const tooLong = length > MAX_CHAT_CHARS;
  const send = () => {
    if (session.send(text)) setText('');
    input.current?.focus(); // or the next words typed would be shortcuts
  };
  const messages = session.messages();
  // In full screen only what is inside that element shows.
  const overlay = (el: ReactElement) => (fullscreen ? createPortal(el, fullscreen) : el);
  // The confirm dialog keeps its keys (Space presses its button, not play) and its focus.
  const dialogKey = (e: ReactKeyboardEvent<HTMLElement>) => {
    e.stopPropagation();
    if (e.key === 'Escape') setConfirming(false);
    if (e.key !== 'Tab') return;
    e.preventDefault();
    const buttons = [...e.currentTarget.querySelectorAll('button')];
    const i = buttons.indexOf(document.activeElement as HTMLButtonElement);
    buttons[(i + (e.shiftKey ? buttons.length - 1 : 1)) % buttons.length]?.focus();
  };
  const line = (m: StoredMessage) => (
    <>
      <strong>{session.isMine(m) ? 'You' : peerName}</strong> <span className="chat-text">{m.text}</span>
      {!m.delivered && !session.linked && <em className="muted"> Not sent. It goes when you’re connected again.</em>}
    </>
  );

  return (
    <div className="chat-panel">
      <h3>Chat</h3>
      {/* Always in the page, so that screen readers announce what appears in it. */}
      {overlay(<div className="chat-lane" aria-live="polite" style={pos} onMouseEnter={() => lane.current?.hold(true)} onMouseLeave={() => lane.current?.hold(false)}>
        {popups.map((p) => {
          const m = session.message(p.id);
          return m ? <p key={p.id} className={p.fading ? 'chat-popup fading' : 'chat-popup'}>{line(m)}</p> : null;
        })}
      </div>)}
      <div className="controls">
        <button onClick={() => (boxOpen ? closeBox() : setBoxOpen(true))}>Chat (T)</button>
        <button onClick={() => showHistory(!historyOpen)} aria-expanded={historyOpen}>Chat history (H)</button>
        <span className="muted" role="status">{session.peerTyping ? `${peerName} is typing` : note}</span>
      </div>
      {session.storageFailed && <p role="alert">Chat isn’t being saved on this laptop. Messages are kept until you close this page.</p>}
      {boxOpen && overlay(
        <div className={fullscreen ? 'chat-box over' : 'chat-box'}>
          <div className="controls">
            <input
              ref={input}
              type="text"
              aria-label={`Message to ${peerName}`}
              placeholder={`Message ${peerName}`}
              value={text}
              autoComplete="off"
              onChange={(e) => {
                setText(e.target.value);
                session.typingInput(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  send();
                } else if (e.key === 'Escape' && !e.nativeEvent.isComposing) {
                  e.preventDefault();
                  e.stopPropagation();
                  closeBox();
                  e.currentTarget.blur();
                }
              }}
            />
            <button onClick={send} onMouseDown={(e) => e.preventDefault()} disabled={!length || tooLong}>Send</button>
            <span className="muted">{length}/{MAX_CHAT_CHARS}</span>
          </div>
          {tooLong ? <p role="alert">Messages can be up to 500 characters.</p> : <p className="muted">Enter to send. Esc to close. The movie keeps playing.</p>}
        </div>
      )}
      {historyOpen && (
        <div className="chat-history">
          <button onClick={() => showHistory(false)}>Close chat history (Esc)</button>
          {messages.length === 0 ? (
            <>
              <p><strong>No messages yet</strong></p>
              <p>Say something to {peerName}. During the movie, press T to write without leaving the picture.</p>
            </>
          ) : (
            <ul>
              {messages.map((m, i) => {
                const day = new Date(m.ts).toLocaleDateString(undefined, { weekday: 'long' });
                return (
                  <li key={m.id}>
                    {(i === 0 || new Date(messages[i - 1]!.ts).toDateString() !== new Date(m.ts).toDateString()) && <h4>{day}</h4>}
                    <span className="muted">{m.at === null ? 'In the lobby' : `At ${formatTime(m.at)}`}</span> {line(m)}
                  </li>
                );
              })}
            </ul>
          )}
          <p className="muted">Saved only on your two laptops.</p>
          {messages.length > 0 && !confirming && (
            <div className="controls">
              <span>{messages.length} messages, saved on this laptop and {peerName}’s.</span>
              <button onClick={() => setConfirming(true)}>Delete chat history</button>
            </div>
          )}
          {confirming && (
            <div className="mic-help" role="alertdialog" aria-labelledby="chat-delete-title" aria-describedby="chat-delete-body" onKeyDown={dialogKey} onKeyUp={(e) => e.stopPropagation()}>
              <p id="chat-delete-title"><strong>Delete all {messages.length} messages?</strong></p>
              <p id="chat-delete-body">They’re deleted from this laptop and from {peerName}’s. This can’t be undone.</p>
              <button autoFocus onClick={() => setConfirming(false)}>Keep them</button>{' '}
              <button
                onClick={() => {
                  session.deleteAll();
                  setConfirming(false);
                }}
              >
                Delete for both
              </button>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
