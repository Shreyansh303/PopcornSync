// The watching screen (docs/design/screens.md, 4): the picture in the one full-screen container, never
// the bare video, and over it the controls, the note, chat, subtitles, the voice chips and the state
// cards. H and S belong to the panels; everything else on the keyboard is handled here.
import { useEffect, useLayoutEffect, useRef, useState, type CSSProperties, type PointerEvent as ReactPointerEvent, type RefObject } from 'react';
import { isTextField } from '../../chat/keys.ts';
import { realClock } from '../../net/channel.ts';
import { Holder, STEP_MS } from '../../subs/keys.ts';
import { ARRIVED_BROKEN, LOST } from '../../subs/session.ts';
import { formatTime } from '../../sync/notes.ts';
import { Confirm } from '../panels/Confirm.tsx';
import { usePanels } from '../panels/context.ts';
import { useSubsPrefs } from '../panels/prefs.ts';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { worthKeeping } from '../spots.ts';
import { t } from '../strings.ts';
import { cardFor } from '../watch/Cards.tsx';
import { Controls, type Control } from '../watch/Controls.tsx';
import { pictureOf } from '../../media/hdrPicture.ts';
import { sizeBeside, sizeFraction } from '../../subs/settings.ts';
import { useNotes, usePicture, useSync, useUnreadTitle, useVoice } from '../watch/hooks.ts';
import { isShared, VOLUME_STEP, watchKey } from '../watch/keys.ts';
import type { Seats } from '../watch/model.ts';
import { Help, MicHelp, Notes, Subtitles, TopBar, type Chip } from '../watch/Overlays.tsx';
import { Popcorn, ReactButton } from '../watch/Reactions.tsx';
import { AutoHide } from '../watch/timing.ts';
import { CareNote } from '../evening/CareNote.tsx';
import type { Care } from '../evening/useCare.ts';
import { LobbyChat } from './LobbyChat.tsx';
import type { Choose } from './Marquee.tsx';
import { SidePanel } from './Panels.tsx';

/** How long a line about a file that could not be used stays, with the subtitle bar closed. */
const PROBLEM_MS = 8000;
/** Keys that never stand for "go on". */
const NOT_A_PRESS = new Set(['Escape', 'Tab', 'Shift', 'Control', 'Alt', 'AltGraph', 'Meta', 'CapsLock']);

