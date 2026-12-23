// The bar over the lobby (also while a screen is shared) and the end screen: the way to the rooms, one small
// ticket with the connection and the two voices, and chat, its history and the settings.
import { useEffect, useState, type ReactNode } from 'react';
import type { ChatSession } from '../../chat/session.ts';
import { Icon } from '../icons.tsx';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { Brand } from '../parts.tsx';
import { t } from '../strings.ts';
import { PanelButtons, usePanels } from './Panels.tsx';

/** What M and the button do: mute or unmute, or ask for a microphone that is not on. */
export function pressMic(night: Night | null): void {
  const mic = night?.voice?.stats().mic;
  if (!mic) return;
  if (mic === 'on') night!.voice!.toggleMute();
  else if (mic !== 'asking') night!.askMic();
}

/** The microphone and the headphones, icons only: filled in and crossed out when off, with a mark when the microphone can't be used. */
function Voices({ night, snapshot: s, onMic }: { night: Night; snapshot: NightSnapshot; onMic: () => void }) {
  const mic = s.mic === null ? null
    : s.mic === 'idle' || s.mic === 'asking' ? { off: false, label: t('bar.micAsk') }
    : s.mic !== 'on' ? { off: true, mark: true, label: t(s.mic === 'blocked' ? 'bar.micBlocked' : 'bar.micFailed') }
    : s.muted ? { off: true, label: t('bar.muted') }
    : { off: false, label: t('bar.mute') };
  const deaf = t(s.deaf ? 'bar.deafened' : 'ctl.deafen');
  return (
    <span className="pass__voice">
      {mic && (
        <button type="button" className={mic.off ? 'voice is-off' : 'voice'} aria-label={mic.label} title={mic.label} onClick={onMic}>
          <Icon name={s.mic === 'on' && !s.muted ? 'mic' : 'micOff'} />
          {mic.mark && <span className="voice__mark" aria-hidden="true">!</span>}
        </button>
      )}
      <button type="button" className={s.deaf ? 'voice is-off' : 'voice'} aria-label={deaf} title={deaf} onClick={() => night.voice?.toggleDeaf()}>
        <Icon name={s.deaf ? 'headphonesOff' : 'headphones'} />
      </button>
    </span>
  );
}

/** The other person's messages since the chat or its history was last open. */
function useUnread(chat: ChatSession | null | undefined, open: boolean): number {
  const [count, setCount] = useState(0);
  useEffect(() => {
    setCount(0);
    if (!chat || open) return;
    const offs = [
      chat.events.on('popup', (m) => { if (!chat.isMine(m)) setCount((n) => n + 1); }),
      chat.events.on('cleared', () => setCount(0)),
    ];
    return () => offs.forEach((off) => off());
  }, [chat, open]);
  return count;
}

export interface Line {
  text: string;
  tip?: string;
  /** Busy with it, not reachable at all, waiting, or connected this well (1 to 3). */
  mark: 'busy' | 'offline' | 'away' | 1 | 2 | 3;
}

export function TopBar({ night, snapshot: s, name, here, line, rooms, chatOpen, onChat, onMic }: {
  night: Night | null;
  snapshot: NightSnapshot;
  name: string;
  /** The two are linked: the ticket is a real one. */
  here: boolean;
  line: Line | null;
  rooms?: ReactNode;
  chatOpen: boolean;
  onChat: () => void;
  onMic: () => void;
}) {
  const history = usePanels().open === 'history';
  const unread = useUnread(night?.chat, chatOpen || history);
  const chat = unread ? t(unread === 1 ? 'chat.openOne' : 'chat.openNew', { count: unread }) : t('chat.open');
  const voices = night?.voice ? <Voices night={night} snapshot={s} onMic={onMic} /> : null;
  return (
    <header className="topbar topbar--ticket">
      <div className="topbar__row">
        <div className="topbar__left"><Brand />{rooms}</div>
        {line || voices ? (
          <div className={here ? 'pass' : 'pass pass--empty'} role="group" aria-label={t('bar.ticket', { name })}>
            {line && (
              <span className="pass__who" role="status" title={line.tip}>
                {line.mark === 'busy' ? <span className="spinner spinner--sm" />
                  : line.mark === 'offline' ? <Icon name="wifiOff" small />
                  : line.mark === 'away' ? <span className="dot dot--hollow" />
                  : <span className="signal" data-level={line.mark}><i /><i /><i /></span>}
                <span className="pass__text">{line.text}</span>
              </span>
            )}
            {voices}
          </div>
        ) : <span />}
        <div className="topbar__right">
          {night?.chat && (
            <button type="button" className="icon-btn has-count" aria-label={chat} title={chat} aria-expanded={chatOpen} onClick={onChat}>
              <Icon name="chat" />
              {/* In the other person's colour, like their ticket. */}
              {unread > 0 && <span className={`count count--${s.seat === 'maker' ? 'b' : 'a'}`} aria-hidden="true">{unread > 99 ? '99+' : unread}</span>}
            </button>
          )}
          <PanelButtons />
        </div>
      </div>
    </header>
  );
}
