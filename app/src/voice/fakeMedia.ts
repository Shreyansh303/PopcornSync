// Test doubles for voice (WebRTC media and microphones cannot run in Node):
//
//   FakeMicDevices   navigator.mediaDevices: microphones that can be plugged, unplugged, blocked or busy.
//   FakePermission   the microphone permission, whose state can change.
//   FakeMediaPair    the media side of one peer connection, both ends. addTrack "renegotiates" (counted,
//                    and the other end gets a receiver after latencyMs); replaceTrack does not. getStats
//                    makes up RTP counters from the clock: 50 packets a second each way while a live track
//                    is sent, with the loss, jitter and concealment set per direction in `quality`.
//   FakeOutput, FakeLevels   where the voice plays, and levels read straight from the fake tracks.
import type { Clock } from '../net/channel.ts';
import type { StatsLike } from '../net/candidates.ts';
import type { MediaConnection, ReceiverLike, SenderLike, SenderParamsLike, TrackLike } from '../net/media.ts';
import type { DeviceInfo, MediaDevicesLike, MicTrack } from './mic.ts';
import type { LevelMeter, Levels, VoiceOutput } from './session.ts';

let nextId = 1;

export class FakeTrack implements MicTrack {
  readonly kind = 'audio';
  readonly id = `track-${nextId++}`;
  enabled = true;
  readyState: 'live' | 'ended' = 'live';
  /** The level this microphone "hears" (0..1). */
  level = 0;
  readonly deviceId: string;
  readonly echo: unknown;
  private readonly ended = new Set<() => void>();

  constructor(deviceId: string, echo: unknown = 'all') {
    this.deviceId = deviceId;
    this.echo = echo;
  }

  stop(): void {
    this.readyState = 'ended'; // stop() fires no 'ended', as in browsers
  }

  /** The device went away: ends with an 'ended' event. */
  end(): void {
    if (this.readyState === 'ended') return;
    this.readyState = 'ended';
    for (const fn of [...this.ended]) fn();
  }

  addEventListener(_type: 'ended', fn: () => void): void {
    this.ended.add(fn);
  }

  removeEventListener(_type: 'ended', fn: () => void): void {
    this.ended.delete(fn);
  }

  getSettings(): Record<string, unknown> {
    return { deviceId: this.deviceId, echoCancellation: this.echo, noiseSuppression: true, autoGainControl: true };
  }

  getCapabilities(): Record<string, unknown> {
    return { echoCancellation: [true, false, 'remote-only', 'all'] };
  }
}

const named = (name: string, message: string) => Object.assign(new Error(message), { name });

export class FakeMicDevices implements MediaDevicesLike {
  devices: DeviceInfo[];
  /** Permission refused: getUserMedia fails with NotAllowedError. */
  blocked = false;
  /** Another app holds the microphone: NotReadableError. */
  busy = false;
  readonly calls: Record<string, unknown>[] = [];
  readonly tracks: FakeTrack[] = [];
  /** Level given to new tracks. */
  level = 0;
  private readonly listeners = new Set<() => void>();

  constructor(ids: string[] = ['mic1']) {
    this.devices = ids.map((id) => ({ deviceId: id, kind: 'audioinput', label: `Microphone ${id}` }));
  }

  async getUserMedia(c: { audio: Record<string, unknown> }): Promise<{ getAudioTracks(): MicTrack[] }> {
    this.calls.push(c.audio);
    if (this.blocked) throw named('NotAllowedError', 'Permission denied');
    if (this.busy) throw named('NotReadableError', 'Could not start audio source');
    const mics = this.devices.filter((d) => d.kind === 'audioinput');
    const exact = (c.audio.deviceId as { exact?: string } | undefined)?.exact;
    const dev = exact ? mics.find((d) => d.deviceId === exact) : mics[0];
    if (!dev) throw exact ? named('OverconstrainedError', 'deviceId') : named('NotFoundError', 'Requested device not found');
    const t = new FakeTrack(dev.deviceId, c.audio.echoCancellation);
    t.level = this.level;
    this.tracks.push(t);
    return { getAudioTracks: () => [t] };
  }

  async enumerateDevices(): Promise<DeviceInfo[]> {
    return this.devices.map((d) => ({ ...d }));
  }

  addEventListener(_type: 'devicechange', fn: () => void): void {
    this.listeners.add(fn);
  }

  removeEventListener(_type: 'devicechange', fn: () => void): void {
    this.listeners.delete(fn);
  }

