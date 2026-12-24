// "Copy details" (F7 and Settings): one block of text for whoever maintains the site. It is built from a
// list of what may be in it, never by taking things out: a field that is not on the list is not looked at.
// So no key, passphrase, name, chat text, movie or subtitle name, path, address, link candidate or
// microphone name can be in it. A word is only written when it is one of a fixed set, or a number.
import { type SafeError, safeMessage } from './errors.ts';

/** What a value may be: a number, a yes or no, one of these words, or a shape with nothing free in it. */
type Rule = 'num' | 'bool' | 'codec' | readonly string[] | { readonly [key: string]: Rule };

const PHASES = ['idle', 'waiting', 'connecting', 'connected', 'reconnecting', 'room-full', 'shut', 'elsewhere', 'taken-over', 'left'] as const;
const ROLES = ['host', 'viewer'] as const;
const SYNC_PHASES = ['paused', 'playing', 'starting', 'countdown', 'seeking', 'catching-up', 'reconnecting', 'dropped-out', 'ended'] as const;
const PLAYER_STATES = ['loading', 'playing', 'paused', 'waiting', 'seeking', 'ended', 'error'] as const;
const MIC = ['idle', 'asking', 'on', 'blocked', 'no-device', 'busy', 'error', 'lost'] as const;
const FAMILIES = ['IPv4', 'IPv6', 'mDNS', 'unknown'] as const;

const NIGHT: Rule = {
  seat: ['maker', 'joiner'], role: ROLES, stage: ['lobby', 'countdown', 'watching', 'ended'], linked: 'bool', synced: 'bool',
  startedBy: ['you', 'them'], checking: 'bool', ready: { you: 'bool', them: 'bool' }, canPlay: { you: 'bool', them: 'bool' },
  notice: ['noMovie', 'wrongFile'], needPress: 'bool', mic: MIC, muted: 'bool', deaf: 'bool', theirDeaf: 'bool',
  movie: { durationSec: 'num', width: 'num', height: 'num', frameRate: 'num', bitrate: 'num', hdr: 'bool', channels: 'num', videoCodec: 'codec', audioCodec: 'codec' },
  speed: { testing: 'bool', measured: 'num', need: 'num', slow: 'bool' },
  full: { need: 'num', free: 'num' }, theirFull: 'bool', deleted: 'bool',
  failure: { reason: ['unreadable', 'format', 'dv', 'audio', 'cant'], durationSec: 'num', width: 'num', height: 'num', channels: 'num' },
};

const ROOM: Rule = {
  phase: PHASES, attempt: 'num', relays: { open: 'num', total: 'num' },
  connection: { family: FAMILIES, relayed: 'bool', currentRttMs: 'num' },
  controlPriority: ['very-low', 'low', 'medium', 'high'], linkNumber: 'num',
  link: {
    rttMs: 'num', rttMaxMs: 'num', sendBps: 'num', recvBps: 'num', bufferedAmount: 'num', controlBufferedAmount: 'num', maxBufferedSeen: 'num',
    pacingBps: 'num', inFlightBytes: 'num', deliveryBps: 'num', minRttMs: 'num', queueMs: 'num', queueLength: 'num', queuedBytes: 'num',
    outstandingRequests: 'num', assemblingBytes: 'num', windowsSent: 'num', windowsReceived: 'num', controlDropped: 'num', silentMs: 'num',
  },
};

const SYNC: Rule = {
  role: ROLES, positionSec: 'num', expectedSec: 'num', moving: 'bool', rate: 'num', phase: SYNC_PHASES, linked: 'bool', clockReady: 'bool',
  offsetMs: 'num', errorBoundMs: 'num', minRttMs: 'num', rateNudges: 'num', hardSeeks: 'num', driftSeeks: 'num', resyncs: 'num', mismatches: 'num',
  gap: { lastMs: 'num', samples: 'num', p50Ms: 'num', p95Ms: 'num', maxMs: 'num' },
  peer: { posSec: 'num', moving: 'bool', ageMs: 'num' },
};

/** The viewer's numbers (ViewerSession.stats) and the host's (LocalPlayer.report) side by side. */
const PLAYER: Rule = {
  state: { state: PLAYER_STATES }, movieTimeSec: 'num', durationSec: 'num',
  cache: { storage: ['opfs', 'memory'], bytes: 'num', windows: 'num', capBytes: 'num', evictions: 'num', skipped: 'num', hits: 'num', misses: 'num', writes: 'num' },
  remote: { requested: 'num', received: 'num', bytesReceived: 'num', resent: 'num', cancelled: 'num', errors: 'num', inFlight: 'num', queued: 'num' },
  source: { fromCache: 'num', fromHost: 'num' },
  prefetch: { started: 'num', cancelled: 'num', failed: 'num', noRoom: 'num' },
  support: { hevcOk: 'bool', hdrOk: 'bool', audioOk: 'bool' },
  windows: {
    produced: 'num', avgProduceMs: 'num', avgRealtimeFactor: 'num', audioChunks: 'num', ffmpegEncodes: 'num', ffmpegFailures: 'num',
    ffmpegTimeouts: 'num', ffmpegRecycles: 'num', ffmpegWorkersStarted: 'num', ctoViolations: 'num',
  },
  playback: { movieTimeSec: 'num', paused: 'bool', readyState: 'num', droppedFrames: 'num', totalFrames: 'num' },
  memory: { videoBytesAheadInSourceBuffer: 'num', quotaExceededErrors: 'num', jsHeapUsedBytes: 'num' },
};

