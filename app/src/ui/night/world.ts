// For tests: two movie nights in whole rooms over the fake signaling hub, with fake players.
import { FakeClock } from '../../net/fakeClock.ts';
import { FakeSignalingHub } from '../../net/fakeSignaling.ts';
import type { Signaling } from '../../net/signaling.ts';
import type { Role } from '../../net/protocol.ts';
import type { ChatSession } from '../../chat/session.ts';
import type { DiskShort, ViewerDisk } from '../evening/disk.ts';
import { joinRoom, type Room } from '../../net/room.ts';
import { withSubs } from '../../subs/index.ts';
import { WATCH_EXTENSIONS } from '../../watch/messages.ts';
import type { MediaLike } from '../../watch/mediaPort.ts';
import { Night, type HostMovie, type MovieFile, type NightDeps, type ViewerMovie } from './engine.ts';
import type { Spot } from '../spots.ts';
import { withNight, type NightState, type Seat } from './messages.ts';
import type { Inside } from './movie.ts';
import { withReactions } from '../../chat/reactions.ts';
import { withScreen } from '../../screen/messages.ts';

export const HOUR = 3_600_000;

/** A <video> that plays on the fake clock. */
export class FakeMedia implements MediaLike {
  playbackRate = 1;
  seeking = false;
  readyState = 4;
  paused = true;
  ended = false;
  volume = 1;
  blocked = false;
  private base = 0;
  private since = 0;
  private readonly clock: FakeClock;
  private readonly listeners = new Map<string, Set<() => void>>();

  constructor(clock: FakeClock) {
    this.clock = clock;
  }
  get currentTime(): number {
    return this.paused ? this.base : this.base + ((this.clock.now() - this.since) / 1000) * this.playbackRate;
  }
  set currentTime(v: number) {
    this.base = v;
    this.since = this.clock.now();
  }
  play(): Promise<void> {
    if (this.blocked) return Promise.reject(new Error('NotAllowedError'));
    this.since = this.clock.now();
    this.paused = false;
    this.emit('playing');
    return Promise.resolve();
  }
  pause(): void {
    this.base = this.currentTime;
    this.paused = true;
    this.emit('pause');
  }
  addEventListener(type: string, fn: () => void): void {
    if (!this.listeners.has(type)) this.listeners.set(type, new Set());
    this.listeners.get(type)!.add(fn);
  }
  removeEventListener(type: string, fn: () => void): void {
    this.listeners.get(type)?.delete(fn);
  }
  get listenerCount(): number {
    return [...this.listeners.values()].reduce((n, s) => n + s.size, 0);
  }
  private emit(type: string): void {
    for (const fn of [...(this.listeners.get(type) ?? [])]) fn();
  }
}

export interface Stand {
  /** Players and streams started and not yet stopped. */
  live: Set<string>;
  media: FakeMedia[];
  canPlay: boolean;
  /** Files opened here fail the check. */
  unplayable?: boolean;
  /** Other sound tracks and subtitles in the files opened here. */
  inside?: Inside;
  /** The sound each file was opened with. */
  sounds?: (number | undefined)[];
  /** How long checking a file takes. */
  openMs?: number;
  /** Makes the open file's player stop for good. */
  fail?: () => void;
  /** Bytes per second the connection test reports. */
  speed: number | null;
  /** Seconds loaded ahead on this laptop (as the viewer). */
  lead?: number;
  /** The limits set on the movie, in order. */
  limits?: (number | null)[];
  autoplayBlocked: boolean;
  tests: number;
  chat?: ChatSession;
  /** What is left after the viewer's player closes: false says something is. */
  clean?: boolean;
  /** How long the viewer's player takes to close. */
  closeMs?: number;
  /** The viewer's player fails to start. */
  noViewer?: boolean;
  /** Where the viewer's players were told the movie starts. */
  startsAt?: number[];
  /** What this laptop keeps about its movies (spots.ts). */
  spots?: Spot[];
  /** The tab's copy of the evening (share.ts); goes on to the next page of the same stand. */
  kept?: NightState | null;
  /** The viewer's disk: `short` is what "Try again" finds; the fn says it is full now. */
  disk?: { short: DiskShort | null; retries: number; fill?: () => void };
  /** Players that failed; true when the page was given up. */
  failed?: boolean[];
}

export const movieFile = (name = 'A.Film.2021.2160p.mkv', size = 1000): MovieFile => ({ name, src: { size, read: async () => new Uint8Array() }, via: 'file input' });

