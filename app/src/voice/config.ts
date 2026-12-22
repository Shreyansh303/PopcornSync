// Voice settings and thresholds in one place, so tests and checks can change them.

export interface SpeakingConfig {
  /** Level (0..1, linear amplitude; 0.02 is about -34 dB) at or above which someone is talking. */
  onLevel: number;
  /** Below this level for holdMs, they stopped (about -40 dB). */
  offLevel: number;
  holdMs: number;
}

export interface HealthThresholds {
  /** Packets lost, percent of the interval's packets. */
  lossPct: number;
  /** Samples concealed (made up by the decoder, silence not counted), percent of the interval's samples. */
  concealPct: number;
  /** Interarrival jitter, ms. */
  jitterMs: number;
  /** Round trip, ms. */
  rttMs: number;
}

export interface HealthConfig {
  /** Any of these reached: voice is poor. */
  poor: HealthThresholds;
  /** Any of these reached (and nothing poor): fair. Fair neither lowers nor raises the ceiling. */
  fair: HealthThresholds;
  /** Poor this many samples in a row (one a second) before the movie's ceiling comes down. */
  poorSamplesToAct: number;
  /** Each step down multiplies the ceiling by this. */
  stepDownFactor: number;
  /** At most one step down per this long (time to see the effect). */
  stepDownEveryMs: number;
  /** Healthy this long before the first step up... */
  recoverAfterMs: number;
  /** ...then up by this factor... */
  stepUpFactor: number;
  /** ...at most this often. Once at or above the base ceiling, the voice limit is removed. */
  stepUpEveryMs: number;
  /** Voice poor again within this long of a step up: the next recovery waits twice as long (up to maxRecoverMul). */
  relapseWindowMs: number;
  maxRecoverMul: number;
  /** The recovery wait goes back to normal after this long without a step down. */
  calmAfterMs: number;
  /** Fair (not poor, not good) this many times the recovery wait also steps the ceiling up, so a link that stays fair gets it back. */
  fairRecoverFactor: number;
  /** The ceiling never goes below this (bytes per second), whatever the movie. */
  minCeilingBps: number;
  /** The movie's floor: what it needs times at least this, so the viewer's prefetch keeps its lead. */
  movieFloorFactor: number;
  /**
   * The viewer's lead target (its prefetch range, 60 s) and how fast a short lead must be rebuilt: the
   * floor's factor is at least 1 + (leadTargetSec - lead) / leadRebuildSec (3x from an empty lead).
   */
  leadTargetSec: number;
  leadRebuildSec: number;
  /** The other side's health report counts while younger than this. */
  peerReportMaxAgeMs: number;
}

export interface VoiceConfig {
  speaking: SpeakingConfig;
  health: HealthConfig;
  /** Stats (health, readout) every this often. */
  statsEveryMs: number;
  /** Levels and speaking every this often. */
  levelEveryMs: number;
  /** Mic and mute state message resent this often (besides on change and on every link). */
  stateEveryMs: number;
  /** The viewer adds its track this long after a link comes up, so the two offers seldom cross. What it hears meanwhile plays that much late at first. */
  viewerAttachDelayMs: number;
}

export const DEFAULT_VOICE_CONFIG: VoiceConfig = {
  speaking: { onLevel: 0.02, offLevel: 0.01, holdMs: 400 },
  health: {
    poor: { lossPct: 5, concealPct: 5, jitterMs: 50, rttMs: 600 },
    fair: { lossPct: 2, concealPct: 2, jitterMs: 30, rttMs: 350 },
    poorSamplesToAct: 2,
    stepDownFactor: 0.7,
    stepDownEveryMs: 3000,
    recoverAfterMs: 15_000,
    stepUpFactor: 1.25,
    stepUpEveryMs: 5000,
    relapseWindowMs: 30_000,
    maxRecoverMul: 8,
    calmAfterMs: 120_000,
    fairRecoverFactor: 3,
    minCeilingBps: 500_000, // 4 Mbps
    movieFloorFactor: 1.5,
    leadTargetSec: 60,
    leadRebuildSec: 30,
    peerReportMaxAgeMs: 3500,
  },
  statsEveryMs: 1000,
  levelEveryMs: 100,
  stateEveryMs: 5000,
  viewerAttachDelayMs: 150,
};
