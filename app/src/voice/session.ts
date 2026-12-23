// VoiceSession: two-way voice on a room, beside the movie.
//
// - The microphone's track goes to the other side on the room's current peer connection (addTrack the
//   first time, replaceTrack after a device switch: no renegotiation). Every new link (a reconnect is a
//   new connection) gets it again, with no action from anyone. The viewer adds its track a moment after
//   the host, so the two offers do not cross.
// - Mute sets track.enabled (silence is sent, nothing is renegotiated) and tells the other side with a
//   `voice` state message.
// - Deafen is mute and the other side's voice silenced here, in one; the movie is untouched. Ending it
//   leaves this side muted only if it was before. Unmuting while deafened ends it too.
// - The other side's track plays through its own output (an <audio> element in the browser), apart
//   from the movie: voice volume and movie volume are separate, and the output device applies to both.
// - The audio sender asks for high priority (bitrate share and DSCP) where the browser allows.
// - Once a second: getStats -> this side's incoming voice over the interval -> a `voice` health message
//   to the other side, and the worse of both directions into the VoiceHealthMonitor, which lowers the
//   movie's send ceiling (room.limitRate('voice', ...)) when voice suffers and raises it again gently.
// - Ten times a second: levels for the meter and speaking detection for both people.
import { Emitter, errText, every, realClock, type Clock } from '../net/channel.ts';
import type { MediaConnection, ReceiverLike, SenderLike, TrackLike } from '../net/media.ts';
import type { Room } from '../net/room.ts';
import { DEFAULT_VOICE_CONFIG, type VoiceConfig } from './config.ts';
import { intervalOf, readAudioStats, VoiceHealthMonitor, worstOf, type AudioTotals, type CeilingChange, type HealthSample, type HealthState, type InboundInterval } from './health.ts';
import { parseVoiceMessage, VOICE_TYPE, type MicState, type VoiceHealthMsg } from './messages.ts';
import type { DeviceInfo, KeyStore, Microphone } from './mic.ts';
import { SpeakingDetector } from './speaking.ts';

export type VoiceRoom = Pick<Room, 'role' | 'events' | 'send' | 'media' | 'linked' | 'limitRate' | 'baseMaxRate' | 'effectiveMaxRate' | 'stats' | 'log'>;

/** Where the other person's voice plays. */
export interface VoiceOutput {
  play(track: TrackLike | null): void;
  /** 0..1 */
  setVolume(v: number): void;
  /** Silences the output (checks); separate from the volume. */
  setMuted(m: boolean): void;
  /** The output device, or null for the default. False when the browser cannot choose. */
  setSink(deviceId: string | null): Promise<boolean>;
  readonly canPickSink: boolean;
  dispose(): void;
}

/** The movie's element, for its volume and output device. */
export interface MovieElementLike {
  volume: number;
  setSinkId?(id: string): Promise<void>;
}

export interface LevelMeter {
  /** 0..1, linear amplitude (RMS) over the last few tens of ms. */
  level(): number;
  dispose(): void;
}

export interface Levels {
  /** A meter on the local microphone track, or null when the browser has no way. */
  local(track: TrackLike): LevelMeter | null;
  /** The latest level of the other side's voice (0..1), or null when unknown. */
  remote(receiver: ReceiverLike): number | null;
  close?(): void;
}

export interface VoiceSessionOptions {
  room: VoiceRoom;
  mic: Microphone;
  output: VoiceOutput;
  levels: Levels;
  clock?: Clock;
  config?: Partial<VoiceConfig>;
  /** What the movie needs, bytes per second (the host: the larger of its average and the next minute's bit rate), if known. */
  movieNeedsBps?: () => number | null;
  /** This side's lead: seconds of movie ready ahead of its playhead (the viewer, while watching), if known. Sent to the other side. */
  leadSec?: () => number | null;
  store?: KeyStore | null;
  /** Remembers muted and deafened through a reload, for this tab only. */
  tab?: KeyStore | null;
}

export const QUIET_KEY = 'popcornsync.voice.quiet';
export const VOICE_VOLUME_KEY = 'popcornsync.voice.volume';
export const MOVIE_VOLUME_KEY = 'popcornsync.movie.volume';
export const OUTPUT_KEY = 'popcornsync.voice.output';

