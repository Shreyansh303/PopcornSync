// The host's battery (D16): a warning at 15 % while not plugged in, once, and once more at 5 %. A browser
// without the Battery Status API gives no warning, and nothing is said about the battery at all.

export const BATTERY_LEVELS = [15, 5] as const;

/** The parts of the browser's BatteryManager used here. */
export interface BatteryLike {
  /** 0 to 1. */
  readonly level: number;
  readonly charging: boolean;
  addEventListener(type: 'levelchange' | 'chargingchange', fn: () => void): void;
  removeEventListener(type: 'levelchange' | 'chargingchange', fn: () => void): void;
}

export class BatteryWatch {
  /** The percentage to warn about now, or null. */
  warning: number | null = null;
  private readonly changed: () => void;
  private battery: BatteryLike | null = null;
  /** Levels already warned about. */
  private readonly said = new Set<number>();
  private dismissed = false;
  private disposed = false;
  private readonly update = () => this.read();

  constructor(battery: Promise<BatteryLike | null>, changed: () => void) {
    this.changed = changed;
    void battery.then((b) => {
      if (this.disposed || !b) return;
      this.battery = b;
      b.addEventListener('levelchange', this.update);
      b.addEventListener('chargingchange', this.update);
      this.read();
    }, () => {});
  }

  /** "OK" was pressed. */
  dismiss(): void {
    this.dismissed = true;
    this.set(null);
  }

  dispose(): void {
    this.disposed = true;
    this.battery?.removeEventListener('levelchange', this.update);
    this.battery?.removeEventListener('chargingchange', this.update);
  }

  private read(): void {
    const b = this.battery!;
    const percent = Math.round(b.level * 100);
    if (b.charging || !(percent <= BATTERY_LEVELS[0])) return this.set(null);
    const reached = BATTERY_LEVELS.filter((level) => percent <= level);
    const fresh = reached.some((level) => !this.said.has(level));
    for (const level of reached) this.said.add(level);
    if (fresh) this.dismissed = false;
    // Said once: after OK, or after being plugged in, only the next level speaks again.
    if (fresh || (this.warning !== null && !this.dismissed)) this.set(percent);
  }

  private set(warning: number | null): void {
    if (warning === this.warning) return;
    this.warning = warning;
    this.changed();
  }
}