  unplug(id: string): void {
    this.devices = this.devices.filter((d) => d.deviceId !== id);
    for (const t of this.tracks) if (t.deviceId === id) t.end();
    this.changed();
  }

  plug(id: string): void {
    this.devices.push({ deviceId: id, kind: 'audioinput', label: `Microphone ${id}` });
    this.changed();
  }

  /** The live tracks. */
  live(): FakeTrack[] {
    return this.tracks.filter((t) => t.readyState === 'live');
  }

  private changed(): void {
    for (const fn of [...this.listeners]) fn();
  }
}

export class FakePermission {
  state = 'prompt';
  private readonly listeners = new Set<() => void>();
  readonly watch = async () => {
    const perm = this;
    return {
      get state() {
        return perm.state;
      },
      addEventListener: (_t: 'change', fn: () => void) => void perm.listeners.add(fn),
      removeEventListener: (_t: 'change', fn: () => void) => void perm.listeners.delete(fn),
    };
  };

  set(state: string): void {
    this.state = state;
    for (const fn of [...this.listeners]) fn();
  }
}

/** Path quality of one direction. */
export interface FakeQuality {
  lossPct: number;
  jitterMs: number;
  concealPct: number;
}

class FakeSender implements SenderLike {
  track: TrackLike | null;
  params: SenderParamsLike = { encodings: [{}] };
  replaced = 0;

  constructor(track: TrackLike) {
    this.track = track;
  }

  async replaceTrack(track: TrackLike | null): Promise<void> {
    this.track = track;
    this.replaced++;
  }

  getParameters(): SenderParamsLike {
    return { encodings: this.params.encodings.map((e) => ({ ...e })) };
  }

  async setParameters(p: SenderParamsLike): Promise<void> {
    this.params = { encodings: p.encodings.map((e) => ({ ...e })) };
  }
}

class FakeRemoteTrack implements TrackLike {
  readonly kind = 'audio';
  readonly id = `remote-${nextId++}`;
  enabled = true;
  readyState: 'live' | 'ended' = 'live';
  stop(): void {
    this.readyState = 'ended';
  }
  addEventListener(): void {}
  removeEventListener(): void {}
}

export class FakeReceiver implements ReceiverLike {
  readonly track = new FakeRemoteTrack();
  readonly from: FakeSender;

  constructor(from: FakeSender) {
    this.from = from;
  }

  /** What arrives: the sender's microphone level, 0 while muted or with no track. */
  level(): number {
    const t = this.from.track as FakeTrack | null;
    return t && t.readyState === 'live' && t.enabled ? t.level : 0;
  }
}

interface Counters {
  sent: number;
  received: number;
  lost: number;
  samples: number;
  concealed: number;
  bytesSent: number;
  last: number;
}

class FakeMediaEnd implements MediaConnection {
  readonly senders: FakeSender[] = [];
  readonly receivers: FakeReceiver[] = [];
  other!: FakeMediaEnd;
  state = 'connected';
  /** What this end sends: counters and the path quality towards the other end. */
  readonly out: Counters;
  quality: FakeQuality = { lossPct: 0, jitterMs: 2, concealPct: 0 };
  private readonly trackFns = new Set<(r: ReceiverLike) => void>();
  private readonly pair: FakeMediaPair;

  constructor(pair: FakeMediaPair) {
    this.pair = pair;
    this.out = { sent: 0, received: 0, lost: 0, samples: 0, concealed: 0, bytesSent: 0, last: pair.clock.now() };
  }

  addTrack(track: TrackLike): SenderLike {
    if (this.state === 'closed') throw named('InvalidStateError', 'closed');
    const s = new FakeSender(track);
    this.senders.push(s);
    this.pair.negotiations++;
    this.pair.clock.setTimeout(() => {
      if (this.state === 'closed') return;
      const r = new FakeReceiver(s);
      this.other.receivers.push(r);
      this.other.emitTrack(r);
    }, this.pair.latencyMs * 2);
    return s;
  }

  getSenders(): SenderLike[] {
    return [...this.senders];
  }

  getReceivers(): ReceiverLike[] {
    return [...this.receivers];
  }

  onTrack(fn: (r: ReceiverLike) => void): () => void {
    this.trackFns.add(fn);
    return () => this.trackFns.delete(fn);
  }

  emitTrack(r: ReceiverLike): void {
    for (const fn of [...this.trackFns]) fn(r);
  }

