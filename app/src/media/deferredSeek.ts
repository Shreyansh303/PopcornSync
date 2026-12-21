// A seek asked for before the player's MseSink can take it (no sink yet, or its MediaSource not open
// with the init segments in) would be lost: the element ignores or resets currentTime until it has
// metadata. DeferredSeek keeps the latest such seek and applies it once the sink is ready.
export class DeferredSeek {
  private pending: number | null = null;
  private apply: ((movieSec: number) => void) | null = null;

  /** Seeks now if ready, else remembers it (a later request replaces an earlier one). */
  request(movieSec: number): void {
    if (this.apply) this.apply(movieSec);
    else this.pending = movieSec;
  }

  /** The sink is ready: from now on seeks go to `apply`. Returns the remembered seek, already applied, or null. */
  ready(apply: (movieSec: number) => void): number | null {
    this.apply = apply;
    const p = this.pending;
    this.pending = null;
    if (p !== null) apply(p);
    return p;
  }

  get waiting(): number | null {
    return this.pending;
  }
}
