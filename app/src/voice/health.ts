// Voice health: what getStats says about the audio, per interval, and the monitor that slows the movie
// down when voice suffers.
//
// readAudioStats() turns a getStats() report into totals (pure). intervalOf() turns two totals into the
// last interval's loss, concealment, jitter and jitter buffer delay. VoiceHealthMonitor takes one sample
// a second (the worse of this side's incoming voice and the other side's report about its incoming
// voice) and moves the movie's send ceiling:
// - poor for poorSamplesToAct samples in a row: down by stepDownFactor from the rate the movie is being
//   sent at, at most once per stepDownEveryMs, never below the floor. Not while the movie sends no more
//   than the floor (it is not the cause then, and a lower ceiling would only slow its next refill);
// - healthy for recoverAfterMs: up by stepUpFactor every stepUpEveryMs, and the limit is removed once
//   it reaches the base ceiling; not poor (fair) for fairRecoverFactor times as long: the same steps;
// - the floor: what the movie needs (the larger of the file's average and the next minute's bit rate)
//   times the larger of movieFloorFactor and what rebuilds the viewer's lead when it is short. A limit
//   below the floor is lifted to it at once;
// - poor again soon after a step up (relapseWindowMs): the next recovery waits twice as long (up to
//   maxRecoverMul times), back to normal after calmAfterMs without a step down. So it does not flap.
import type { StatsLike } from '../net/candidates.ts';
import type { HealthConfig, HealthThresholds } from './config.ts';

/** Totals from one getStats() report (audio only). Counters are cumulative; null when not reported. */
export interface AudioTotals {
  inbound: {
    packetsReceived: number;
    packetsLost: number;
    jitterMs: number | null;
    concealedSamples: number;
    silentConcealedSamples: number;
    concealmentEvents: number;
    totalSamplesReceived: number;
    jitterBufferDelay: number;
    jitterBufferEmittedCount: number;
    audioLevel: number | null;
    bytesReceived: number;
  } | null;
  outbound: {
    packetsSent: number;
    bytesSent: number;
    /** From the other side's RTCP receiver reports (every few seconds). */
    remoteLossFraction: number | null;
    remoteJitterMs: number | null;
    remoteRttMs: number | null;
  } | null;
  /** The microphone as WebRTC sees it (media-source): level and the echo canceller's numbers, if any. */
  source: { audioLevel: number | null; echoReturnLoss: number | null; echoReturnLossEnhancement: number | null } | null;
  /** ICE round trip of the selected pair, ms. */
  pairRttMs: number | null;
  codec: { mimeType: string; fmtp: string | null; clockRate: number | null; channels: number | null } | null;
}

const n = (x: unknown): number | null => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const z = (x: unknown): number => n(x) ?? 0;