/** o.latencyMs: how long a message takes between the two. */
export function nightWorld(o: { latencyMs?: number } = {}) {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, latencyMs: o.latencyMs ?? 40 });
  let ids = 0;

  /** One page: a room and its night. `skew` is how wrong this laptop's clock is. */
  const open = (seat: Seat, skew = 0, stand: Stand = { live: new Set(), media: [], canPlay: true, speed: 10e6, autoplayBlocked: false, tests: 0 }) => {
    const role: Role = seat === 'maker' ? 'host' : 'viewer';
    let signaling: Signaling | null = null;
    const room: Room = joinRoom('movie-night', 'correct horse battery staple 42', role, {
      role, signaling: (config) => (signaling = hub.factory(config)), clock, relayUrls: ['wss://relay.example'], extensions: withScreen(withNight(withSubs(withReactions(WATCH_EXTENSIONS)))), tabs: null,
      clientId: seat === 'maker' ? 'aaaaaaaaaaaaaaaa' : 'bbbbbbbbbbbbbbbb',
    });
    const media = () => {
      const m = new FakeMedia(clock);
      m.blocked = stand.autoplayBlocked;
      stand.media.push(m);
      return m;
    };
    const player = (kind: string) => {
      const video = media();
      const id = `${kind}${++ids}`;
      stand.live.add(id);
      return { video, offsetSec: () => 0, durationSec: () => 600, seekTo: (sec: number) => { video.currentTime = sec; }, dispose: () => void stand.live.delete(id) };
    };
    const deps: NightDeps = {
      clock,
      now: () => 1_700_000_000_000 + skew + clock.now(),
      openMovie: async (_file, onError, sound) => {
        stand.fail = onError;
        (stand.sounds ??= []).push(sound);
        if (stand.openMs) await new Promise<void>((done) => clock.setTimeout(done, stand.openMs!));
        return stand.unplayable ? { ok: false, reason: 'format', durationSec: null, width: null, height: null, channels: null } : ({
          ok: true,
          movie: {
            ...player('host'),
            facts: { durationSec: 600, width: 3840, height: 2160, frameRate: 24, bitrate: 20e6, hdr: true, channels: 6, videoCodec: 'hvc1', audioCodec: 'ec-3' },
            needsBps: () => 2.5e6,
            inside: stand.inside && { ...stand.inside, sound: sound ?? stand.inside.sound },
          } satisfies HostMovie,
        });
      },
      stream: () => {
        const id = `stream${++ids}`;
        stand.live.add(id);
        return () => void stand.live.delete(id);
      },
      openViewer: async (_facts, _onError, _onAppend, startSec) => {
        (stand.startsAt ??= []).push(startSec);
        if (stand.noViewer) throw new Error('no player');
        const p = player('viewer');
        const close = p.dispose;
        const disk: ViewerDisk | undefined = stand.disk && {
          onFull: (fn) => {
            stand.disk!.fill = () => fn(stand.disk!.short!);
            return () => (stand.disk!.fill = undefined);
          },
          retry: async () => {
            stand.disk!.retries++;
            return stand.disk!.short;
          },
        };
        return {
          ...p,
          dispose: () => (stand.closeMs ? new Promise<void>((done) => clock.setTimeout(() => (close(), done()), stand.closeMs!)) : Promise.resolve(close())),
          leadSec: () => stand.lead ?? 10,
          disk,
        } satisfies ViewerMovie;
      },
      cleared: async () => stand.clean !== false && ![...stand.live].some((id) => id.startsWith('viewer')),
      failed: (_error, _source, stopped) => (stand.failed ??= []).push(stopped),
      canPlay: async () => stand.canPlay,
      measure: async () => {
        stand.tests++;
        return stand.speed;
      },
      limit: (bps) => void (stand.limits ??= []).push(bps),
      spots: {
        all: () => stand.spots ?? [],
        save: (spot) => void (stand.spots = [spot, ...(stand.spots ?? []).filter((s) => s.movie !== spot.movie)]),
        drop: (movie) => void (stand.spots = stand.spots?.filter((s) => s.movie !== movie)),
      },
      kept: { load: () => stand.kept ?? null, save: (state) => void (stand.kept = state && structuredClone(state)) },
      voice: () => null,
      chat: () => stand.chat ?? null,
      micGranted: async () => false,
    };
    const night = new Night(room, seat, deps);
    return {
      seat, room, night, stand, skew,
      get s() {
        return night.getSnapshot();
      },
      /** Closes the page. A bye reaches the other side, or (a crash) nothing does. */
      close: (bye = true) => {
        const { kept } = stand;
        night.dispose(); // only here, to stop its timers: a page that goes does nothing more
        stand.kept = kept;
        if (!bye && signaling) hub.vanish(signaling);
        void room.leave();
      },
    };
  };

  type Page = ReturnType<typeof open>;
  const until = async (what: string, cond: () => boolean, maxMs = 120_000) => {
    if (!(await clock.until(cond, maxMs))) throw new Error(`never: ${what}`);
  };
  const together = async (a: Page, b: Page) => {
    await until('linked', () => a.s.synced && b.s.synced);
    await clock.run(500);
  };
  /** Both in the lobby with a movie chosen by `host`, the other ready. */
  const ready = async (host: Page, viewer: Page) => {
    await together(host, viewer);
    await host.night.open(movieFile());
    await clock.run(500); // so that what follows is about this choice, not an earlier one
    await until('movie on both', () => viewer.s.movie !== null && viewer.s.canPlay.you === true);
    viewer.night.setReady(true);
    await until('both ready', () => host.s.start.allowed && viewer.s.start.allowed);
  };
  const watching = async (host: Page, viewer: Page) => {
    await ready(host, viewer);
    viewer.night.start();
    await until('both playing', () => playing(host) && playing(viewer), 20_000);
  };
  return { clock, hub, open, until, together, ready, watching };
}

export const playing = (p: { night: Night }): boolean => {
  const v = p.night.parts().video;
  return v !== null && !v.paused;
};
export const position = (p: { night: Night }): number => p.night.parts().position() ?? -1;
