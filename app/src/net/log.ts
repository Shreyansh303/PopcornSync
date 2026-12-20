// Bounded in-memory event log for the dev panel and exported diagnostics. Callers never put the
// passphrase in it (Room never has it in scope when logging).

export type LogValue = string | number | boolean | null;

export interface LogEntry {
  /** Milliseconds since the log was created. */
  at: number;
  /** Wall clock, ISO 8601. */
  time: string;
  type: string;
  data?: Record<string, LogValue>;
}

export class NetLog {
  private readonly items: LogEntry[] = [];
  private readonly start: number;
  private readonly now: () => number;
  private readonly max: number;

  constructor(now: () => number, max = 500) {
    this.now = now;
    this.max = max;
    this.start = now();
  }

  push(type: string, data?: Record<string, LogValue>): LogEntry {
    const e: LogEntry = { at: Math.round(this.now() - this.start), time: new Date().toISOString(), type };
    if (data) e.data = data;
    this.items.push(e);
    if (this.items.length > this.max) this.items.splice(0, this.items.length - this.max);
    return e;
  }

  entries(): readonly LogEntry[] {
    return this.items;
  }
}