/** Reads the audio parts of a getStats() report. Pure. */
export function readAudioStats(report: readonly StatsLike[]): AudioTotals {
  const byId = new Map(report.map((s) => [s.id, s]));
  const isAudio = (s: StatsLike) => s.kind === 'audio' || s.mediaType === 'audio';
  const inb = report.find((s) => s.type === 'inbound-rtp' && isAudio(s));
  const out = report.find((s) => s.type === 'outbound-rtp' && isAudio(s));
  const rin = report.find((s) => s.type === 'remote-inbound-rtp' && isAudio(s));
  const src = report.find((s) => s.type === 'media-source' && isAudio(s));
  const transport = report.find((s) => s.type === 'transport' && typeof s.selectedCandidatePairId === 'string');
  const pair = transport
    ? byId.get(transport.selectedCandidatePairId as string)
    : report.find((s) => s.type === 'candidate-pair' && s.nominated === true && s.state === 'succeeded');
  const codecStat = (out && typeof out.codecId === 'string' ? byId.get(out.codecId) : undefined) ?? (inb && typeof inb.codecId === 'string' ? byId.get(inb.codecId) : undefined);
  const rtt = n(pair?.currentRoundTripTime);
  return {
    inbound: inb
      ? {
          packetsReceived: z(inb.packetsReceived),
          packetsLost: Math.max(0, z(inb.packetsLost)),
          jitterMs: n(inb.jitter) === null ? null : (inb.jitter as number) * 1000,
          concealedSamples: z(inb.concealedSamples),
          silentConcealedSamples: z(inb.silentConcealedSamples),
          concealmentEvents: z(inb.concealmentEvents),
          totalSamplesReceived: z(inb.totalSamplesReceived),
          jitterBufferDelay: z(inb.jitterBufferDelay),
          jitterBufferEmittedCount: z(inb.jitterBufferEmittedCount),
          audioLevel: n(inb.audioLevel),
          bytesReceived: z(inb.bytesReceived),
        }
      : null,
    outbound: out
      ? {
          packetsSent: z(out.packetsSent),
          bytesSent: z(out.bytesSent),
          remoteLossFraction: n(rin?.fractionLost),
          remoteJitterMs: n(rin?.jitter) === null ? null : (rin!.jitter as number) * 1000,
          remoteRttMs: n(rin?.roundTripTime) === null ? null : (rin!.roundTripTime as number) * 1000,
        }
      : null,
    source: src ? { audioLevel: n(src.audioLevel), echoReturnLoss: n(src.echoReturnLoss), echoReturnLossEnhancement: n(src.echoReturnLossEnhancement) } : null,
    pairRttMs: rtt === null ? null : rtt * 1000,
    codec: codecStat
      ? { mimeType: String(codecStat.mimeType ?? ''), fmtp: typeof codecStat.sdpFmtpLine === 'string' ? codecStat.sdpFmtpLine : null, clockRate: n(codecStat.clockRate), channels: n(codecStat.channels) }
      : null,
  };
}

/** Incoming voice over one interval. Null fields: nothing arrived. */
export interface InboundInterval {
  packets: number;
  lossPct: number | null;
  concealPct: number | null;
  jitterMs: number | null;
  /** Average jitter buffer delay of the samples played in the interval, ms. */
  jitterBufferMs: number | null;
  /** Bits per second received. */
  bps: number | null;
}

/** The last interval of incoming voice from two totals (prev may be null: the first reading). Pure. */
export function intervalOf(prev: AudioTotals | null, cur: AudioTotals, ms: number): InboundInterval {
  const a = prev?.inbound;
  const b = cur.inbound;
  const none: InboundInterval = { packets: 0, lossPct: null, concealPct: null, jitterMs: null, jitterBufferMs: null, bps: null };
  if (!b) return none;
  if (!a || b.packetsReceived < a.packetsReceived) return { ...none, jitterMs: b.jitterMs }; // first reading, or a new stream
  const got = b.packetsReceived - a.packetsReceived;
  if (got <= 0) return none;
  const lost = Math.max(0, b.packetsLost - a.packetsLost);
  const samples = b.totalSamplesReceived - a.totalSamplesReceived;
  const concealed = b.concealedSamples - a.concealedSamples - (b.silentConcealedSamples - a.silentConcealedSamples);
  const emitted = b.jitterBufferEmittedCount - a.jitterBufferEmittedCount;
  return {
    packets: got,
    lossPct: (100 * lost) / (lost + got),
    concealPct: samples > 0 ? Math.max(0, Math.min(100, (100 * concealed) / samples)) : null,
    jitterMs: b.jitterMs,
    jitterBufferMs: emitted > 0 ? ((b.jitterBufferDelay - a.jitterBufferDelay) / emitted) * 1000 : null,
    bps: ms > 0 ? ((b.bytesReceived - a.bytesReceived) * 8 * 1000) / ms : null,
  };
}

/** One health sample: the worse of both directions. Null fields: unknown. */
export interface HealthSample {
  lossPct: number | null;
  concealPct: number | null;
  jitterMs: number | null;
  rttMs: number | null;
}

export type HealthState = 'unknown' | 'good' | 'fair' | 'poor';

const worse = (a: number | null, b: number | null): number | null => (a === null ? b : b === null ? a : Math.max(a, b));

/** The worse of two samples, field by field. */
export function worstOf(a: HealthSample, b: HealthSample | null): HealthSample {
  if (!b) return a;
  return { lossPct: worse(a.lossPct, b.lossPct), concealPct: worse(a.concealPct, b.concealPct), jitterMs: worse(a.jitterMs, b.jitterMs), rttMs: worse(a.rttMs, b.rttMs) };
}