export interface VoiceStats {
  mic: MicState;
  micError: string | null;
  micDevice: string | null;
  /** The chosen microphone is missing: the default one is in use instead. */
  micFallback: boolean;
  /** What the browser applied to the microphone track. */
  processing: { echoCancellation: unknown; noiseSuppression: unknown; autoGainControl: unknown; echoModes: string[] } | null;
  /** Nothing of this side's voice goes out: muted, or deafened. */
  muted: boolean;
  deaf: boolean;
  peer: { mic: MicState | null; muted: boolean | null; deaf: boolean };
  speaking: { self: boolean; peer: boolean };
  levels: { self: number; peer: number };
  linked: boolean;
  /** This side's track is on the current connection, live. */
  sending: boolean;
  /** A track from the other side is playing. */
  receiving: boolean;
  priority: string | null;
  priorityError: string | null;
  inbound: (InboundInterval & { packetsReceived: number; audioLevel: number | null }) | null;
  outbound: (NonNullable<AudioTotals['outbound']> & { bps: number | null }) | null;
  /** The other side's report on the voice it receives (this side's outgoing voice). */
  peerInbound: (Omit<VoiceHealthMsg, 'v' | 't' | 'k'> & { ageMs: number }) | null;
  codec: AudioTotals['codec'];
  source: AudioTotals['source'];
  rttMs: number | null;
  health: { state: HealthState; sample: HealthSample | null; ceilingBps: number | null; floorBps: number; effectiveBps: number | null; history: CeilingChange[] };
  volumes: { voice: number; movie: number };
  output: { sink: string | null; canPick: boolean };
  attaches: number;
}

export interface VoiceEvents {
  /** Something the UI shows changed (mic state, mute, the other side's state, speaking, devices). */
  change: void;
  /** This side muted or unmuted (for the note). */
  muted: boolean;
  /** This side deafened itself or ended it (for the note). `muted`: still muted now. */
  deaf: { deaf: boolean; muted: boolean };
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 1);

export class VoiceSession {
  readonly events = new Emitter<VoiceEvents>();
  readonly monitor: VoiceHealthMonitor;
  muted = false;
  deaf = false;
  /** Muted when it was deafened: stays muted afterwards. */
  private mutedBefore = false;
  private outputMuted = false;
  private peerDeaf = false;
  private peerMic: MicState | null = null;
  private peerMuted: boolean | null = null;
  private peerHealth: { msg: VoiceHealthMsg; at: number } | null = null;
  private pc: MediaConnection | null = null;
  private sender: SenderLike | null = null;
  private remote: ReceiverLike | null = null;
  private unsubTrack: (() => void) | null = null;
  private attachTimer: unknown = null;
  private meter: LevelMeter | null = null;
  private readonly selfTalk: SpeakingDetector;
  private readonly peerTalk: SpeakingDetector;
  private levelSelf = 0;
  private levelPeer = 0;
  private prevTotals: AudioTotals | null = null;
  private prevAt = 0;
  private totals: AudioTotals | null = null;
  private interval: InboundInterval | null = null;
  private outBps: number | null = null;
  private prevOutBytes: number | null = null;
  private priority: string | null = null;
  private priorityError: string | null = null;
  private statsBusy = false;
  private voiceVolume: number;
  private movieVolume: number;
  private sink: string | null;
  private movie: MovieElementLike | null = null;
  private attaches = 0;
  private disposed = false;
  private readonly unsubs: (() => void)[] = [];
  private readonly cfg: VoiceConfig;
  private readonly clock: Clock;
  readonly room: VoiceRoom;
  readonly mic: Microphone;
  private readonly output: VoiceOutput;
  private readonly levels: Levels;
  private readonly store: KeyStore | null;
  private readonly tab: KeyStore | null;
  private readonly ownLead: () => number | null;

