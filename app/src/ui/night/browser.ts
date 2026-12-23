// The movie night on the real browser: the players, the streamer, voice, chat, and the hooks checks
// read (window.popcornNight, popcornSync, popcornVoice, popcornChat).
import { BarWatch, type BarStats } from '../../media/barWatch.ts';
import { installChatHook } from '../../chat/hook.ts';
import { startBrowserChat } from '../../chat/index.ts';
import { HttpByteSource } from '../../media/byteSource.ts';
import { checkSupport } from '../../media/capabilities.ts';
import { PlayerError } from '../../media/errors.ts';
import { LocalPlayer } from '../../media/localPlayer.ts';
import { HostStreamer } from '../../stream/hostStreamer.ts';
import { ViewerSession } from '../../viewer/session.ts';
import { installVoiceHook, leadSec, startBrowserVoice, upcomingBps } from '../../voice/index.ts';
import { installSyncHook } from '../../watch/hook.ts';
import type { Joined } from '../session.ts';
import type { LogEntry } from '../../net/log.ts';
import { carryInto } from '../panels/carry.ts';
import { spaceBytes } from '../panels/prefs.ts';
import { pageStore, tabStore } from '../record.ts';
import { keptNight } from './kept.ts';
import { dropSpot, saveSpot, spotsOf } from '../spots.ts';
import { browserPermission } from '../../voice/browser.ts';
import { mergeRanges } from '../watch/model.ts';
import { cacheDisk, needBytes, nothingStored } from '../evening/disk.ts';
import { pageErrors } from '../evening/errors.ts';
import { movieRoots } from '../../viewer/opfs.ts';
import { canShare, startBrowserScreen } from '../../screen/browser.ts';
import { ViewerCache } from '../../viewer/cache.ts';
import { prepareCleaner, sayGoodbye } from '../../viewer/leaving.ts';
import { Night, type HostMovie, type NightDeps, type ViewerMovie } from './engine.ts';
import { probe } from './movie.ts';
import { HdrPicture, pictureOf } from '../../media/hdrPicture.ts';
import { measureSpeed } from './speed.ts';
import { standInDeps } from './standin.ts';

/** ?hdr=ignore, as for the dev panels: play although Chrome reports the HDR picture as unsupported. */
const ignoreHdr = () => new URLSearchParams(location.search).get('hdr') === 'ignore';

function video(): HTMLVideoElement {
  const v = document.createElement('video');
  v.playsInline = true;
  v.disablePictureInPicture = true;
  new HdrPicture(v); // pictureOf(v) from here on
  return v;
}

interface LocalHost extends HostMovie {
  player: LocalPlayer;
}

export function browserDeps({ room, roomName, passphrase, key }: Joined): NightDeps {
  const undo: (() => void)[] = [];
  const store = pageStore();
  return {
    async openMovie(file, onError, sound) {
      const p = await probe(file.src, file.name, sound);
      if (!p.ok) return p;
      const el = video();
      const player = new LocalPlayer(el, { ...file, sound }, { onError });
      player.autoplay = false; // sync decides when to play
      try {
        await player.start({ ignoreHdr: !p.hdr || ignoreHdr() });
        const { header } = await player.provider!.header();
        const bitrate = header.bitrate > 0 ? header.bitrate : (file.src.size * 8) / Math.max(1, header.durationSec);
        const movie: LocalHost = {
          player,
          inside: p.inside,
          video: el,
          facts: {
            durationSec: header.durationSec,
            width: header.width,
            height: header.height,
            frameRate: header.frameRate,
            bitrate,
            hdr: p.hdr,
            channels: p.channels,
            videoCodec: header.videoCodec,
            audioCodec: header.audioCodec,
          },
          offsetSec: () => player.offsetSec,
          durationSec: () => player.durationSec,
          seekTo: (sec) => player.seekTo(sec),
          needsBps: (pos) => Math.max(bitrate / 8, upcomingBps(header.windows, pos) ?? 0),
          dispose: () => {
            player.dispose();
            pictureOf(el)?.dispose();
          },
          report: () => ({ ...player.report(), picture: pictureOf(el)?.stats() }),
        };
        return { ok: true, movie };
      } catch (e) {
        player.dispose();
        pictureOf(el)?.dispose();
        const kind = e instanceof PlayerError ? e.kind : null;
        const reason = kind === 'hevc' || kind === 'hdr' ? 'cant' : kind === 'audio' ? 'audio' : 'unreadable';
        return { ok: false, reason, durationSec: null, width: null, height: null, channels: p.channels };
      }
    },
    stream(movie) {
      const streamer = new HostStreamer(room, (movie as LocalHost).player.provider!);
      return () => streamer.stop();
    },
    async openViewer(facts, onError, onAppend, startSec) {
      const el = video();
      void prepareCleaner();
      const s = await ViewerSession.start(room, el, {
        onPageGone: sayGoodbye,
        ignoreHdr: !facts.hdr || ignoreHdr(),
        cache: { capBytes: spaceBytes() }, // Settings, "Storage"
        autoplay: () => false, // sync starts it, together with the host
        onAppend,
        startSec,
        onState: (st) => {
          if (st.state === 'error') onError(st.reason ?? 'The movie stopped.');
        },
      });
      const movie: ViewerMovie = {
        video: el,
        offsetSec: () => s.player.offsetSec,
        durationSec: () => s.player.durationSec || null,
        seekTo: (sec) => s.seekTo(sec),
        leadSec: () => {
          const info = s.source.info;
          return info ? leadSec(info.header.windows, s.stats().movieTimeSec, (i) => s.source.cached(i)) : null;
        },
        held: () => {
          const windows = s.source.info?.header.windows ?? [];
          return mergeRanges(windows.flatMap((w, i): [number, number][] => (s.source.cached(i) ? [[w.startSec, w.startSec + w.durationSec]] : [])));
        },
        storage: () => s.cache.stats(),
        dispose: () => {
          const gone = s.leave();
          pictureOf(el)?.dispose();
          return gone;
        },
        report: () => ({ ...s.stats(), picture: pictureOf(el)?.stats() }),
        disk: cacheDisk(s.cache, () => needBytes(facts.bitrate, spaceBytes())),
      };
      return movie;
    },
    async canPlay(facts) {
      const s = await checkSupport(facts);
      return s.hevcOk && s.audioOk && (!facts.hdr || s.hdrOk || ignoreHdr());
    },
    measure: (signal) => measureSpeed(room, signal),
    async cleared() {
      await ViewerCache.sweep().catch(() => undefined); // and what a reload or a crash left behind
      return (await Promise.all((await movieRoots()).map(nothingStored))).every(Boolean);
    },
    network: () => ({ room: room.stats(), log: room.log.entries() }),
    limit: (bps) => room.limitRate('easy', bps),
    speeds: () => {
      const link = room.link?.stats();
      return { in: link?.recvBps ?? 0, out: link?.sendBps ?? 0 };
    },
    spots: {
      all: () => spotsOf(store, key),
      save: (spot) => saveSpot(store, key, spot),
      drop: (movie) => dropSpot(store, key, movie),
    },
    kept: keptNight(tabStore(), roomName),
    failed(error, source, stopped) {
      if (stopped) pageErrors.stop(error, source);
      else pageErrors.note(error, source);
    },
    voice(movieNeedsBps, lead) {
      const voice = startBrowserVoice({ room, movieNeedsBps, leadSec: lead });
      if (voice) undo.push(installVoiceHook(voice));
      return voice;
    },
    chat(position, movie) {
      const chat = startBrowserChat({ room, roomName, passphrase, position, movie, prepare: carryInto(roomName) });
      undo.push(installChatHook(chat));
      return chat;
    },
    screen: (wins, changed) => (canShare() ? startBrowserScreen(room, wins, () => room.configuration(), changed) : null),
    micGranted: async () => (await browserPermission())?.state === 'granted',
    watching: (together) => installSyncHook(together, () => room.stats().peer?.name ?? 'your friend', room),
    dispose: () => undo.splice(0).forEach((u) => u()),
  };
}

