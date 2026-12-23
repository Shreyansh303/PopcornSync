// The `voice` extension message (control channel, JSON):
//   state:  this side's microphone state, whether it is muted, and whether it is deafened (muted and hearing no voice;
//           left out by older versions of the page). Sent on every change, on every
//           (re)connect and every few seconds; the latest one counts (the control channel is ordered,
//           and a new link only carries messages sent after it came up). The other side shows "{name} is muted" from it, and
//           never shows them talking while muted.
//   health: how this side's incoming voice is doing over the last second (loss, concealment, jitter,
//           jitter buffer delay). Sent once a second while voice arrives, so the side that sends the
//           movie sees how its outgoing voice is received and can slow the movie down. The viewer adds
//           its lead (seconds of movie ready ahead), so the host never slows the movie below what
//           rebuilds it.
import type { ExtensionValidator } from '../net/protocol.ts';

export const VOICE_TYPE = 'voice' as const;

export type MicState = 'idle' | 'asking' | 'on' | 'blocked' | 'no-device' | 'lost' | 'busy' | 'error';
export const MIC_STATES: readonly MicState[] = ['idle', 'asking', 'on', 'blocked', 'no-device', 'lost', 'busy', 'error'];

export interface VoiceStateMsg {
  v: 1;
  t: typeof VOICE_TYPE;
  k: 'state';
  muted: boolean;
  mic: MicState;
  deaf?: boolean;
}

export interface VoiceHealthMsg {
  v: 1;
  t: typeof VOICE_TYPE;
  k: 'health';
  /** Percent of packets lost in the last interval, or null when nothing arrived. */
  loss: number | null;
  /** Percent of samples concealed (not counting silence). */
  conceal: number | null;
  jitter: number | null;
  /** Average jitter buffer delay, ms. */
  jb: number | null;
  /** The viewer: seconds of movie ready ahead of its playhead (its prefetch lead), when watching. */
  lead?: number | null;
}

export type VoiceMessage = VoiceStateMsg | VoiceHealthMsg;

const num = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
const numOrNull = (x: unknown, hi: number): x is number | null => x === null || num(x, 0, hi);

/** The message, or null when malformed. Never throws. */
export function parseVoiceMessage(m: unknown): VoiceMessage | null {
  if (typeof m !== 'object' || m === null) return null;
  const r = m as Record<string, unknown>;
  if (r.t !== VOICE_TYPE) return null;
  if (r.k === 'state') {
    if (typeof r.muted !== 'boolean') return null;
    if (typeof r.mic !== 'string' || !MIC_STATES.includes(r.mic as MicState)) return null;
    if (r.deaf !== undefined && typeof r.deaf !== 'boolean') return null;
    const msg: VoiceStateMsg = { v: 1, t: VOICE_TYPE, k: 'state', muted: r.muted, mic: r.mic as MicState };
    if (r.deaf !== undefined) msg.deaf = r.deaf;
    return msg;
  }
  if (r.k === 'health') {
    if (!numOrNull(r.loss, 100) || !numOrNull(r.conceal, 100) || !numOrNull(r.jitter, 1e6) || !numOrNull(r.jb, 1e6)) return null;
    if (r.lead !== undefined && !numOrNull(r.lead, 1e6)) return null;
    const msg: VoiceHealthMsg = { v: 1, t: VOICE_TYPE, k: 'health', loss: r.loss, conceal: r.conceal, jitter: r.jitter, jb: r.jb };
    if (r.lead !== undefined) msg.lead = r.lead;
    return msg;
  }
  return null;
}

/** Register in RoomOptions.extensions (together with the others: see voiceExtensions in index.ts). */
export const VOICE_EXTENSIONS: ReadonlyMap<string, ExtensionValidator> = new Map<string, ExtensionValidator>([[VOICE_TYPE, (m) => parseVoiceMessage(m) !== null]]);
