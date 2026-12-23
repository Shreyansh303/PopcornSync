// The watching screen's ties to the engines: what sync and voice are doing, the note to show, where the
// picture is, and the tab's title.
import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';
import type { ChatSession } from '../../chat/session.ts';
import { NO_BARS } from '../../media/bars.ts';
import { BarWatch } from '../../media/barWatch.ts';
import { realClock } from '../../net/channel.ts';
import { NoteBoard } from '../../subs/notes.ts';
import type { SubsSession } from '../../subs/session.ts';
import type { SyncPhase } from '../../sync/session.ts';
import type { MicState } from '../../voice/messages.ts';
import type { VoiceSession } from '../../voice/session.ts';
import type { MediaLike } from '../../watch/mediaPort.ts';
import type { WatchTogether } from '../../watch/together.ts';
import type { NightSnapshot } from '../night/engine.ts';
import { t } from '../strings.ts';
import { PAGE_TITLE } from '../evening/title.ts';
import { linesInBar, pictureIn, split, syncNote, troubleOf, type Seats, type Trouble } from './model.ts';
import { countdown, DETAIL_MS, Grace, NoteSlot, type ShownNote } from './timing.ts';

export interface SyncNow {
  phase: SyncPhase;
  /** What the two want, also while held. */
  playing: boolean;
  /** Catching up: who is waiting for data. */
  waiting: 'you' | 'them' | null;
  /** ...for over 10 s. */
  detail: boolean;
  /** Paused, or between a jump and playing on: who is still loading that spot (once it takes a moment). */
  loading: 'you' | 'them' | null;
  /** "Back in {n}", or null. */
  countdown: number | null;
  /** What has been wrong between the two for longer than a reload takes. */
  trouble: Trouble | null;
  /** 'lost' because they left (a closed tab), not a minute of silence. */
  left: boolean;
  /** "Wait for them" was chosen. */
  waitChosen: boolean;
  solo: boolean;
  /** Where the movie stands for both, whole seconds. */
  at: number;
}

const STILL: SyncNow = { phase: 'paused', playing: true, waiting: null, detail: false, loading: null, countdown: null, trouble: null, left: false, waitChosen: false, solo: false, at: 0 };

/** A jump to a spot already on this laptop is done before this: nothing is said about it. */
const LOADING_MS = 400;

export function useSync(together: WatchTogether | null, s: NightSnapshot): SyncNow {
  const [now, setNow] = useState(STILL);
  const grace = useRef(new Grace());
  const left = useRef<boolean | null>(null);
  const linked = useRef(s.linked);
  linked.current = s.linked;
  const watching = s.stage === 'watching';
  /** Since when somebody has been loading (performance.now()). */
  const loadingSince = useRef<number | null>(null);

  useEffect(() => {
    if (!together) return setNow(STILL);
    const session = together.session;
    const read = () => {
      const view = session.view;
      const shared = session.sharedNow();
      const local = performance.now();
      const wrong = watching ? troubleOf({ linked: linked.current, phase: view.phase, solo: view.solo, peerAgeMs: together.peerAgeMs }) : null;
      const age = grace.current.age(local);
      // Settled once, when the card's reason appears: a minute of silence, or they left.
      if (wrong !== 'lost') left.current = null;
      else left.current ??= age < 50_000;
      if (view.loading === null) loadingSince.current = null;
      else loadingSince.current ??= local;
      const next: SyncNow = {
        phase: view.phase,
        playing: session.state.playing,
        waiting: view.waiting,
        detail: view.heldSince !== null && shared - view.heldSince >= DETAIL_MS,
        loading: loadingSince.current !== null && local - loadingSince.current >= LOADING_MS ? view.loading : null,
        countdown: view.phase === 'countdown' && view.startsAt !== null ? countdown(view.startsAt, shared) : null,
        trouble: grace.current.update(wrong !== null, local) ? wrong : null,
        left: left.current ?? false,
        waitChosen: view.waitingForPeer,
        solo: view.solo,
        at: Math.floor(session.positionNow()),
      };
      setNow((old) => (JSON.stringify(old) === JSON.stringify(next) ? old : next));
    };
    read();
    const offs = [session.events.on('view', read), session.events.on('state', read)];
    const tick = setInterval(read, 200);
    return () => {
      offs.forEach((off) => off());
      clearInterval(tick);
    };
  }, [together, watching, s.linked]);

  return now;
}

export interface VoiceNow {
  mic: MicState | null;
  muted: boolean;
  peerMuted: boolean;
  deaf: boolean;
  peerDeaf: boolean;
  speaking: { self: boolean; peer: boolean };
  volume: number;
}

export function useVoice(voice: VoiceSession | null): VoiceNow {
  const read = (): VoiceNow => {
    const s = voice?.stats();
    return { mic: s?.mic ?? null, muted: s?.muted ?? false, peerMuted: s?.peer.muted ?? false, deaf: s?.deaf ?? false, peerDeaf: s?.peer.deaf ?? false, speaking: s?.speaking ?? { self: false, peer: false }, volume: s?.volumes.movie ?? 1 };
  };
  const [now, setNow] = useState(read);
  useEffect(() => {
    if (!voice) return;
    const update = () => setNow(read());
    update();
    return voice.events.on('change', update);
  }, [voice]);
  return now;
}