export function WatchScreen({ night, snapshot: s, name: peerName, choose, care, picking, dropping }: {
  night: Night; snapshot: NightSnapshot; name: string; choose: Choose; care: Care;
  /** The file window for subtitles is open. */
  picking: RefObject<boolean>;
  /** Files are being dragged over the page. */
  dropping: boolean;
}) {
  const name = peerName || t('name.unknown');
  const player = useRef<HTMLDivElement>(null);
  const stage = useRef<HTMLDivElement>(null);
  const holder = useRef<HTMLDivElement>(null);
  const parts = night.parts();
  const video = parts.video as (HTMLVideoElement & { volume: number }) | null;
  const together = parts.together;
  const [full, setFull] = useState(() => Boolean(document.fullscreenElement));
  /** Full screen is waiting for a press on this laptop. Never again once it has been there. */
  const [wanted, setWanted] = useState(false);
  const refused = useRef(false);
  const [chatOpen, setChatOpen] = useState(false);
  /** Something of the chat is on the screen; the pointer is on the controls; the controls leave the chat its place. */
  const [talking, setTalking] = useState(false);
  const [onControls, setOnControls] = useState(false);
  const [beside, setBeside] = useState(false);
  const [help, setHelp] = useState(false);
  /** "Exit the movie?" is up: where the movie was when it was asked. */
  const [exitAt, setExitAt] = useState<number | null>(null);
  const wasAsked = useRef(false);
  const [timing, setTiming] = useState(false);
  const [micHelp, setMicHelp] = useState(false);
  /** M or the mic button was pressed: if Chrome says no, say how to fix it. */
  const askedMic = useRef(false);
  const [shown, setShown] = useState(true);
  const hide = useRef<AutoHide | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const toTimingButton = useRef(false);

  const panels = usePanels();
  const [prefs, setPrefs] = useSubsPrefs();
  const now = useSync(together, s);
  const voice = useVoice(night.voice);
  const seats: Seats = { me: s.seat === 'maker' ? 'a' : 'b', them: s.seat === 'maker' ? 'b' : 'a', name, you: t('lobby.you') };
  const note = useNotes(together, night.subs, night.voice, night.chat, seats, s.movie?.sound?.label);
  const roomBeside = usePicture(stage, video, s.movie);
  useUnreadTitle(night.chat, s.movie?.title ?? '', name);

  const card = cardFor({ night, s, now, name, choose, hasVideo: video !== null });
  const controls = video !== null && together !== null && !s.needFile && s.stage === 'watching';
  const offset = s.subs.file?.ready ? s.subs.offsetMs : null;
  const micProblem = voice.mic === 'blocked' ? 'blocked' : voice.mic === 'no-device' ? 'none' : voice.mic === 'error' || voice.mic === 'busy' || voice.mic === 'lost' ? 'failed' : null;

  useEffect(() => {
    const el = holder.current;
    if (!el || !video) return;
    // An HDR movie comes with a canvas that lies over it (media/hdrPicture.ts).
    const nodes = pictureOf(video)?.nodes ?? [video];
    el.append(...nodes);
    return () => nodes.forEach((n) => n.remove());
  }, [video]);

  // The page went full screen in the lobby, with Start or "I'm ready" (Lobby.tsx), and stays. If it is not
  // (Esc, a reload, the one with the file when the other pressed Start): now, if they pressed anything in
  // the last seconds, else with their next press.
  useEffect(() => {
    const el = player.current!;
    if (!el.contains(document.activeElement)) el.focus();
    const go = () => el.requestFullscreen().then(() => setWanted(false), () => setWanted(true));
    // Not when the file is asked for: after a reload that press is for the file window.
    if (document.fullscreenElement) setFull(true);
    else if (!night.getSnapshot().needFile && navigator.userActivation?.isActive) void go();
    else setWanted(true);
    const onChange = () => {
      setFull(Boolean(document.fullscreenElement));
      if (document.fullscreenElement) setWanted(false);
      // Chrome left it for the file window: back with the next press, unless it goes back by itself.
      else if (picking.current) setWanted(true);
    };
    document.addEventListener('fullscreenchange', onChange);
    return () => {
      document.removeEventListener('fullscreenchange', onChange);
      if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    };
  }, [night, picking]);

  // ---- the controls and the pointer ----

  useEffect(() => {
    const h = new AutoHide(realClock, setShown);
    hide.current = h;
    return () => h.dispose();
  }, []);
  useEffect(() => {
    // Without room beside the controls, someone writing gets the bar to themselves, paused or not.
    hide.current?.hold('paused', (!chatOpen || roomBeside) && (!now.playing || now.phase === 'countdown'));
    hide.current?.hold('timing', timing);
    hide.current?.hold('mic', micHelp);
    hide.current?.hold('exit', exitAt !== null);
  }, [now.playing, now.phase, timing, micHelp, chatOpen, roomBeside, exitAt]);
  // Controls taken away from under the pointer say no goodbye to it.
  useEffect(() => {
    if (!controls) hide.current?.hold('pointer', false);
  }, [controls]);
  // The controls make room for the chat, but not while the pointer is on them: nothing moves from under it.
  useLayoutEffect(() => {
    if (!(shown && controls && onControls)) setBeside(talking);
  }, [shown, controls, onControls, talking]);
  // The bar wraps in small windows and as the timing bar: the subtitles stay above it as it is. The free
  // stretch in the middle of its buttons is where the chat goes while the controls show.
  useEffect(() => {
    const el = player.current!;
    const bar = controls ? el.querySelector<HTMLElement>('.controls') : null;
    if (!bar) return;
    const spacer = bar.querySelector<HTMLElement>('.controls__spacer');
    const watch = new ResizeObserver(() => {
      el.style.setProperty('--controls-h', `${bar.offsetHeight}px`);
      const frame = stage.current?.getBoundingClientRect();
      const free = spacer?.getBoundingClientRect();
      if (!frame || !free) return;
      stage.current!.toggleAttribute('data-gap', free.width >= 200);
      stage.current!.style.setProperty('--gap-w', `${free.width}px`);
      stage.current!.style.setProperty('--gap-right', `${frame.right - free.right}px`);
    });
    watch.observe(bar);
    if (spacer) watch.observe(spacer);
    return () => watch.disconnect();
  }, [controls, timing]);
  // A control with the keyboard on it, or a field being typed in, keeps them.
  const focusIn = (target: HTMLElement) => {
    hide.current?.hold('field', isTextField(target) && !target.closest('.layer-chat'));
    hide.current?.hold('keys', Boolean(target.closest('.controls, .player-top')) && target.matches(':focus-visible'));
  };
  const over = (on: boolean) => () => {
    hide.current?.hold('pointer', on);
    setOnControls(on);
  };

  const pointer = useRef({ x: -1, y: -1 });
  const moved = (e: ReactPointerEvent) => {
    if (pointer.current.x === e.clientX && pointer.current.y === e.clientY) return;
    pointer.current = { x: e.clientX, y: e.clientY };
    hide.current?.activity();
  };

  // ---- what people do ----

  const session = () => night.parts().together?.session;
  const setVolume = (v: number) => {
    const next = Math.round(Math.min(1, Math.max(0, v)) * 100) / 100;
    if (night.voice) night.voice.setMovieVolume(next);
    else if (video) video.volume = next;
  };
  const loud = useRef(1);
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
  /** Always there, whatever state the movie is in. Asked about only while there is a movie to interrupt. */
  const exit = () => {
    if (controls && s.linked && !now.trouble && !s.full && !s.theirFull) setExitAt(parts.position() ?? 0);
    else night.backToLobby();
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
  const goFull = () => void player.current?.requestFullscreen().then(() => setWanted(false), () => { refused.current = true; });
  const toggleFull = () => {
    if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    else goFull();
  };
  const openTiming = (keyboard: boolean) => {
    setTiming(true);
    if (keyboard) requestAnimationFrame(() => player.current?.querySelector<HTMLElement>('[data-timing="back"]')?.focus());
  };
  const closeTiming = (keyboard: boolean) => {
    toTimingButton.current = keyboard;
    setTiming(false);
    night.subs.clearProblem();
  };
  // Something dropped on the movie that is no use as subtitles: said over the picture for a moment.
  const problem = s.subs.problem !== LOST && s.subs.problem !== ARRIVED_BROKEN && !timing && panels.open !== 'settings' ? s.subs.problem : null;
  useEffect(() => {
    if (problem === null) return;
    const timer = setTimeout(() => night.subs.clearProblem(), PROBLEM_MS);
    return () => clearTimeout(timer);
  }, [problem, night]);
  useLayoutEffect(() => {
    if (timing || !toTimingButton.current) return;
    toTimingButton.current = false;
    player.current?.querySelector<HTMLElement>('[data-timing="open"]')?.focus();
  }, [timing]);

  // Held arrows and [ ]: every 250 ms after 500 ms, and one shared action once let go.
  const held = useRef<Holder | null>(null);
  held.current ??= new Holder(realClock, () => {
    night.parts().together?.session.nudgeEnd();
    night.subs.releaseTiming();
  });

  /**
   * A press while full screen or the movie's start was waiting for one. True if the press did that: it
   * does not then also move or stop the movie for both. Not on a card or a panel: Chrome gives a press to
   * one thing only, and their buttons may need it (the file window would not open).
   */
  const press = (target: EventTarget | null) => {
    if ((target as Element | null)?.closest?.('.state-card, .panel, .player-exit, .subs-files, dialog')) return false;
    let used = s.needPress && night.pressed();
    // Asked for again on the next press if Chrome says no.
    if (wanted) {
      used ||= !refused.current;
      goFull();
    }
    return used;
  };

  const onKeyDown = (e: KeyboardEvent) => {
    // Not for writing a message: the controls would come up where the chat is. Nor for a reaction.
    const writes = (e.target as Element | null)?.closest?.('.layer-chat') || (/^[t1-6]$/i.test(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey);
    if (!writes) hide.current?.activity();
    // Any other key ends a hold: with Shift or Cmd down, the held key's own release can go missing.
    if (!e.repeat) held.current!.up();
    if (e.defaultPrevented || e.isComposing) return;
    const dialog = document.querySelector('dialog[open]') !== null;
    if (e.key === 'Escape') {
      if (dialog) return;
      // In the design's order: the chat box, a popover, the panel (its own, on the window), the list.
      if (chatOpen) closeChat();
      else if (micHelp) setMicHelp(false);
      else if (timing) closeTiming(true);
      else if (help && !panels.open) setHelp(false);
      else return;
      e.preventDefault();
      return;
    }
    // The list is modal: H and S wait until it is closed.
    if (help && (e.key.toLowerCase() === 'h' || e.key.toLowerCase() === 's')) return e.preventDefault();
    const altGraph = e.getModifierState('AltGraph');
    const used = !NOT_A_PRESS.has(e.key) && !e.ctrlKey && !e.metaKey && !e.altKey && !e.repeat && press(e.target);
    const action = watchKey({ key: e.key, ctrlKey: e.ctrlKey, metaKey: e.metaKey, altKey: e.altKey, repeat: e.repeat, target: e.target, altGraph }, { dialog, help });
    if (!action) return;
    e.preventDefault();
    if (used && (isShared(action) || action.do === 'fullscreen')) return;
    if (action.do === 'help') return toggleHelp();
    if (action.do === 'chat') return openChat();
    if (action.do === 'fullscreen') return toggleFull();
    if (action.do === 'volume') return setVolume((night.voice?.stats().volumes.movie ?? video?.volume ?? 1) + Math.sign(action.delta) * VOLUME_STEP);
    if (action.do === 'mute') return toggleMic();
    if (action.do === 'deafen') return night.voice?.toggleDeaf();
    if (action.do === 'react') return night.reactions.send(action.which, action.held);
    if (action.do === 'subs') return setPrefs({ on: !prefs.on });
    if (!controls) return;
    if (action.do === 'play') session()?.togglePlay();
    else if (action.do === 'to') session()?.seek(action.where === 'start' ? 0 : (s.movie?.durationSec ?? 0));
    else if (e.repeat) return;
    else if (action.do === 'seek') held.current!.down(e.key, () => session()?.nudge(action.delta));
    else if (action.do === 'timing' && offset !== null) {
      held.current!.down(e.key, () => {
        night.subs.holdTiming(); // the first step, too
        night.subs.nudge(action.dir * STEP_MS);
      });
    }
  };

  const handlers = useRef({ onKeyDown, press });
  handlers.current = { onKeyDown, press };
  useEffect(() => {
    const down = (e: KeyboardEvent) => handlers.current.onKeyDown(e);
    const up = () => held.current?.up();
    // Not the click choose.files() makes on the hidden file field: it would take the press from the file window.
    const click = (e: MouseEvent) => void (e.isTrusted && handlers.current.press(e.target));
    document.addEventListener('keydown', down);
    // On the way down: the panels keep the release of their own keys to themselves.
    document.addEventListener('keyup', up, true);
    window.addEventListener('blur', up);
    document.addEventListener('click', click);
    return () => {
      held.current?.up();
      document.removeEventListener('keydown', down);
      document.removeEventListener('keyup', up, true);
      window.removeEventListener('blur', up);
      document.removeEventListener('click', click);
    };
  }, []);

  // "Keep watching": the keys are the movie's again. After the question is gone: closing it gives the focus
  // back to the exit button, and while it is up nothing behind it can have it.
  useEffect(() => {
    if (exitAt === null && wasAsked.current) player.current?.focus();
    wasAsked.current = exitAt !== null;
  }, [exitAt]);

  // A card or a control that had the focus went away: never to nowhere.
  useEffect(() => {
    const keep = () => {
      if (document.activeElement && document.activeElement !== document.body) return;
      const el = player.current;
      (el?.querySelector<HTMLElement>('.state-card [data-autofocus]') ?? el)?.focus({ preventScroll: true });
    };
    keep();
    const tick = setInterval(keep, 200);
    return () => clearInterval(tick);
  }, []);
  // Hidden controls keep no focus: Enter would press a button nobody can see.
  useEffect(() => {
    if (!shown && document.activeElement?.closest('.controls, .player-top')) player.current?.focus();
  }, [shown]);

  // ---- drawing ----

  const visible = shown && controls;
  const away: Chip['away'] = s.stage !== 'watching' ? undefined : now.solo || now.trouble === 'lost' ? 'left' : !s.linked || now.trouble === 'friend' ? 'reconnecting' : undefined;
  const chips: Chip[] = [
    { seat: seats.me, name: seats.you, muted: voice.muted, deaf: voice.deaf, speaking: voice.speaking.self, blocked: voice.mic === 'blocked' },
    { seat: seats.them, name, muted: voice.peerMuted, deaf: voice.peerDeaf, speaking: voice.speaking.peer, away },
  ];
  const control: Control = {
    playing: now.playing,
    volume: voice.volume,
    mic: voice.mic === 'on' ? (voice.muted ? 'muted' : 'on') : micProblem ? 'blocked' : 'off',
    subsOn: prefs.on,
    offsetMs: offset,
    chatOpen,
    helpOpen: help,
    full,
    timing,
    // The button says Pause during "Back in 2", and does that; Space starts at once.
    play: () => (now.phase === 'countdown' ? session()?.pause() : session()?.togglePlay()),
    setVolume,
    toggleVolume: () => {
      if (voice.volume > 0) {
        loud.current = voice.volume;
        setVolume(0);
      } else setVolume(loud.current || 1);
    },
    toggleMic,
    deaf: voice.deaf,
    toggleDeaf: () => night.voice?.toggleDeaf(),
    toggleSubs: () => setPrefs({ on: !prefs.on }),
    subsSize: prefs.size,
    resizeSubs: (dir) => setPrefs({ size: sizeBeside(prefs.size, dir) }),
    connection: () => night.connection(),
    openTiming,
    closeTiming,
    subs: s.subs,
    useSubs: (id) => {
      night.subs.choose(id);
      setPrefs({ on: true });
    },
    addSubs: choose.subs,
    inside: s.inside,
    sound: s.movie?.sound,
    onSound: (id) => void night.chooseSound(id),
    onInside: (id) => void night.useInside(id).then((ok) => ok && setPrefs({ on: true })),
    toggleChat: () => (chatOpen ? closeChat() : openChat()),
    toggleHelp,
    toggleFull,
  };
  // A card can be all there is, without controls: the way out shows with it.
  const top = visible || (shown && !controls) || (card !== null && (card.dim || !video)) || micHelp;
  const idle = !visible && s.stage === 'watching' && card === null && !help && !chatOpen && !panels.open && !care.battery && !care.note;

  return (
    <div ref={player} className={`player${visible ? ' has-controls' : ''}${beside && roomBeside && !timing ? ' chat-beside' : ''}${idle ? ' is-idle' : ''}`} tabIndex={-1}
      onPointerMove={moved} onPointerDown={() => hide.current?.activity()}
      onFocus={(e) => focusIn(e.target as HTMLElement)}
      onBlur={() => { hide.current?.hold('field', false); hide.current?.hold('keys', false); }}>
      <div ref={stage} className="player__stage" style={{ '--sub-scale': sizeFraction(prefs.size) } as CSSProperties}>
        <div ref={holder} className="player__video" />
        <Popcorn reactions={night.reactions} name={name} />
        <Subtitles subs={night.subs} position={parts.position} prefs={prefs} />
        {card?.dim && <div className="player__dim" />}
        <div className={top ? 'player__chrome' : 'player__chrome is-hidden'} onPointerEnter={over(true)} onPointerLeave={over(false)}>
          <div className="scrim-top" />
          <TopBar title={s.movie?.title ?? ''} chips={chips} onExit={exit} />
        </div>
        <Notes note={note}>
          {s.needPress ? <p className="player__line">{t('watch.pressToPlay')}</p>
            : wanted && !full && !s.needFile && <p className="player__line">{t('watch.fullscreenHint')}</p>}
          {s.startedBy === 'them' && wanted && !full && <p className="player__line">{t('lobby.startedBy', { name })}</p>}
          {problem && <p className="player__line" role="alert">{problem}</p>}
          {now.loading === 'them' && <p className="player__line">{t('jump.them', { name, time: formatTime(now.at) })}</p>}
          {/* Battery and hidden tab (T24). */}
          <CareNote care={care} name={name} />
        </Notes>
        {night.chat && <LobbyChat watching historyOpen={panels.open === 'history'} chat={night.chat} seat={s.seat} name={name} open={chatOpen} onActive={setTalking} onPlay={() => controls && session()?.togglePlay()} onClose={() => {
          setChatOpen(false);
          // Closed by itself while someone is elsewhere (a panel): their place stays theirs.
          if (document.activeElement?.closest('.layer-chat')) player.current?.focus();
        }} />}
        {controls && (
          <div className={visible ? 'player__chrome' : 'player__chrome is-hidden'}>
            <div className="scrim-bottom" />
            <div className="controls" onPointerEnter={over(true)} onPointerLeave={over(false)}
              // After a mouse click the keys go back to the movie; someone using the keyboard keeps their place.
              onClick={(e) => { if (e.detail > 0 && e.currentTarget.contains(document.activeElement)) player.current?.focus(); }}>
              <Controls c={control} subs={night.subs} name={name} duration={s.movie?.durationSec ?? 0} react={<ReactButton reactions={night.reactions} shown={visible} />}
                seek={{
                  position: parts.position,
                  heading: () => session()?.pendingSeekTarget ?? null,
                  held: () => (s.role === 'host' ? [[0, s.movie?.durationSec ?? 0]] : (night.parts().viewer?.held?.() ?? [])),
                  seek: (sec) => session()?.seek(sec),
                }} />
            </div>
          </div>
        )}
        {card && <div key={card.key} className="player__card">{card.node}</div>}
        {micHelp && micProblem && (
          <MicHelp kind={micProblem} full={full}
            onLater={() => { setMicHelp(false); player.current?.focus(); }}
            onRetry={() => { askedMic.current = true; night.askMic(); }} />
        )}
        {dropping && <div className="drop-over"><p className="mq">{t('subs.dropHere')}</p></div>}
        {help && <Help onClose={() => setHelp(false)} />}
        {exitAt !== null && (
          <Confirm title={t('exit.title')} body={worthKeeping(exitAt, s.movie?.durationSec ?? 0) ? t('exit.body', { name, time: formatTime(exitAt) }) : t('exit.bodyPlain', { name })} keep={t('exit.keep')} ok={t('exit.ok')}
            onKeep={() => setExitAt(null)}
            onOk={() => night.backToLobby()} />
        )}
      </div>
      <SidePanel />
    </div>
  );
}