const reaches = (s: HealthSample, t: HealthThresholds): boolean =>
  (s.lossPct ?? 0) >= t.lossPct || (s.concealPct ?? 0) >= t.concealPct || (s.jitterMs ?? 0) >= t.jitterMs || (s.rttMs ?? 0) >= t.rttMs;

export function classify(s: HealthSample, cfg: Pick<HealthConfig, 'poor' | 'fair'>): HealthState {
  if (s.lossPct === null && s.concealPct === null && s.jitterMs === null && s.rttMs === null) return 'unknown';
  if (reaches(s, cfg.poor)) return 'poor';
  if (reaches(s, cfg.fair)) return 'fair';
  return 'good';
}

export interface CeilingChange {
  atMs: number;
  /** The voice limit in bytes per second, or null: removed. */
  bps: number | null;
  /**
   * voice-poor: lowered. voice-healthy / voice-fair: raised (fair: after the longer wait). at-floor:
   * poor, but already at the floor. movie-idle: poor, but the movie is not sending enough to be the
   * cause (nothing lowered). movie-needs: raised to the floor because the movie needs more (its lead
   * is short, or a heavy stretch is coming).
   */
  why: 'voice-poor' | 'voice-healthy' | 'voice-fair' | 'at-floor' | 'movie-idle' | 'movie-needs';
}

export interface MonitorDeps {
  now(): number;
  /** Apply the voice limit (null: none). */
  setCeiling(bps: number | null): void;
  /** What the movie is being sent at now (bytes per second), if known. */
  currentRateBps(): number | null;
  /** The ceiling without voice's limit (null: none). */
  baseCeilingBps(): number | null;
  /**
   * What the movie needs to play in real time (bytes per second), if known: the host gives the larger
   * of the file's average and the bit rate of the next minute of windows.
   */
  movieNeedsBps(): number | null;
  /** The viewer's lead (seconds of movie ready ahead of its playhead), if known. */
  leadSec?(): number | null;
  log?(type: string, data: Record<string, string | number | boolean | null>): void;
}

/** Without a base ceiling, the limit is removed once it reaches this (the scheduler's default ceiling). */
const NO_BASE_BPS = 15_000_000;

export class VoiceHealthMonitor {
  state: HealthState = 'unknown';
  last: HealthSample | null = null;
  /** The voice limit now, bytes per second (null: none). */
  ceiling: number | null = null;
  readonly history: CeilingChange[] = [];
  private poorStreak = 0;
  private goodSince: number | null = null;
  /** Not poor since (good, fair or unknown). */
  private calmSince: number | null = null;
  private lastDownAt = -Infinity;
  private lastUpAt = -Infinity;
  private recoverMul = 1;
  /** Notes already logged in this poor stretch. */
  private noted: { floor: boolean; idle: boolean } = { floor: false, idle: false };
  private readonly cfg: HealthConfig;
  private readonly deps: MonitorDeps;

  constructor(cfg: HealthConfig, deps: MonitorDeps) {
    this.cfg = cfg;
    this.deps = deps;
  }

  /**
   * The lowest the ceiling may go: what the movie needs times the larger of movieFloorFactor and what
   * rebuilds a short lead (1 + (leadTargetSec - lead) / leadRebuildSec: from an empty lead, back to the
   * target within leadRebuildSec), and never below minCeilingBps.
   */
  floorBps(): number {
    const need = this.deps.movieNeedsBps();
    if (need === null) return this.cfg.minCeilingBps;
    const lead = this.deps.leadSec?.() ?? null;
    const rebuild = lead === null ? 0 : 1 + Math.max(0, this.cfg.leadTargetSec - lead) / this.cfg.leadRebuildSec;
    return Math.max(this.cfg.minCeilingBps, need * Math.max(this.cfg.movieFloorFactor, rebuild));
  }

  get recoverWaitMs(): number {
    return this.cfg.recoverAfterMs * this.recoverMul;
  }

