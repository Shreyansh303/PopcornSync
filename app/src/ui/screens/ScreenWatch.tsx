// The other person's screen, live: the movie player without what a live picture has none of (play, the
// seek bar, subtitles). The same full-screen container, notes, chat, chips and keys as Watch.tsx.
import { useEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent } from 'react';
import { isTextField } from '../../chat/keys.ts';
import { realClock } from '../../net/channel.ts';
import { Confirm } from '../panels/Confirm.tsx';
import { usePanels } from '../panels/context.ts';
import { Icon } from '../icons.tsx';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { t } from '../strings.ts';
import { Globe } from '../watch/Connection.tsx';
import { IconButton, VolumeRange } from '../watch/Controls.tsx';
import { useNotes, usePicture, useUnreadTitle, useVoice } from '../watch/hooks.ts';
import { VOLUME_STEP, watchKey } from '../watch/keys.ts';
import { linesOf, pictureWords, useReading } from '../watch/live.ts';
import { mbps, type Seats } from '../watch/model.ts';
import { Help, MicHelp, Notes, TopBar, type Chip } from '../watch/Overlays.tsx';
import { Popcorn, ReactButton } from '../watch/Reactions.tsx';
import { AutoHide } from '../watch/timing.ts';
import { LobbyChat } from './LobbyChat.tsx';
import { PanelButtons, SidePanel } from './Panels.tsx';

/** How long ago what is on the picture now was on their screen, in seconds; asked of one picture a second. */
function useBehind(video: HTMLVideoElement | null): number | null {
  const [behind, setBehind] = useState<number | null>(null);
  useEffect(() => {
    if (!video?.requestVideoFrameCallback) return;
    let handle = 0;
    const ask = () => {
      video.cancelVideoFrameCallback(handle);
      handle = video.requestVideoFrameCallback((_now, m) => {
        const ms = m.captureTime === undefined ? NaN : m.expectedDisplayTime - m.captureTime;
        if (ms >= 0 && ms < 60_000) setBehind((old) => (old === null ? ms : old * 0.6 + ms * 0.4));
      });
    };
    ask();
    const timer = setInterval(ask, 1000);
    return () => {
      clearInterval(timer);
      video.cancelVideoFrameCallback(handle);
    };
  }, [video]);
  return behind === null ? null : behind / 1000;
}

