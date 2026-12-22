// The screen kept awake while the movie runs (Screen Wake Lock), on both laptops. Let go when the movie
// has stood still for long, at its end and in the lobby. The browser lets it go itself when the tab is
// hidden; it is taken again on return. A refusal changes nothing else.
import type { Clock } from '../../net/channel.ts';

export const PAUSE_RELEASE_MS = 5 * 60_000;

export interface Sentinel {
  release(): Promise<void>;
  addEventListener(type: 'release', fn: () => void): void;
}

export interface WakeInput {
  /** The movie is on: counting down or being watched. */
  on: boolean;
  /** The picture is moving. */
  moving: boolean;
  visible: boolean;
}

export class WakeKeeper {
  private readonly request: (() => Promise<Sentinel>) | null;
  private readonly clock: Clock;
  private lock: Sentinel | null = null;
  private asking = false;
  private stillSince: number | null = null;
  /** What was last asked for: taken once per change, never in a loop. */
  private wanted = false;
  private disposed = false;

  constructor(request: (() => Promise<Sentinel>) | null, clock: Clock) {
    this.request = request;
    this.clock = clock;
  }

  get held(): boolean {
    return this.lock !== null;
  }

  update({ on, moving, visible }: WakeInput): void {
    if (moving || !on) this.stillSince = null;
    else this.stillSince ??= this.clock.now();
    const long = this.stillSince !== null && this.clock.now() - this.stillSince >= PAUSE_RELEASE_MS;
    const want = on && visible && !long && !this.disposed;
    if (want === this.wanted) return;
    this.wanted = want;
    if (want) this.take();
    else this.letGo();
  }

  dispose(): void {
    this.disposed = true;
    this.wanted = false;
    this.letGo();
  }

  private take(): void {
    if (!this.request || this.asking || this.lock) return;
    this.asking = true;
    let asked: Promise<Sentinel>;
    try {
      asked = this.request();
    } catch (e) {
      asked = Promise.reject(e);
    }
    void asked.then(
      (lock) => {
        this.asking = false;
        // No longer wanted by the time it came.
        if (!this.wanted) return void lock.release().catch(() => {});
        this.lock = lock;
        lock.addEventListener('release', () => {
          if (this.lock === lock) this.lock = null;
        });
      },
      () => {
        this.asking = false;
      },
    );
  }

  private letGo(): void {
    const lock = this.lock;
    this.lock = null;
    void lock?.release().catch(() => {});
  }
}