export interface NightHook {
  state(): ReturnType<Night['getSnapshot']>;
  /** Only on a dev or preview server: the movie it serves at /__movie (MOVIE_PATH), as if picked here. */
  chooseTestMovie(): Promise<void>;
  setReady(ready: boolean): void;
  /** From where the movie was left, if it was, unless told otherwise. */
  start(fromBeginning?: boolean): void;
  backToLobby(): void;
  /** The room's connection log (no names or keys in it). */
  netLog(): readonly LogEntry[];
  /** A shared screen's numbers on this side. */
  screen(): Promise<unknown>;
  /** What the globe in the controls shows. */
  connection(): ReturnType<Night['connection']>;
  /** The black bars found in the video itself, and what looking for them costs. */
  bars(): BarStats | null;
  /** Everything measured, and the windows asked for and not here yet: for a check that got stuck. */
  report(): unknown;
}

declare global {
  interface Window {
    popcornNight?: NightHook;
  }
}

const LOCAL = ['localhost', '127.0.0.1', '[::1]'];

async function chooseTestMovie(night: Night): Promise<void> {
  if (!LOCAL.includes(location.hostname)) throw new Error('the test movie is only there on a local server');
  const url = new URL('__movie', location.href).pathname;
  const src = await HttpByteSource.open(url);
  const res = await fetch(new URL('__subs', location.href));
  const srt = res.status === 200 ? { name: 'subtitles.en.srt', bytes: new Uint8Array(await res.arrayBuffer()) } : null;
  await night.open({ name: 'Test movie.mkv', src, via: 'http range (test hook)' }, srt);
}

/** The night of a joined room, with its hook. */
export function createNight(joined: Joined): Night {
  const real = browserDeps(joined);
  const deps = window.popcornStandIn && LOCAL.includes(location.hostname) ? standInDeps(real) : real;
  const hook: NightHook = {
    state: () => night.getSnapshot(),
    chooseTestMovie: () => chooseTestMovie(night),
    setReady: (ready) => night.setReady(ready),
    start: (fromBeginning) => night.start(fromBeginning),
    backToLobby: () => night.backToLobby(),
    netLog: () => joined.room.log.entries(),
    connection: () => night.connection(),
    screen: async () => ({ ...night.screen?.view(), ...(await night.screen?.read()) }),
    bars: () => BarWatch.now?.stats() ?? null,
    report: () => ({ ...night.diagnostics(), asked: joined.room.link?.outstanding().map((o) => ({ ...o, ...joined.room.progressOf(o.id) })) ?? [] }),
  };
  const night = new Night(joined.room, joined.role === 'host' ? 'maker' : 'joiner', {
    ...deps,
    dispose: () => {
      deps.dispose?.();
      if (window.popcornNight === hook) delete window.popcornNight;
    },
  });
  window.popcornNight = hook;
  return night;
}
