// The end of the movie (F1, F2), on both laptops at once: what can be said about the evening, the way to
// the next movie and back to the lobby, and the chat as everywhere else.
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { isTextField } from '../../chat/keys.ts';
import { Icon } from '../icons.tsx';
import type { Night, NightSnapshot } from '../night/engine.ts';
import type { Seat } from '../night/messages.ts';
import { PanelIcon } from '../panels/icons.tsx';
import { Big, Brand, Owner, TicketName } from '../parts.tsx';
import type { RoomRecord } from '../record.ts';
import { LobbyChat } from '../screens/LobbyChat.tsx';
import { DeafButton, MicButton, pressMic } from '../screens/MicButton.tsx';
import { lengthText } from '../screens/Marquee.tsx';
import { PanelButtons, SidePanel, usePanels } from '../screens/Panels.tsx';
import type { SessionState } from '../session.ts';
import { t } from '../strings.ts';

export function summaryText(s: Pick<NightSnapshot, 'summary' | 'movie'>): string {
  const length = lengthText(s.movie?.durationSec ?? 0);
  if (!s.summary?.together) return t('end.summaryAlone', { length });
  const count = s.summary.messages;
  // Unknown, or none: nothing is said about messages.
  if (!count) return t('end.summaryNoChat', { length });
  return t(count === 1 ? 'end.summaryOne' : 'end.summary', { length, count });
}

export function EndScreen({ night, snapshot: s, name, record, session }: { night: Night; snapshot: NightSnapshot; name: string; record: RoomRecord; session: SessionState }) {
  const [chatOpen, setChatOpen] = useState(false);
  const panel = usePanels().open;
  const first = useRef<HTMLButtonElement>(null);
  const host = s.role === 'host';
  const them = name || record.them;

  useLayoutEffect(() => {
    if (!isTextField(document.activeElement) && !document.querySelector('dialog[open]')) first.current?.focus();
  }, []);

  const openChat = () => {
    // With the history open, its box is the chat box.
    const history = document.querySelector<HTMLInputElement>('[data-history-input]');
    if (history) history.focus();
    else {
      setChatOpen(true);
      document.querySelector<HTMLInputElement>('.lobby-chat input')?.focus();
    }
  };
  const keys = useRef(openChat);
  keys.current = openChat;
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTextField(e.target)) return;
      if (document.querySelector('dialog[open]')) return;
      const onControl = (e.target as Element).closest?.('button, a, input, select');
      if (e.key.toLowerCase() === 't' || (e.key === 'Enter' && !onControl)) keys.current();
      else if (e.key.toLowerCase() === 'm') pressMic(night);
      else if (e.key.toLowerCase() === 'd') night.voice?.toggleDeaf();
      else return;
      e.preventDefault();
    };
    document.addEventListener('keydown', onKey);
    return () => document.removeEventListener('keydown', onKey);
  }, [night]);
  useEffect(() => {
    if (panel === 'history') setChatOpen(false);
  }, [panel]);

  const [state, status] = session.present ? (session.relay ? ['relay', t('status.relay')] : ['direct', t('status.connected', { name: them })])
    : session.phase === 'reconnecting' ? ['reconnecting', t('status.reconnecting', { name: them })]
    : ['connecting', t(record.role === 'maker' ? 'status.away' : 'status.offlineThem', { name: them })];
  const seen = s.summary?.together === true;
  const ticket = (seat: Seat) => {
    const mine = seat === s.seat;
    return (
      <li key={seat} className={`person person--${seat === 'maker' ? 'a' : 'b'}`}>
        <span className="person__label">{t('lobby.admitOne')}</span>
        <TicketName name={mine ? t('lobby.you') : them || t('invite.stubTitle')} />
        <div className="person__stamp-row">
          {seen && <span className={seat === 'joiner' ? 'stamp stamp--tilt-right mq' : 'stamp mq'}>{t('stamp.seen')}</span>}
        </div>
      </li>
    );
  };

  return (
    <div className={panel ? 'beside has-panel' : 'beside'}>
      <div className="screen end-screen">
        <header className="topbar">
          <Brand />
          <span className="topbar__spacer" />
          <span className="status" data-state={state} role="status">
            {state === 'reconnecting' ? <span className="spinner spinner--sm" />
              : state === 'connecting' ? <span className="dot dot--hollow" />
              : <span className="signal" data-level={3}><i /><i /><i /></span>}
            {status}
          </span>
          <MicButton night={night} mic={s.mic} muted={s.muted} />
          <DeafButton night={night} deaf={s.deaf} />
          {night.chat && <button type="button" className="icon-btn" aria-label={t('chat.open')} title={t('chat.open')} aria-expanded={chatOpen} onClick={openChat}><Icon name="chat" /></button>}
          <PanelButtons />
        </header>
        <main className="screen__main lobby">
          <section className="marquee wrap-board lobby-width" aria-labelledby="lobby-h">
            <div className="marquee__inner">
              <p className="marquee__eyebrow mq">{s.movie?.title}</p>
              <h1 id="lobby-h" className="marquee__title mq">{t('end.title')}</h1>
              <p className="marquee__meta">{summaryText(s)}</p>
            </div>
          </section>
          <div className="lobby-row">
            <ul className="torn" aria-label={t('lobby.who')}>{ticket('maker')}{ticket('joiner')}</ul>
            <div className="lobby-actions">
              {!host && session.present && <p className="why">{t('end.viewerHint', { name: them })}</p>}
              <div className="wrap-actions">
                {host ? (
                  <>
                    <button ref={first} type="button" className="btn btn--primary btn--lg" onClick={() => night.leaveEnd()}><Big>{t('end.another')}</Big></button>
                    <button type="button" className="btn btn--secondary btn--lg" disabled={!s.canWatchAgain} onClick={() => night.watchAgain()}><Icon name="refresh" />{t('end.again')}</button>
                  </>
                ) : (
                  <>
                    <button ref={first} type="button" className="btn btn--primary btn--lg" onClick={openChat}><Big>{t('end.stay')}</Big></button>
                    <button type="button" className="btn btn--secondary btn--lg" onClick={() => night.leaveEnd()}>{t('watch.backToLobby')}</button>
                  </>
                )}
              </div>
              {s.deleted && <p className="done-note" role="status"><PanelIcon name="check" />{t(host ? 'end.deletedThem' : 'end.deletedYou', { name: them })}</p>}
            </div>
          </div>
        </main>
        <Owner />
        {night.chat && panel !== 'history' && <LobbyChat chat={night.chat} seat={s.seat} name={them} open={chatOpen} onClose={() => setChatOpen(false)} />}
      </div>
      <SidePanel />
    </div>
  );
}
