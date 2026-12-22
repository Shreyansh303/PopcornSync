// Unexpected errors (F7): a short memory of them for "Copy details", and the word that the page can't go
// on. An error is made safe the moment it is caught: its kind, a message only where the words are fixed
// ones, and where in this app's own scripts it came from. Nothing else of it is kept.

/** The same error this often within REPEAT_MS has stopped something. */
export const REPEAT_LIMIT = 5;
export const REPEAT_MS = 10_000;
const MAX_KEPT = 30;
const MAX_WHERE = 8;

export type ErrorSource = 'error' | 'rejection' | 'render' | 'room' | 'player' | 'repeated';

export interface SafeError {
  time: string;
  source: ErrorSource;
  name: string;
  /** Empty unless the words are known ones. */
  message: string;
  /** script:line:column, nearest first. */
  where: string[];
}

/** Names of errors: the language's, the browser's and this app's. */
const NAMES = new Set([
  'Error', 'TypeError', 'RangeError', 'ReferenceError', 'SyntaxError', 'EvalError', 'URIError', 'AggregateError',
  'AbortError', 'NotAllowedError', 'QuotaExceededError', 'InvalidStateError', 'NotFoundError', 'NotReadableError',
  'NotSupportedError', 'EncodingError', 'SecurityError', 'OperationError', 'NetworkError', 'TimeoutError', 'DataError',
  'UnknownError', 'NoModificationAllowedError', 'TypeMismatchError', 'InvalidAccessError', 'InvalidModificationError',
  'PlayerError', 'RemoteError', 'StreamChangedError',
]);

/** Messages with nothing in them that a person typed, or that names a file. Each is matched whole. */
const MESSAGES: RegExp[] = [
  /^Maximum update depth exceeded\b.*$/,
  /^Maximum call stack size exceeded$/,
  /^Cannot read properties of (undefined|null)\b.*$/,
  /^Failed to fetch$/,
  /^network error$/,
  /^The quota has been exceeded\.$/,
  /^SourceBuffer append failed \(the browser rejected the media data\)\.$/,
  /^Video element error [0-9](: .*)?$/,
  /^Minified React error #[0-9]{1,4}(;.*)?$/,
];
/** What of a matched message is kept: the fixed part only. */
const fixedPart = (message: string): string =>
  message.replace(/^(Cannot read properties of (?:undefined|null)).*$/s, '$1')
    .replace(/^(Video element error [0-9]):.*$/s, '$1')
    .replace(/^(Minified React error #[0-9]+).*$/s, '$1')
    .replace(/^(Maximum update depth exceeded).*$/s, '$1');

export function safeMessage(message: unknown): string {
  if (typeof message !== 'string') return '';
  const line = message.split('\n')[0]!;
  return MESSAGES.some((re) => re.test(line)) ? fixedPart(line) : '';
}

/** A build's file (name-hash.js) or a source module of the dev server, on this page's own origin. */
const SCRIPT = /\/(?:assets\/([A-Za-z0-9_]{1,40}-[A-Za-z0-9_-]{8}\.js)|src\/(?:[a-z]{1,12}\/){0,4}([A-Za-z]{1,40}\.tsx?))(?:\?[^:\s)]*)?:(\d{1,7}):(\d{1,7})\)?\s*$/;

export function safeStack(stack: unknown, origin: string): string[] {
  if (typeof stack !== 'string' || !origin) return [];
  const out: string[] = [];
  for (const line of stack.split('\n')) {
    if (!/^\s*at /.test(line) || !line.includes(`${origin}/`)) continue;
    const m = SCRIPT.exec(line);
    if (m) out.push(`${m[1] ?? m[2]}:${m[3]}:${m[4]}`);
    if (out.length === MAX_WHERE) break;
  }
  return out;
}

export function safeError(e: unknown, source: ErrorSource, origin: string, time: string): SafeError {
  const o = (typeof e === 'object' && e !== null ? e : {}) as { name?: unknown; message?: unknown; stack?: unknown };
  return {
    time,
    source,
    name: typeof o.name === 'string' && NAMES.has(o.name) ? o.name : 'Error',
    message: safeMessage(typeof e === 'string' ? e : o.message),
    where: safeStack(o.stack, origin),
  };
}

export interface ErrorsWorld {
  now(): number;
  origin: string;
}

export class Errors {
  private readonly items: SafeError[] = [];
  private readonly seen = new Map<string, number[]>();
  private readonly listeners = new Set<(e: SafeError) => void>();
  /** Set once the page can't go on. */
  fatal: SafeError | null = null;
  private readonly world: ErrorsWorld;

  constructor(world: ErrorsWorld) {
    this.world = world;
  }

  list(): readonly SafeError[] {
    return this.items;
  }

  /** Remembered only. */
  note(e: unknown, source: ErrorSource): SafeError {
    const safe = safeError(e, source, this.world.origin, new Date(this.world.now()).toISOString());
    this.items.push(safe);
    if (this.items.length > MAX_KEPT) this.items.shift();
    return safe;
  }

  /** Something the page needs has stopped. */
  stop(e: unknown, source: ErrorSource): void {
    const safe = this.note(e, source);
    if (this.fatal) return;
    this.fatal = safe;
    for (const fn of this.listeners) fn(safe);
  }

  /**
   * An error nobody caught. One alone is not proof that anything stopped, so it is only remembered; the
   * same one from this app's scripts again and again is.
   */
  uncaught(e: unknown, source: 'error' | 'rejection'): void {
    const safe = this.note(e, source);
    // Cut-off plays, refused presses and the network's own trouble are not this page breaking.
    if (!safe.where.length || ['AbortError', 'NotAllowedError', 'NetworkError'].includes(safe.name)) return;
    const key = `${safe.name} ${safe.where[0]}`;
    const now = this.world.now();
    const times = [...(this.seen.get(key) ?? []).filter((at) => now - at < REPEAT_MS), now];
    this.seen.set(key, times);
    if (times.length >= REPEAT_LIMIT) this.stop(e, 'repeated');
  }

  onStop(fn: (e: SafeError) => void): () => void {
    this.listeners.add(fn);
    if (this.fatal) fn(this.fatal);
    return () => this.listeners.delete(fn);
  }
}

/** So many times within a window of time: a player that fails again and again. */
export class Repeats {
  private times: number[] = [];
  private readonly limit: number;
  private readonly windowMs: number;

  constructor(limit: number, windowMs: number) {
    this.limit = limit;
    this.windowMs = windowMs;
  }

  /** Counts one at `now`; true when that makes it too many. */
  add(now: number): boolean {
    this.times = [...this.times.filter((at) => now - at < this.windowMs), now];
    return this.times.length >= this.limit;
  }
}

/** One for the page. */
export const pageErrors = new Errors({ now: () => Date.now(), origin: typeof location === 'undefined' ? '' : location.origin });

/** Listens for what nobody caught. */
export function listenForErrors(target: Window = window, errors = pageErrors): void {
  target.addEventListener('error', (e) => {
    // Without an error object there is nothing to say where from (a ResizeObserver's complaint).
    if (e.error) errors.uncaught(e.error, 'error');
  });
  target.addEventListener('unhandledrejection', (e) => errors.uncaught(e.reason, 'rejection'));
}