  /** Advances this end's outgoing counters to now. */
  advance(): void {
    const now = this.pair.clock.now();
    const dt = (now - this.out.last) / 1000;
    this.out.last = now;
    const live = this.senders.some((s) => s.track && s.track.readyState === 'live');
    if (!live || dt <= 0 || this.state === 'closed') return;
    const pk = 50 * dt;
    const lost = (pk * this.quality.lossPct) / 100;
    this.out.sent += pk;
    this.out.bytesSent += pk * 100;
    this.out.received += pk - lost;
    this.out.lost += lost;
    this.out.samples += 48_000 * dt;
    this.out.concealed += (48_000 * dt * this.quality.concealPct) / 100;
  }

  async getStats(): Promise<StatsLike[]> {
    this.advance();
    this.other.advance();
    const stats: StatsLike[] = [];
    const inc = this.other.out;
    if (this.receivers.length) {
      stats.push({
        id: 'IN',
        type: 'inbound-rtp',
        kind: 'audio',
        packetsReceived: Math.floor(inc.received),
        packetsLost: Math.floor(inc.lost),
        jitter: this.other.quality.jitterMs / 1000,
        concealedSamples: Math.floor(inc.concealed),
        silentConcealedSamples: 0,
        concealmentEvents: 0,
        totalSamplesReceived: Math.floor(inc.samples),
        jitterBufferDelay: Math.floor(inc.samples) * 0.04, // 40 ms for every sample played
        jitterBufferEmittedCount: Math.floor(inc.samples),
        bytesReceived: Math.floor(inc.received * 100),
        codecId: 'C1',
      });
    }
    if (this.senders.length) {
      stats.push({ id: 'OUT', type: 'outbound-rtp', kind: 'audio', packetsSent: Math.floor(this.out.sent), bytesSent: Math.floor(this.out.bytesSent), codecId: 'C1' });
    }
    stats.push({ id: 'C1', type: 'codec', mimeType: 'audio/opus', sdpFmtpLine: 'minptime=10;useinbandfec=1', clockRate: 48000, channels: 2 });
    stats.push({ id: 'T1', type: 'transport', selectedCandidatePairId: 'CP1' }, { id: 'CP1', type: 'candidate-pair', currentRoundTripTime: 0.02 });
    return stats;
  }

  connectionState(): string {
    return this.state;
  }
}

export class FakeMediaPair {
  readonly a: FakeMediaEnd;
  readonly b: FakeMediaEnd;
  /** Times a track was added (each would be one offer and answer in a browser). */
  negotiations = 0;
  readonly clock: Clock;
  readonly latencyMs: number;

  constructor(clock: Clock, latencyMs = 10) {
    this.clock = clock;
    this.latencyMs = latencyMs;
    this.a = new FakeMediaEnd(this);
    this.b = new FakeMediaEnd(this);
    this.a.other = this.b;
    this.b.other = this.a;
  }

  close(): void {
    for (const end of [this.a, this.b]) {
      end.state = 'closed';
      for (const r of end.receivers) r.track.readyState = 'ended';
    }
  }
}

/** For FakeSignalingHub's mediaPair option; every pair made is kept in `made`. */
export function fakeMediaFactory(clock: Clock, latencyMs = 10): { factory: () => FakeMediaPair; made: FakeMediaPair[] } {
  const made: FakeMediaPair[] = [];
  return {
    made,
    factory: () => {
      const p = new FakeMediaPair(clock, latencyMs);
      made.push(p);
      return p;
    },
  };
}

export class FakeOutput implements VoiceOutput {
  track: TrackLike | null = null;
  volume = 1;
  muted = false;
  sink: string | null = null;
  canPickSink = true;
  plays = 0;

  play(track: TrackLike | null): void {
    this.track = track;
    if (track) this.plays++;
  }
  setVolume(v: number): void {
    this.volume = v;
  }
  setMuted(m: boolean): void {
    this.muted = m;
  }
  async setSink(id: string | null): Promise<boolean> {
    this.sink = id;
    return true;
  }
  dispose(): void {
    this.track = null;
  }
}

export class FakeLevels implements Levels {
  local(track: TrackLike): LevelMeter {
    const t = track as FakeTrack;
    return { level: () => (t.readyState === 'live' && t.enabled ? t.level : 0), dispose: () => {} };
  }
  remote(receiver: ReceiverLike): number | null {
    return receiver instanceof FakeReceiver ? receiver.level() : null;
  }
}