const VOICE: Rule = {
  mic: MIC, micFallback: 'bool', muted: 'bool', deaf: 'bool', linked: 'bool', sending: 'bool', receiving: 'bool', rttMs: 'num', attaches: 'num',
  peer: { mic: MIC, muted: 'bool', deaf: 'bool' },
  inbound: { lossPct: 'num', concealPct: 'num', jitterMs: 'num', jitterBufferMs: 'num', bps: 'num', packetsReceived: 'num' },
  outbound: { bps: 'num', packetsSent: 'num' },
  health: { state: ['unknown', 'good', 'fair', 'poor'], ceilingBps: 'num', floorBps: 'num', effectiveBps: 'num' },
  volumes: { voice: 'num', movie: 'num' },
};

const SCREEN: Rule = {
  role: ['sharing', 'watching'], live: 'bool', sound: 'bool', surface: ['browser', 'window', 'monitor'], problem: ['blocked', 'failed'], heard: 'bool', attempts: 'num',
  state: ['new', 'connecting', 'connected', 'disconnected', 'failed', 'closed'],
  asked: { size: 'num', fps: 'num' },
  picture: { width: 'num', height: 'num', fps: 'num', bps: 'num', limit: ['none', 'cpu', 'bandwidth', 'other'], codec: ['H264', 'VP8', 'VP9', 'AV1', 'H265'], hardware: 'bool', workMs: 'num' },
};

const CHAT: Rule = { sent: 'num', acked: 'num', resent: 'num', duplicates: 'num', rejected: 'num', pending: 'num', count: 'num', linked: 'bool', storageFailed: 'bool' };

/** The room's log: these events, with these facts about them. */
const LOG_TYPES = [
  'attempt', 'channel-error', 'door-answer', 'door-answered', 'door-failed', 'door-said', 'door-visitor', 'connection-kind', 'connection-state', 'control-dropped', 'control-send-error', 'control-too-long', 'elsewhere',
  'error', 'gave-way', 'hello-slow', 'joined', 'left', 'link-closed', 'link-lost', 'listener-error', 'near', 'peer-arrived', 'peer-connected',
  'peer-error', 'peer-left', 'peer-left-signaling', 'relay-list', 'relay-wake', 'relays', 'relays-back', 'relays-ignored', 'retry-held', 'retrying',
  'room-full', 'room-full-retry', 'seat-kept', 'send-error', 'signaling-error', 'status', 'taken-over', 'use-this-tab', 'version-mismatch',
  'voice-attach', 'voice-deaf', 'voice-error', 'voice-mic', 'voice-mute', 'voice-priority', 'voice-remote', 'voice-send',
];
const LOG_DATA: Readonly<Record<string, Rule>> = {
  n: 'num', count: 'num', attempt: 'num', inMs: 'num', afterMs: 'num', ms: 'num', open: 'num', total: 'num', ours: 'num', theirs: 'num',
  letIn: 'bool', answer: ['yes', 'no', 'wait'],
  relayed: 'bool', restored: 'bool', muted: 'bool', deaf: 'bool', track: 'bool', fallback: 'bool',
  role: ROLES, phase: PHASES, family: FAMILIES, side: ['rejected-us', 'rejected-other'],
  state: [...MIC, 'new', 'connecting', 'connected', 'disconnected', 'failed', 'closed', 'no', 'there', 'blocked'],
  code: ['peer-connect-failed', 'join-error', 'password-mismatch', 'relay-error', 'unknown'],
  where: ['signaling.leave', 'getStats', 'send', 'movie-sink'],
  reason: ['no key', 'could not be checked', 'the signature does not fit', 'shows something else than announced', 'bye', 'lost', 'replaced', 'room-full'],
  how: ['addTrack', 'replaceTrack', 'none'],
};

const CODEC = /^(?:(?:hvc1|hev1|mp4a|avc1|vp09|av01)(?:\.[A-Z]?[0-9A-F]{1,8}[MH]?){0,8}|ec-3|ac-3)$/;