/** The one note on screen: who did what with the movie, the subtitles, your voice, the history. */
export function useNotes(together: WatchTogether | null, subs: SubsSession, voice: VoiceSession | null, chat: ChatSession | null, seats: Seats, sound?: string): ShownNote | null {
  const [note, setNote] = useState<ShownNote | null>(null);
  const slot = useRef<NoteSlot | null>(null);
  const who = useRef(seats);
  who.current = seats;

  useEffect(() => {
    const s = new NoteSlot(realClock, setNote);
    slot.current = s;
    return () => {
      slot.current = null;
      s.dispose();
      setNote(null);
    };
  }, []);

  // Another sound track, for both: the movie loads anew for a moment, and this says why.
  const heard = useRef(sound);
  useEffect(() => {
    if (heard.current !== undefined && sound !== undefined && heard.current !== sound) slot.current?.show({ ...split('sound', t('note.sound', { label: sound }), who.current), icon: 'volume' });
    heard.current = sound;
  }, [sound]);

  useEffect(() => together?.session.events.on('note', (n) => {
    const shown = syncNote(n, who.current);
    if (shown) slot.current?.show(shown);
  }), [together]);

  useEffect(() => {
    const board = new NoteBoard(realClock, () => who.current.name, (n) => {
      if (n) slot.current?.show(split(`subs${n.id}`, n.text, who.current));
      else slot.current?.drop('subs');
    });
    const offs = [
      subs.events.on('note', (n) => board.add(n)),
      voice?.events.on('muted', (muted) => slot.current?.show({ ...split('voice', t(muted ? 'note.muted' : 'note.unmuted'), who.current), icon: muted ? 'micOff' : 'mic' })),
      voice?.events.on('deaf', ({ deaf, muted }) => slot.current?.show({
        ...split('voice', t(deaf ? 'note.deaf' : muted ? 'note.undeafMuted' : 'note.undeaf', { name: who.current.name }), who.current), icon: deaf ? 'headphonesOff' : 'headphones',
      })),
      chat?.events.on('cleared', ({ byPeer }) => {
        if (byPeer) slot.current?.show(split('chat', t('note.chatDeleted', { name: who.current.name }), who.current));
      }),
    ];
    return () => {
      offs.forEach((off) => off?.());
      board.dispose();
    };
  }, [subs, voice, chat]);

  return note;
}

/**
 * Sets --pic-top, --pic-h and --pic-w on the stage from the video's own shape (the movie's, until the video says)
 * and the black bars that are part of it, so that everything drawn over the picture is placed against the picture and not the window.
 */
/** From this width on, the controls and the chat fit beside each other under the picture. */
const BESIDE_PX = 1210;

/** Places the picture for the styles. True: there is a black bar under it, wide enough for the controls and the chat. */
export function usePicture(stage: RefObject<HTMLElement | null>, video: (MediaLike & { videoWidth?: number; videoHeight?: number }) | null, movie: { width: number; height: number } | null, lookForBars = true): boolean {
  const [beside, setBeside] = useState(false);
  const width = movie?.width ?? 0;
  const height = movie?.height ?? 0;
  useLayoutEffect(() => {
    const el = stage.current;
    if (!el) return;
    let bars = NO_BARS; // in the video itself: the picture is what lies between them
    const place = () => {
      const shape = video?.videoWidth && video.videoHeight ? video.videoWidth / video.videoHeight : width / height;
      const whole = pictureIn(el.clientWidth, el.clientHeight, shape);
      const p = { width: whole.width, top: whole.top + whole.height * bars.top, height: whole.height * (1 - bars.top - bars.bottom) };
      el.style.setProperty('--pic-top', `${p.top}px`);
      el.style.setProperty('--pic-h', `${p.height}px`);
      el.style.setProperty('--pic-w', `${p.width}px`);
      const bar = el.clientHeight - p.top - p.height;
      const room = linesInBar(bar);
      el.toggleAttribute('data-bar', room !== null);
      el.toggleAttribute('data-bar-thin', room?.writing === 0);
      setBeside(room !== null && el.clientWidth >= BESIDE_PX);
      el.style.setProperty('--bar', `${bar}px`);
      el.style.setProperty('--bar-lines', String(room?.lines ?? 0));
      el.style.setProperty('--bar-lines-writing', String(room?.writing ?? 0));
    };
    place();
    const watch = new ResizeObserver(place);
    watch.observe(el);
    const look = lookForBars && video ? new BarWatch(video, (found) => {
      bars = found;
      place();
    }) : null;
    video?.addEventListener('loadedmetadata', place);
    video?.addEventListener('resize', place);
    return () => {
      watch.disconnect();
      look?.stop();
      video?.removeEventListener('loadedmetadata', place);
      video?.removeEventListener('resize', place);
    };
  }, [stage, video, width, height, lookForBars]);
  return beside;
}

/** Messages that came while the tab could not be seen, counted in its title. */
export function useUnreadTitle(chat: ChatSession | null, movie: string, name: string) {
  useEffect(() => {
    if (!chat) return;
    const title = PAGE_TITLE;
    let count = 0;
    const off = chat.events.on('popup', (m) => {
      if (!document.hidden || chat.isMine(m)) return;
      document.title = t('tab.chatUnread', { count: ++count, movie, name });
    });
    const seen = () => {
      if (document.hidden) return;
      count = 0;
      document.title = title;
    };
    document.addEventListener('visibilitychange', seen);
    return () => {
      off();
      document.removeEventListener('visibilitychange', seen);
      document.title = title;
    };
  }, [chat, movie, name]);
}