  push(sample: HealthSample): HealthState {
    const now = this.deps.now();
    const cfg = this.cfg;
    this.last = sample;
    const state = classify(sample, cfg);
    this.state = state;
    if (this.recoverMul > 1 && now - this.lastDownAt >= cfg.calmAfterMs) this.recoverMul = 1;
    // The movie needs more than the voice limit allows (a short lead, a heavy stretch): lift it to the floor.
    if (this.ceiling !== null) {
      const floor = this.floorBps();
      if (this.ceiling < floor) this.set(now, floor >= this.cap() ? null : floor, 'movie-needs');
    }

    if (state === 'poor') {
      this.poorStreak++;
      this.goodSince = null;
      this.calmSince = null;
      if (this.poorStreak >= cfg.poorSamplesToAct && now - this.lastDownAt >= cfg.stepDownEveryMs) this.stepDown(now);
      return state;
    }
    this.poorStreak = 0;
    this.noted = { floor: false, idle: false };
    this.calmSince ??= now;
    if (state === 'fair') this.goodSince = null;
    else this.goodSince ??= now; // good, or unknown (no voice either way: nothing to protect)
    if (this.ceiling === null || now - this.lastUpAt < cfg.stepUpEveryMs) return state;
    // Healthy for the recovery wait, or at least not poor for fairRecoverFactor times as long.
    if (this.goodSince !== null && now - this.goodSince >= this.recoverWaitMs) this.stepUp(now, 'voice-healthy');
    else if (now - this.calmSince >= this.recoverWaitMs * cfg.fairRecoverFactor) this.stepUp(now, 'voice-fair');
    return state;
  }

  private cap(): number {
    return this.deps.baseCeilingBps() ?? NO_BASE_BPS;
  }

  private stepDown(now: number): void {
    const floor = this.floorBps();
    const rate = this.deps.currentRateBps();
    const known = rate !== null && rate > 0;
    // The movie sends no more than the floor: it is not what hurts voice, and a lower ceiling would
    // only slow its next refill (after a seek). Nothing is lowered.
    if (rate !== null && rate <= floor) {
      if (!this.noted.idle) {
        this.noted.idle = true;
        this.record(now, this.ceiling, 'movie-idle');
      }
      return;
    }
    // Step from what the movie is being sent at (or the ceiling, when that is not known).
    const from = known ? Math.min(rate, this.ceiling ?? Infinity) : (this.ceiling ?? this.cap());
    const next = Math.max(floor, from * this.cfg.stepDownFactor);
    // Poor while the movie is pressing: counts as a step down for the timing (and a relapse soon after a
    // step up makes the next recovery wait longer), even at the floor, where nothing can be lowered.
    this.lastDownAt = now;
    if (now - this.lastUpAt < this.cfg.relapseWindowMs) this.recoverMul = Math.min(this.cfg.maxRecoverMul, this.recoverMul * 2);
    if (next >= (this.ceiling ?? Infinity) || (known && next >= rate)) {
      if (!this.noted.floor) {
        this.noted.floor = true;
        this.record(now, this.ceiling, 'at-floor');
      }
      return;
    }
    this.set(now, next, 'voice-poor');
  }

  private stepUp(now: number, why: 'voice-healthy' | 'voice-fair'): void {
    const next = this.ceiling! * this.cfg.stepUpFactor;
    this.lastUpAt = now;
    this.set(now, next >= this.cap() ? null : next, why);
  }

  private set(now: number, bps: number | null, why: CeilingChange['why']): void {
    this.ceiling = bps === null ? null : Math.round(bps);
    this.deps.setCeiling(this.ceiling);
    this.record(now, this.ceiling, why);
  }

  private record(now: number, bps: number | null, why: CeilingChange['why']): void {
    this.history.push({ atMs: now, bps, why });
    if (this.history.length > 200) this.history.shift();
    this.deps.log?.('voice-ceiling', { why, mbps: bps === null ? null : Math.round((bps * 8) / 1e4) / 100, loss: this.last?.lossPct ?? null, conceal: this.last?.concealPct ?? null, jitter: this.last?.jitterMs ?? null });
  }

  /** Lifts the limit at once (leaving the room, voice off). */
  reset(): void {
    if (this.ceiling !== null) this.set(this.deps.now(), null, 'voice-healthy');
    this.poorStreak = 0;
    this.goodSince = null;
    this.calmSince = null;
    this.state = 'unknown';
  }
}