export function ScreenWatch({ night, snapshot: s, name: peerName }: { night: Night; snapshot: NightSnapshot; name: string }) {
  const name = peerName || t('name.unknown');
  const view = s.screen!;
  const player = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const [video, setVideo] = useState<HTMLVideoElement | null>(null);
  const [full, setFull] = useState(() => Boolean(document.fullscreenElement));
  /** Full screen is waiting for a press on this laptop. Never again once it has been there. */
  const [wanted, setWanted] = useState(false);
  /** Chrome wants a press before it plays the sound. */
  const [needPress, setNeedPress] = useState(false);
  const [chatOpen, setChatOpen] = useState(false);
  const [talking, setTalking] = useState(false);
  const [help, setHelp] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [micHelp, setMicHelp] = useState(false);
  const askedMic = useRef(false);
  const [shown, setShown] = useState(true);
  const hide = useRef<AutoHide | null>(null);
  const opener = useRef<HTMLElement | null>(null);

  const panels = usePanels();
  const voice = useVoice(night.voice);
  const reading = useReading(night);
  const behind = useBehind(video);
  const seats: Seats = { me: s.seat === 'maker' ? 'a' : 'b', them: s.seat === 'maker' ? 'b' : 'a', name, you: t('lobby.you') };
  const note = useNotes(null, night.subs, night.voice, night.chat, seats);
  const title = t('live.title', { name });
  const roomBeside = usePicture(stage, video, null, false);
  useUnreadTitle(night.chat, title, name);
  const micProblem = voice.mic === 'blocked' ? 'blocked' : voice.mic === 'no-device' ? 'none' : voice.mic === 'error' || voice.mic === 'busy' || voice.mic === 'lost' ? 'failed' : null;

  // ---- the picture ----

  useEffect(() => {
    if (!video) return;
    // Its volume and where it is heard are the movie's.
    if (night.voice) night.voice.setMovieElement(video);
    return () => night.voice?.setMovieElement(null);
  }, [night, video]);
  const play = () => {
    if (!video) return;
    video.play().then(() => setNeedPress(false), (e: { name?: string }) => {
      if (e.name === 'NotAllowedError') setNeedPress(true); // a new picture coming in cuts it off, too
    });
  };
  const playNow = useRef(play);
  playNow.current = play;
  useEffect(() => {
    if (!video) return;
    const stream = night.screen?.picture() as MediaStream | null;
    // Between two connections the last picture stays.
    if (!stream || video.srcObject === stream) return;
    video.srcObject = stream;
    playNow.current();
  }, [night, video, view.version]);
  useEffect(() => () => {
    if (video) video.srcObject = null;
  }, [video]);

  // ---- full screen ----

  useEffect(() => {
    const el = player.current!;
    el.focus();
    if (navigator.userActivation?.isActive && !document.fullscreenElement) void el.requestFullscreen().catch(() => setWanted(true));
    else if (!document.fullscreenElement) setWanted(true);
    const onChange = () => {
      setFull(Boolean(document.fullscreenElement));
      if (document.fullscreenElement) setWanted(false);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, []);
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else void player.current?.requestFullscreen().catch(() => {});
  };

  // ---- the controls ----

  useEffect(() => {
    const h = new AutoHide(realClock, setShown);
    hide.current = h;
    return () => h.dispose();
  }, []);
  useEffect(() => {
    hide.current?.hold('mic', micHelp);
    hide.current?.hold('exit', leaving);
    hide.current?.hold('waiting', !view.live && !chatOpen);
  }, [micHelp, leaving, view.live, chatOpen]);
  const over = (on: boolean) => () => hide.current?.hold('pointer', on);
  const focusIn = (target: HTMLElement) => {
    hide.current?.hold('field', isTextField(target) && !target.closest('.layer-chat'));
    hide.current?.hold('keys', Boolean(target.closest('.controls, .player-top')) && target.matches(':focus-visible'));
  };
  const pointer = useRef({ x: -1, y: -1 });
  const moved = (e: ReactPointerEvent) => {
    if (pointer.current.x === e.clientX && pointer.current.y === e.clientY) return;
    pointer.current = { x: e.clientX, y: e.clientY };
    hide.current?.activity();
  };
  // As in Watch.tsx: the chat goes into the free stretch of the buttons when there is no bar beside them.
  useEffect(() => {
    const el = player.current!;
    const bar = el.querySelector<HTMLElement>('.controls')!;
    const spacer = bar.querySelector<HTMLElement>('.controls__spacer')!;
    const watch = new ResizeObserver(() => {
      el.style.setProperty('--controls-h', `${bar.offsetHeight}px`);
      const frame = stage.current?.getBoundingClientRect();
      const free = spacer.getBoundingClientRect();
      if (!frame) return;
      stage.current!.toggleAttribute('data-gap', free.width >= 200);
      stage.current!.style.setProperty('--gap-w', `${free.width}px`);
      stage.current!.style.setProperty('--gap-right', `${frame.right - free.right}px`);
    });
    watch.observe(bar);
    watch.observe(spacer);
    return () => watch.disconnect();
  }, []);

  // ---- what people do ----

  const loud = useRef(1);
  const setVolume = (v: number) => {
    const next = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    if (night.voice) night.voice.setMovieVolume(next);
    else if (video) video.volume = next;
  };
  const toggleVolume = () => {
    if (voice.volume > 0) {
      loud.current = voice.volume;
      setVolume(0);
    } else setVolume(loud.current || 1);
  };
  const toggleMic = () => {
    if (!night.voice) return;
    askedMic.current = true;
    const state = night.voice.stats().mic;
    if (state === 'on') night.voice.toggleMute();
    else if (state === 'idle') night.askMic();
    else if (state !== 'asking') setMicHelp((open) => !open);
  };
  useEffect(() => {
    if (voice.mic === 'on') setMicHelp(false);
    else if (micProblem && askedMic.current) setMicHelp(true);
    if (voice.mic !== 'asking' && voice.mic !== 'idle') askedMic.current = false;
  }, [voice.mic, micProblem]);
  const openChat = () => {
    setChatOpen(true);
    player.current?.querySelector<HTMLInputElement>('.layer-chat input')?.focus();
  };
  const closeChat = () => {
    night.chat?.typingStop();
    setChatOpen(false);
  };
  const toggleHelp = () => {
    if (!help) opener.current = document.activeElement as HTMLElement | null;
    setHelp(!help);
  };
  useEffect(() => {
    if (help || !opener.current) return;
    if (opener.current.isConnected) opener.current.focus();
    opener.current = null;
  }, [help]);
  /** Nothing to interrupt when nothing arrives. */
  const exit = () => (view.live && s.linked ? setLeaving(true) : night.screen?.end());

  /** A press while the sound or full screen was waiting for one. */
  const press = (target: EventTarget | null) => {
    if ((target as Element | null)?.closest?.('.panel, .player-exit, dialog')) return;
    if (needPress) play();
    if (wanted) void player.current?.requestFullscreen().then(() => setWanted(false), () => {});
  };

  const onKeyDown = (e: KeyboardEvent) => {
    const writes = (e.target as Element | null)?.closest?.('.layer-chat') || (/^[t1-6]$/i.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey);
    if (!writes) hide.current?.activity();
    if (e.defaultPrevented || e.isComposing) return;
    const dialog = document.querySelector('dialog[open]') !== null;
    if (e.key === 'Escape') {
      if (dialog) return;
      if (chatOpen) closeChat();
      else if (micHelp) setMicHelp(false);
      else if (help && !panels.open) setHelp(false);
      else return;
      return e.preventDefault();
    }
    if (help && (e.key.toLowerCase() === 'h' || e.key.toLowerCase() === 's')) return e.preventDefault();
    if (!['Tab', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock'].includes(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat) press(e.target);
    const action = watchKey({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, repeat: e.repeat, target: e.target, altGraph: e.getModifierState('AltGraph') }, { dialog, help });
    if (!action) return;
    if (action.do === 'help') toggleHelp();
    else if (action.do === 'chat') openChat();
    else if (action.do === 'fullscreen') wanted || toggleFull(); // the press above has done it
    else if (action.do === 'volume') setVolume((night.voice?.stats().volumes.movie ?? video?.volume ?? 1) + Math.sign(action.delta) * VOLUME_STEP);
    else if (action.do === 'mute') toggleMic();
    else if (action.do === 'deafen') night.voice?.toggleDeaf();
    else if (action.do === 'react') night.reactions.send(action.which, action.held);
    else if (action.do !== 'play') return; // nothing to seek in, and no subtitles
    e.preventDefault();
  };
  const handlers = useRef({ onKeyDown, press });
  handlers.current = { onKeyDown, press };
  useEffect(() => {
    const down = (e: KeyboardEvent) => handlers.current.onKeyDown(e);
    const click = (e: MouseEvent) => void (e.isTrusted && handlers.current.press(e.target));
    document.addEventListener('keydown', down);
    document.addEventListener('click', click);
    return () => {
      document.removeEventListener('keydown', down);
      document.removeEventListener('click', click);
    };
  }, []);
  // Whatever had the focus and went away: the keys are the player's again.
  useEffect(() => {
    const keep = () => {
      if (!document.activeElement || document.activeElement === document.body) player.current?.focus({ preventScroll: true });
    };
    const timer = setInterval(keep, 200);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => {
    if (!shown && document.activeElement?.closest('.controls, .player-top')) player.current?.focus();
  }, [shown]);

  // ---- drawing ----

  const chips: Chip[] = [
    { seat: seats.me, name: seats.you, muted: voice.muted, deaf: voice.deaf, speaking: voice.speaking.self, blocked: voice.mic === 'blocked' },
    { seat: seats.them, name, muted: voice.peerMuted, deaf: voice.peerDeaf, speaking: voice.speaking.peer, away: s.linked ? undefined : 'reconnecting' },
  ];
  const rows: [string, string][] = [
    [t('live.picture'), reading && linesOf(reading) > 0 ? pictureWords(reading) : '–'],
    [t('conn.speed'), reading ? t('conn.mbps', { n: mbps(reading.bps / 8) }) : '–'],
    [t('live.behind', { name }), behind === null ? '–' : t('conn.sec', { s: behind.toFixed(1) })],
  ];
  const idle = !shown && view.live && !help && !chatOpen && !panels.open;
  return (
    <div ref={player} className={`player${shown ? ' has-controls' : ''}${talking && roomBeside ? ' chat-beside' : ''}${idle ? ' is-idle' : ''}`} tabIndex={-1}
      onPointerMove={moved} onPointerDown={() => hide.current?.activity()}
      onFocus={(e) => focusIn(e.target as HTMLElement)}
      onBlur={() => { hide.current?.hold('field', false); hide.current?.hold('keys', false); }}>
      <div ref={stage} className="player__stage" style={{ '--sub-scale': 0 } as CSSProperties}>
        <div className="player__video"><video ref={setVideo} playsInline disablePictureInPicture aria-label={title} /></div>
        <Popcorn reactions={night.reactions} name={name} />
        <div className={shown ? 'player__chrome' : 'player__chrome is-hidden'} onPointerEnter={over(true)} onPointerLeave={over(false)}>
          <div className="scrim-top" />
          <TopBar title={title} chips={chips} onExit={exit} />
        </div>
        <Notes note={note}>
          {!view.live && <p className="player__line">{t(s.linked ? 'live.coming' : 'live.waiting', { name })}</p>}
          {needPress ? <p className="player__line">{t('live.press', { name })}</p> : wanted && !full && <p className="player__line">{t('watch.fullscreenHint')}</p>}
        </Notes>
        {night.chat && <LobbyChat watching historyOpen={panels.open === 'history'} chat={night.chat} seat={s.seat} name={name} open={chatOpen} onActive={setTalking} onClose={() => {
          setChatOpen(false);
          if (document.activeElement?.closest('.layer-chat')) player.current?.focus();
        }} />}
        <div className={shown ? 'player__chrome' : 'player__chrome is-hidden'}>
          <div className="scrim-bottom" />
          <div className="controls" onPointerEnter={over(true)} onPointerLeave={over(false)}
            onClick={(e) => { if (e.detail > 0 && e.currentTarget.contains(document.activeElement)) player.current?.focus(); }}>
            <div className="controls__row">
              {view.sound ? <>
                <IconButton label={t('live.volume', { name })} icon={voice.volume === 0 ? 'volumeOff' : 'volume'} onClick={toggleVolume} pressed={voice.volume === 0} />
                <VolumeRange label={t('live.volume', { name })} value={voice.volume} onChange={setVolume} />
              </> : <span className="controls__say"><Icon name="volumeOff" small />{t('live.noSound')}</span>}
              <IconButton label={micProblem ? t('ctl.micBlocked') : voice.mic !== 'on' ? t('mic.allow') : t(voice.muted ? 'ctl.unmute' : 'ctl.mute')} icon={voice.mic === 'on' && !voice.muted ? 'mic' : 'micOff'} onClick={toggleMic} pressed={voice.muted} alert={micProblem !== null} />
              <IconButton label={t(voice.deaf ? 'ctl.undeafen' : 'ctl.deafen')} icon={voice.deaf ? 'headphonesOff' : 'headphones'} onClick={() => night.voice?.toggleDeaf()} pressed={voice.deaf} />
              <div className="controls__spacer" />
              <ReactButton reactions={night.reactions} shown={shown} />
              <IconButton label={t('ctl.chat')} icon="chat" onClick={() => (chatOpen ? closeChat() : openChat())} pressed={chatOpen} />
              <PanelButtons />
              <Globe rows={rows} say={t('live.say')} alert={false} />
              <IconButton label={t('ctl.help')} icon="keyboard" onClick={toggleHelp} pressed={help} />
              <IconButton label={t(full ? 'ctl.exitFullscreen' : 'ctl.fullscreen')} icon={full ? 'fullscreenExit' : 'fullscreen'} onClick={toggleFull} />
            </div>
          </div>
        </div>
        {micHelp && micProblem && (
          <MicHelp kind={micProblem} full={full}
            onLater={() => { setMicHelp(false); player.current?.focus(); }}
            onRetry={() => { askedMic.current = true; night.askMic(); }} />
        )}
        {help && <Help live onClose={() => setHelp(false)} />}
        {leaving && (
          <Confirm title={t('live.exitTitle')} body={t('live.exitBody', { name })} keep={t('exit.keep')} ok={t('live.exitOk')}
            onKeep={() => setLeaving(false)} onOk={() => night.screen?.end()} />
        )}
      </div>
      <SidePanel />
    </div>
  );
}