function value(rule: Rule, v: unknown): string | null {
  if (rule === 'num') return typeof v === 'number' && Number.isFinite(v) ? String(Math.round(v * 1000) / 1000) : null;
  if (rule === 'bool') return typeof v === 'boolean' ? String(v) : null;
  if (rule === 'codec') return typeof v === 'string' && CODEC.test(v) ? v : null;
  return typeof v === 'string' && (rule as readonly string[]).includes(v) ? v : null;
}

/** "key=value" for what of `source` is on the list, nested keys joined with dots. */
export function pick(rules: Rule, source: unknown, prefix = ''): string[] {
  if (typeof source !== 'object' || source === null) return [];
  const out: string[] = [];
  for (const [key, rule] of Object.entries(rules as Record<string, Rule>)) {
    const v = (source as Record<string, unknown>)[key];
    if (typeof rule === 'object' && !Array.isArray(rule)) out.push(...pick(rule, v, `${prefix}${key}.`));
    else {
      const text = value(rule, v);
      if (text !== null) out.push(`${prefix}${key}=${text}`);
    }
  }
  return out;
}

/** The browser and the system, as numbers only. */
export function platform(userAgent: string): { browser: string; system: string } {
  const edge = /\bEdg\/(\d{1,4}(?:\.\d{1,6}){0,3})/.exec(userAgent);
  const chrome = /\bChrome\/(\d{1,4}(?:\.\d{1,6}){0,3})/.exec(userAgent);
  const windows = /Windows NT (\d{1,3}\.\d{1,3})/.exec(userAgent);
  const mac = /Mac OS X (\d{1,3}(?:[._]\d{1,3}){0,2})/.exec(userAgent);
  return {
    browser: edge ? `Edge ${edge[1]}` : chrome ? `Chrome ${chrome[1]}` : 'other',
    system: windows ? `Windows NT ${windows[1]}` : mac ? `macOS ${mac[1]!.replace(/_/g, '.')}` : /Linux/.test(userAgent) ? 'Linux' : 'other',
  };
}

export type DetailStage = 'setup' | 'lobby' | 'countdown' | 'watching' | 'ended';

export interface DetailsInput {
  time: Date;
  userAgent: string;
  stage: DetailStage;
  night?: unknown;
  network?: { room: unknown; log: readonly { at: number; type: string; data?: Record<string, unknown> }[] } | null;
  sync?: unknown;
  player?: unknown;
  voice?: unknown;
  screen?: unknown;
  chat?: unknown;
  errors: readonly SafeError[];
}

const LOG_LINES = 150;
const WHERE = /^(?:[A-Za-z0-9_]{1,40}-[A-Za-z0-9_-]{8}\.js|[A-Za-z]{1,40}\.tsx?):\d{1,7}:\d{1,7}$/;
const ISO = /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d(\.\d+)?Z$/;
const SOURCES = ['error', 'rejection', 'render', 'room', 'player', 'repeated'];

function errorLines(e: SafeError): string[] {
  const name = /^[A-Za-z]{0,30}Error$/.test(e.name) ? e.name : 'Error';
  const message = safeMessage(e.message);
  return [
    `${ISO.test(e.time) ? e.time : '-'} ${SOURCES.includes(e.source) ? e.source : '-'} ${name}${message ? `: ${message}` : ''}`,
    ...e.where.filter((w) => WHERE.test(w)).map((w) => `    at ${w}`),
  ];
}

export function detailsText(input: DetailsInput): string {
  const { browser, system } = platform(input.userAgent);
  const out = ['PopcornSync details', `time=${input.time.toISOString()}`, `browser=${browser}`, `system=${system}`, `stage=${input.stage}`];
  const section = (title: string, lines: string[]) => {
    if (lines.length) out.push('', `[${title}]`, ...lines);
  };
  section('night', pick(NIGHT, input.night));
  section('room', pick(ROOM, input.network?.room));
  section('sync', pick(SYNC, input.sync));
  section('player', pick(PLAYER, input.player));
  section('voice', pick(VOICE, input.voice));
  section('screen', pick(SCREEN, input.screen));
  section('chat', pick(CHAT, input.chat));
  section('errors', input.errors.flatMap(errorLines));
  section('log', (input.network?.log ?? []).slice(-LOG_LINES).map((e) => {
    const type = LOG_TYPES.includes(e.type) ? e.type : 'other';
    const data = Object.entries(e.data ?? {}).flatMap(([key, v]) => {
      const rule = Object.prototype.hasOwnProperty.call(LOG_DATA, key) ? LOG_DATA[key]! : null;
      const text = rule === null ? null : value(rule, v);
      return text === null ? [] : [`${key}=${text}`];
    });
    return [value('num', e.at) ?? '-', type, ...data].join(' ');
  }));
  return `${out.join('\n')}\n`;
}