  constructor(opts: VoiceSessionOptions) {
    this.room = opts.room;
    this.mic = opts.mic;
    this.output = opts.output;
    this.levels = opts.levels;
    this.clock = opts.clock ?? realClock;
    this.store = opts.store ?? null;
    this.tab = opts.tab ?? null;
    this.ownLead = opts.leadSec ?? (() => null);
    this.cfg = { ...DEFAULT_VOICE_CONFIG, ...opts.config, health: { ...DEFAULT_VOICE_CONFIG.health, ...opts.config?.health }, speaking: { ...DEFAULT_VOICE_CONFIG.speaking, ...opts.config?.speaking } };
    this.selfTalk = new SpeakingDetector(this.cfg.speaking);
    this.peerTalk = new SpeakingDetector(this.cfg.speaking);
    const stored = (key: string) => {
      const v = Number(this.store?.get(key) ?? NaN);
      return Number.isFinite(v) ? clamp01(v) : 1;
    };
    this.voiceVolume = stored(VOICE_VOLUME_KEY);
    this.movieVolume = stored(MOVIE_VOLUME_KEY);
    this.sink = this.store?.get(OUTPUT_KEY) ?? null;
    this.output.setVolume(this.voiceVolume);
    if (this.sink) void this.output.setSink(this.sink);

    // As it was before a reload. Nobody is told in a note: nothing changed.
    const was = (this.tab?.get(QUIET_KEY) ?? '').split(' ');
    this.deaf = was.includes('deaf');
    this.mutedBefore = this.deaf && was.includes('muted');
    this.muted = this.deaf || was.includes('muted');
    if (this.deaf) this.output.setMuted(true);

    const room = this.room;
    this.monitor = new VoiceHealthMonitor(this.cfg.health, {
      now: () => this.clock.now(),
      setCeiling: (bps) => room.limitRate('voice', bps),
      currentRateBps: () => room.stats().link?.sendBps ?? null,
      baseCeilingBps: () => room.baseMaxRate(),
      movieNeedsBps: opts.movieNeedsBps ?? (() => null),
      leadSec: () => {
        const ph = this.peerHealth;
        return ph && this.clock.now() - ph.at <= this.cfg.health.peerReportMaxAgeMs ? (ph.msg.lead ?? null) : null;
      },
      log: (type, data) => room.log.push(type, data),
    });

    this.unsubs.push(
      room.events.on('peer-connected', () => this.onLinkUp()),
      room.events.on('link-lost', () => this.onLinkDown()),
      room.events.on('peer-left', () => this.onLinkDown()),
      room.events.on('message', (m) => this.onMessage(m)),
      this.mic.events.on('state', (s) => {
        room.log.push('voice-mic', { state: s, error: this.mic.error });
        this.sendState();
        this.changed();
      }),
      this.mic.events.on('track', (t) => this.onMicTrack(t)),
      this.mic.events.on('devices', () => this.changed()),
      every(this.clock, this.cfg.levelEveryMs, () => this.levelTick()),
      every(this.clock, this.cfg.statsEveryMs, () => void this.statsTick()),
      every(this.clock, this.cfg.stateEveryMs, () => this.sendState()),
    );
    if (this.mic.track) this.onMicTrack(this.mic.track);
    if (room.linked) this.onLinkUp();
  }

  /** Asks for the microphone (from a click). */
  start(): Promise<void> {
    return this.mic.start();
  }

  setMuted(muted: boolean): void {
    if (this.deaf) {
      this.mutedBefore = muted;
      if (!muted) this.setDeaf(false);
      this.keepQuiet();
      return;
    }
    if (this.muted === muted) return;
    this.applyMuted(muted);
    this.keepQuiet();
    this.room.log.push('voice-mute', { muted });
    this.sendState();
    this.events.emit('muted', muted);
    this.changed();
  }

  /** Both voices off on this side, or back as they were. The movie's sound is not touched. */
  setDeaf(deaf: boolean): void {
    if (this.deaf === deaf) return;
    if (deaf) this.mutedBefore = this.muted;
    this.deaf = deaf;
    this.applyMuted(deaf || this.mutedBefore);
    this.output.setMuted(deaf || this.outputMuted);
    this.keepQuiet();
    this.room.log.push('voice-deaf', { deaf, muted: this.muted });
    this.sendState();
    this.events.emit('deaf', { deaf, muted: this.muted });
    this.changed();
  }

  toggleDeaf(): void {
    this.setDeaf(!this.deaf);
  }

  private keepQuiet(): void {
    this.tab?.set(QUIET_KEY, [this.deaf && 'deaf', (this.deaf ? this.mutedBefore : this.muted) && 'muted'].filter(Boolean).join(' '));
  }

