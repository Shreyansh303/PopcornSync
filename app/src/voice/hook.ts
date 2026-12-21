// window.popcornVoice: the voice stats hook for checks from a script (T17).
//
//   popcornVoice.stats()            VoiceStats: mic state and processing, muted, both people's speaking
//                                   flags and levels, sending/receiving, the sender's priority, incoming
//                                   voice over the last second (loss, concealment, jitter, jitter buffer),
//                                   outgoing totals and rate, the other side's report on what it receives,
//                                   codec and fmtp, echo numbers when the browser gives them, the round
//                                   trip, health state, the voice ceiling on the movie and its history.
//   popcornVoice.setMuted(b)        Mute or unmute this side (as the M key does).
//   popcornVoice.setOutputMuted(b)  Silence the other person's voice here (checks), volume untouched.
//   popcornVoice.netLog()           The room's log (voice-* entries included).
import type { LogEntry } from '../net/log.ts';
import type { VoiceSession, VoiceStats } from './session.ts';

export interface VoiceHook {
  stats(): VoiceStats;
  setMuted(muted: boolean): void;
  setOutputMuted(muted: boolean): void;
  netLog(): LogEntry[];
}

declare global {
  interface Window {
    popcornVoice?: VoiceHook;
  }
}

/** Installs window.popcornVoice for this session; returns the uninstall. */
export function installVoiceHook(session: VoiceSession): () => void {
  const hook: VoiceHook = {
    stats: () => session.stats(),
    setMuted: (m) => session.setMuted(m),
    setOutputMuted: (m) => session.setOutputMuted(m),
    netLog: () => session.room.log.entries().map((e) => ({ ...e })),
  };
  if (typeof window !== 'undefined') window.popcornVoice = hook;
  return () => {
    if (typeof window !== 'undefined' && window.popcornVoice === hook) delete window.popcornVoice;
  };
}
