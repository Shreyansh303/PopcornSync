// Voice: two-way talk beside the movie. See app/README.md, "Voice".
import type { ExtensionValidator } from '../net/protocol.ts';
import { AudioElementOutput, BrowserLevels, browserMediaDevices, browserPermission, localStore, systemEchoWorks, tabKeys } from './browser.ts';
import { VOICE_EXTENSIONS } from './messages.ts';
import { Microphone } from './mic.ts';
import { VoiceSession, type VoiceSessionOptions } from './session.ts';

export { DEFAULT_VOICE_CONFIG } from './config.ts';
export type { HealthConfig, SpeakingConfig, VoiceConfig } from './config.ts';
export { classify, intervalOf, readAudioStats, VoiceHealthMonitor, worstOf } from './health.ts';
export type { AudioTotals, CeilingChange, HealthSample, HealthState, InboundInterval } from './health.ts';
export { parseVoiceMessage, VOICE_EXTENSIONS, VOICE_TYPE } from './messages.ts';
export type { MicState, VoiceMessage } from './messages.ts';
export { Microphone, micConstraints } from './mic.ts';
export type { DeviceInfo, KeyStore, MediaDevicesLike } from './mic.ts';
export { SpeakingDetector } from './speaking.ts';
export { leadSec, upcomingBps } from './movie.ts';
export { VoiceSession } from './session.ts';
export type { Levels, LevelMeter, MovieElementLike, VoiceOutput, VoiceRoom, VoiceStats } from './session.ts';
export { installVoiceHook } from './hook.ts';
export { AudioElementOutput, BrowserLevels } from './browser.ts';

/** Other extension maps plus the voice message, for RoomOptions.extensions. */
export function withVoice(other: ReadonlyMap<string, ExtensionValidator>): ReadonlyMap<string, ExtensionValidator> {
  return new Map([...other, ...VOICE_EXTENSIONS]);
}

/** A VoiceSession on the real browser microphone and an <audio> output; null when the browser has no microphone API. */
export function startBrowserVoice(opts: Omit<VoiceSessionOptions, 'mic' | 'output' | 'levels' | 'store' | 'tab'>): VoiceSession | null {
  const md = browserMediaDevices();
  if (!md) return null;
  const mic = new Microphone(md, { store: localStore, permission: browserPermission, systemEcho: systemEchoWorks() });
  return new VoiceSession({ ...opts, mic, output: new AudioElementOutput(), levels: new BrowserLevels(), store: localStore, tab: tabKeys });
}