  private applyMuted(muted: boolean): void {
    this.muted = muted;
    if (this.mic.track) this.mic.track.enabled = !muted;
    if (muted) {
      this.selfTalk.reset();
      this.levelSelf = 0;
    }
  }

  toggleMute(): void {
    this.setMuted(!this.muted);
  }

  async chooseMic(deviceId: string | null): Promise<void> {
    await this.mic.choose(deviceId);
    this.changed();
  }

  /** The output device for voice and the movie, remembered. False when the browser cannot choose. */
  async chooseOutput(deviceId: string | null): Promise<boolean> {
    this.sink = deviceId;
    this.store?.set(OUTPUT_KEY, deviceId);
    const ok = await this.output.setSink(deviceId);
    await this.applyMovieSink();
    this.changed();
    return ok;
  }

  setVoiceVolume(v: number): void {
    this.voiceVolume = clamp01(v);
    this.store?.set(VOICE_VOLUME_KEY, String(this.voiceVolume));
    this.output.setVolume(this.voiceVolume);
    this.changed();
  }

  setMovieVolume(v: number): void {
    this.movieVolume = clamp01(v);
    this.store?.set(MOVIE_VOLUME_KEY, String(this.movieVolume));
    if (this.movie) this.movie.volume = this.movieVolume;
    this.changed();
  }

  /** The movie's element (null: none now): gets the movie volume and the output device. */
  setMovieElement(el: MovieElementLike | null): void {
    this.movie = el;
    if (!el) return;
    el.volume = this.movieVolume;
    void this.applyMovieSink();
  }

  /** Silences the other person's voice here (for checks), without touching the volume. */
  setOutputMuted(m: boolean): void {
    this.outputMuted = m;
    this.output.setMuted(m || this.deaf);
  }

  get devices(): DeviceInfo[] {
    return this.mic.devices;
  }

  stats(): VoiceStats {
    const t = this.totals;
    const track = this.mic.track;
    const settings = track?.getSettings?.() ?? null;
    const ph = this.peerHealth;
    const { v: _v, t: _t, k: _k, ...peerIn } = ph?.msg ?? ({} as VoiceHealthMsg);
    return {
      mic: this.mic.state,
      micError: this.mic.error,
      micDevice: this.mic.chosenDevice,
      micFallback: this.mic.fallback,
      processing: settings
        ? { echoCancellation: this.mic.echoMode ?? settings.echoCancellation, noiseSuppression: settings.noiseSuppression, autoGainControl: settings.autoGainControl, echoModes: [...this.mic.echoModes] }
        : null,
      muted: this.muted,
      deaf: this.deaf,
      peer: { mic: this.peerMic, muted: this.peerMuted, deaf: this.peerDeaf },
      speaking: { self: this.selfTalk.speaking, peer: this.peerTalk.speaking },
      levels: { self: this.levelSelf, peer: this.levelPeer },
      linked: this.room.linked,
      sending: Boolean(this.pc && this.sender && this.sender.track && this.sender.track.readyState === 'live'),
      receiving: Boolean(this.remote && this.remote.track.readyState === 'live'),
      priority: this.priority,
      priorityError: this.priorityError,
      inbound: this.interval && t?.inbound ? { ...this.interval, packetsReceived: t.inbound.packetsReceived, audioLevel: t.inbound.audioLevel } : null,
      outbound: t?.outbound ? { ...t.outbound, bps: this.outBps } : null,
      peerInbound: ph ? { ...peerIn, ageMs: this.clock.now() - ph.at } : null,
      codec: t?.codec ?? null,
      source: t?.source ?? null,
      rttMs: t ? (t.outbound?.remoteRttMs ?? t.pairRttMs) : null,
      health: {
        state: this.monitor.state,
        sample: this.monitor.last,
        ceilingBps: this.monitor.ceiling,
        floorBps: this.monitor.floorBps(),
        effectiveBps: this.room.effectiveMaxRate(),
        history: this.monitor.history.map((h) => ({ ...h })),
      },
      volumes: { voice: this.voiceVolume, movie: this.movieVolume },
      output: { sink: this.sink, canPick: this.output.canPickSink },
      attaches: this.attaches,
    };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    for (const u of this.unsubs) u();
    this.detach();
    this.monitor.reset();
    this.meter?.dispose();
    this.meter = null;
    this.mic.stop();
    this.output.dispose();
    this.levels.close?.();
    this.events.clear();
  }

