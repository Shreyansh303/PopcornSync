// In-memory event log and the downloadable JSON file. The passphrase is never passed in here: the
// session hands the log only the room name, so it cannot end up in the file or the summary.

import type { PairInfo } from './candidates.ts';
import type { Sample, TestSummary } from './summary.ts';

export type LogValue = string | number | boolean | null | LogValue[] | { [k: string]: LogValue };

export interface LogEvent {
  /** Epoch ms. */
  at: number;
  /** Seconds since the log started. */
  t: number;
  type: string;
  data?: { [k: string]: LogValue };
}

export const MAX_EVENTS = 20000;
export const MAX_SAMPLES = 6 * 3600;

export class EventLog {
  readonly startedAt: number;
  readonly events: LogEvent[] = [];
  dropped = 0;

  constructor(now = Date.now()) {
    this.startedAt = now;
  }

  push(type: string, data?: { [k: string]: LogValue }, now = Date.now()): LogEvent {
    const e: LogEvent = { at: now, t: Math.round(now - this.startedAt) / 1000, type, ...(data ? { data } : {}) };
    if (this.events.length >= MAX_EVENTS) {
      this.events.splice(0, 1000);
      this.dropped += 1000;
    }
    this.events.push(e);
    return e;
  }
}

export interface TestEntry {
  summary: TestSummary;
  /** The other side's summary, sent over the control channel when the test ended (receiver's verdict, for the sender). */
  peerSummary: TestSummary | null;
}

export interface LogFile {
  format: 'popcornsync-connection-log';
  version: 1;
  createdAt: string;
  page: string;
  userAgent: string;
  /** Only whether a passphrase was set, never the passphrase. */
  join: { room: string | null; passphraseSet: boolean } | null;
  selfId: string | null;
  settings: { [k: string]: LogValue };
  tests: TestEntry[];
  pairs: Record<string, PairInfo>;
  events: LogEvent[];
  eventsDropped: number;
  samples: Sample[];
}

export interface LogParts {
  log: EventLog;
  page: string;
  userAgent: string;
  room: string | null;
  passphraseSet: boolean;
  selfId: string | null;
  settings: { [k: string]: LogValue };
  tests: TestEntry[];
  pairs: Record<string, PairInfo>;
  samples: Sample[];
  now?: number;
}

export function buildLogFile(p: LogParts): LogFile {
  return {
    format: 'popcornsync-connection-log',
    version: 1,
    createdAt: new Date(p.now ?? Date.now()).toISOString(),
    page: p.page,
    userAgent: p.userAgent,
    join: p.room === null ? null : { room: p.room, passphraseSet: p.passphraseSet },
    selfId: p.selfId,
    settings: p.settings,
    tests: p.tests,
    pairs: p.pairs,
    events: p.log.events,
    eventsDropped: p.log.dropped,
    samples: p.samples,
  };
}

export function logFileName(now = new Date()): string {
  const iso = now.toISOString().replace(/[:]/g, '-').replace(/\.\d+Z$/, 'Z');
  return `popcornsync-connection-log-${iso}.json`;
}
