// The small slice of RTCDataChannel the net layer uses, so the same code runs on a real channel and on
// the in-memory fake (fakeChannel.ts). Plus a clock and a tiny typed emitter shared by the modules.

export type ChannelState = 'connecting' | 'open' | 'closing' | 'closed';

/** What the net layer needs from a data channel. RTCDataChannel satisfies it. */
export interface ChannelLike {
  readonly readyState: ChannelState;
  readonly bufferedAmount: number;
  bufferedAmountLowThreshold: number;
  binaryType: string;
  send(data: string | ArrayBuffer | ArrayBufferView<ArrayBuffer>): void;
  close(): void;
  /** Events used: open, close, error, message (event.data), bufferedamountlow. */
  addEventListener(type: string, listener: (ev: Event) => void): void;
  removeEventListener(type: string, listener: (ev: Event) => void): void;
}

/** Time source in milliseconds plus timers, injectable so tests can run on fake timers. */
export interface Clock {
  now(): number;
  setTimeout(fn: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

export const realClock: Clock = {
  now: () => performance.now(),
  setTimeout: (fn, ms) => setTimeout(fn, ms),
  clearTimeout: (h) => clearTimeout(h as ReturnType<typeof setTimeout>),
};

/** Repeating timer on a Clock (setTimeout chain, so fake clocks need only setTimeout). */
export function every(clock: Clock, ms: number, fn: () => void): () => void {
  let handle: unknown = null;
  let stopped = false;
  const run = () => {
    if (stopped) return;
    fn();
    if (!stopped) handle = clock.setTimeout(run, ms);
  };
  handle = clock.setTimeout(run, ms);
  return () => {
    stopped = true;
    clock.clearTimeout(handle);
  };
}

/** Minimal typed event emitter. A throwing listener is reported to onListenerError, never to the emitter's caller. */
export class Emitter<Events extends { [K in keyof Events]: unknown }> {
  private readonly handlers = new Map<keyof Events, Set<(payload: never) => void>>();
  onListenerError: (type: string, error: unknown) => void = (type, e) => console.error(`net: ${type} listener threw`, e);

  on<K extends keyof Events>(type: K, fn: (payload: Events[K]) => void): () => void {
    let set = this.handlers.get(type);
    if (!set) this.handlers.set(type, (set = new Set()));
    set.add(fn as (payload: never) => void);
    return () => set.delete(fn as (payload: never) => void);
  }

  emit<K extends keyof Events>(type: K, payload: Events[K]): void {
    const set = this.handlers.get(type);
    if (!set) return;
    for (const fn of [...set]) {
      try {
        (fn as (p: Events[K]) => void)(payload);
      } catch (e) {
        this.onListenerError(String(type), e);
      }
    }
  }

  clear(): void {
    this.handlers.clear();
  }
}

export const errText = (e: unknown): string => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

/** Random non-zero unsigned 32-bit number. */
export const randomU32 = (): number => crypto.getRandomValues(new Uint32Array(1))[0] || 1;

/** Random id string (hex), for client ids. */
export function randomId(bytes = 8): string {
  const b = crypto.getRandomValues(new Uint8Array(bytes));
  return [...b].map((x) => x.toString(16).padStart(2, '0')).join('');
}