  // ---- the link ------------------------------------------------------------------------------------

  private onLinkUp(): void {
    if (this.disposed) return;
    this.sendState();
    if (this.attachTimer !== null) this.clock.clearTimeout(this.attachTimer);
    const delay = this.room.role === 'viewer' ? this.cfg.viewerAttachDelayMs : 0;
    const go = () => {
      this.attachTimer = null;
      const pc = this.room.media();
      if (pc) this.attach(pc);
    };
    if (delay > 0) this.attachTimer = this.clock.setTimeout(go, delay);
    else go();
  }

  private onLinkDown(): void {
    if (this.attachTimer !== null) this.clock.clearTimeout(this.attachTimer);
    this.attachTimer = null;
    this.detach();
    this.peerHealth = null;
    this.changed();
  }

  private attach(pc: MediaConnection): void {
    if (this.pc === pc) {
      void this.ensureSending();
      return;
    }
    this.detach();
    this.pc = pc;
    this.attaches++;
    this.room.log.push('voice-attach', { n: this.attaches, mic: this.mic.state });
    this.unsubTrack = pc.onTrack((r) => this.onRemote(pc, r));
    for (const r of pc.getReceivers()) if (r.track.kind === 'audio') this.onRemote(pc, r);
    void this.ensureSending();
  }

  private detach(): void {
    this.unsubTrack?.();
    this.unsubTrack = null;
    this.pc = null;
    this.sender = null;
    this.priority = null;
    this.prevTotals = null;
    this.interval = null;
    this.prevOutBytes = null;
    if (this.remote) {
      this.remote = null;
      this.output.play(null);
    }
    this.peerTalk.reset();
    this.levelPeer = 0;
  }

  private onRemote(pc: MediaConnection, r: ReceiverLike): void {
    if (this.pc !== pc || r.track.kind !== 'audio' || this.remote === r) return;
    this.remote = r;
    this.output.play(r.track);
    this.room.log.push('voice-remote', { track: true });
    this.changed();
  }

  private onMicTrack(track: TrackLike | null): void {
    this.meter?.dispose();
    this.meter = null;
    if (track) {
      track.enabled = !this.muted;
      this.meter = this.levels.local(track);
      if (this.mic.fallback) this.room.log.push('voice-mic', { state: 'on', fallback: true, chosen: this.mic.chosenDevice });
    }
    void this.ensureSending();
    this.changed();
  }

  /** Puts the current microphone track (or none) on the current connection. */
  private async ensureSending(): Promise<void> {
    const pc = this.pc;
    if (!pc) return;
    const track = this.mic.track;
    try {
      if (!this.sender) {
        if (!track) return;
        track.enabled = !this.muted;
        this.sender = pc.addTrack(track);
        this.room.log.push('voice-send', { how: 'addTrack' });
      } else if (this.sender.track !== track) {
        if (track) track.enabled = !this.muted;
        await this.sender.replaceTrack(track);
        this.room.log.push('voice-send', { how: track ? 'replaceTrack' : 'none' });
      }
      await this.applyPriority();
    } catch (e) {
      this.room.log.push('voice-error', { where: 'send', message: errText(e) });
    }
    this.changed();
  }

  /** High priority on the audio sender (bitrate share and DSCP marking), where the browser allows. */
  private async applyPriority(): Promise<void> {
    const s = this.sender;
    if (!s || this.priority === 'high') return;
    try {
      const p = s.getParameters();
      if (!p.encodings?.length) return; // not negotiated yet: tried again on the next stats tick
      for (const e of p.encodings) {
        e.priority = 'high';
        e.networkPriority = 'high';
      }
      await s.setParameters(p);
      const after = s.getParameters().encodings?.[0];
      this.priority = after?.priority ?? 'high';
      this.priorityError = null;
      this.room.log.push('voice-priority', { priority: this.priority, network: after?.networkPriority ?? null });
    } catch (e) {
      this.priorityError = errText(e);
    }
  }

  // ---- messages --------------------------------------------------------------------------------------

  private sendState(): void {
    if (this.disposed) return;
    this.room.send({ t: VOICE_TYPE, k: 'state', muted: this.muted, mic: this.mic.state, deaf: this.deaf });
  }

  private onMessage(m: { t: string }): void {
    if (m.t !== VOICE_TYPE) return;
    const msg = parseVoiceMessage(m);
    if (!msg) return;
    if (msg.k === 'state') {
      const changed = msg.muted !== this.peerMuted || msg.mic !== this.peerMic || (msg.deaf ?? false) !== this.peerDeaf;
      this.peerDeaf = msg.deaf ?? false;
      this.peerMuted = msg.muted;
      this.peerMic = msg.mic;
      if (msg.muted) this.peerTalk.reset();
      if (changed) this.changed();
    } else this.peerHealth = { msg, at: this.clock.now() };
  }

  // ---- ticks -----------------------------------------------------------------------------------------

  private levelTick(): void {
    const now = this.clock.now();
    const wasSelf = this.selfTalk.speaking;
    const wasPeer = this.peerTalk.speaking;
    this.levelSelf = this.muted || !this.meter ? 0 : this.meter.level();
    if (!this.muted) this.selfTalk.update(this.levelSelf, now);
    this.levelPeer = this.remote ? (this.levels.remote(this.remote) ?? 0) : 0;
    if (this.peerMuted) this.peerTalk.reset();
    else this.peerTalk.update(this.levelPeer, now);
    if (wasSelf !== this.selfTalk.speaking || wasPeer !== this.peerTalk.speaking) this.changed();
  }

  private async statsTick(): Promise<void> {
    const pc = this.pc;
    if (!pc || this.statsBusy) return;
    if (this.sender && this.priority !== 'high') await this.applyPriority();
    this.statsBusy = true;
    let report;
    try {
      report = await pc.getStats();
    } catch (e) {
      this.room.log.push('voice-error', { where: 'getStats', message: errText(e) });
      return;
    } finally {
      this.statsBusy = false;
    }
    if (pc !== this.pc || this.disposed) return;
    const now = this.clock.now();
    const totals = readAudioStats(report);
    const ms = this.prevTotals ? now - this.prevAt : 0;
    const iv = intervalOf(this.prevTotals, totals, ms);
    const out = totals.outbound?.bytesSent ?? null;
    this.outBps = out !== null && this.prevOutBytes !== null && ms > 0 && out >= this.prevOutBytes ? ((out - this.prevOutBytes) * 8 * 1000) / ms : null;
    this.prevOutBytes = out;
    this.prevTotals = totals;
    this.prevAt = now;
    this.totals = totals;
    this.interval = iv;
    // Tell the other side how its voice arrives here (nulls when none arrives), and this side's lead.
    {
      const r = (x: number | null) => (x === null || !Number.isFinite(x) ? null : Math.round(x * 100) / 100);
      const lead = this.ownLead();
      const msg: Record<string, unknown> = { t: VOICE_TYPE, k: 'health', loss: r(iv.lossPct), conceal: r(iv.concealPct), jitter: r(iv.jitterMs), jb: r(iv.jitterBufferMs) };
      if (lead !== null) msg.lead = r(Math.min(1e6, Math.max(0, lead)));
      this.room.send(msg as { t: string });
    }
    const local: HealthSample =
      iv.packets > 0 ? { lossPct: iv.lossPct, concealPct: iv.concealPct, jitterMs: iv.jitterMs, rttMs: totals.outbound?.remoteRttMs ?? totals.pairRttMs } : { lossPct: null, concealPct: null, jitterMs: null, rttMs: null };
    const ph = this.peerHealth;
    const peer: HealthSample | null =
      ph && now - ph.at <= this.cfg.health.peerReportMaxAgeMs ? { lossPct: ph.msg.loss, concealPct: ph.msg.conceal, jitterMs: ph.msg.jitter, rttMs: null } : null;
    // The round trip only counts while voice flows somewhere.
    const sample = worstOf(local, peer);
    if (local.lossPct === null && (peer?.lossPct ?? null) === null) sample.rttMs = null;
    this.monitor.push(sample);
    this.changed();
  }

  private async applyMovieSink(): Promise<void> {
    const el = this.movie;
    if (!el?.setSinkId) return;
    try {
      await el.setSinkId(this.sink ?? '');
    } catch (e) {
      this.room.log.push('voice-error', { where: 'movie-sink', message: errText(e) });
    }
  }

  private changed(): void {
    if (!this.disposed) this.events.emit('change', undefined);
  }
}
