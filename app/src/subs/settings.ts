// This person's own subtitle settings: on or off, size, dark box. Only these are remembered (in
// localStorage); nothing about any file is.

/** What − and + go through, in percent of the usual size. */
export const SIZES = [50, 60, 70, 80, 90, 100, 110, 125, 150, 175, 200];
/** Text height as a fraction of the height of a 16:9 picture as wide as the movie's (docs/design/screens.md). */
export const sizeFraction = (percent: number): number => (0.0625 * percent) / 100;
/** The next size up or down; the same one at the end. */
export const sizeBeside = (percent: number, dir: 1 | -1): number => SIZES[SIZES.indexOf(percent) + dir] ?? percent;
/** The four there were before 2026-12-28, which laptops may still have saved. */
const NAMED: Record<string, number> = { s: 80, m: 100, l: 125, xl: 150 };

export interface SubsSettings {
  on: boolean;
  /** One of SIZES. */
  size: number;
  box: boolean;
}

export const SETTINGS_KEY = 'popcornsync-subs-settings';
export const DEFAULT_SETTINGS: SubsSettings = { on: true, size: 100, box: false };

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function loadSettings(storage: StorageLike | null): SubsSettings {
  try {
    const x = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? 'null') as { on?: unknown; size?: unknown; box?: unknown } | null;
    const size = typeof x?.size === 'string' ? NAMED[x.size] : x?.size;
    return {
      on: typeof x?.on === 'boolean' ? x.on : DEFAULT_SETTINGS.on,
      size: SIZES.find((s) => s === size) ?? DEFAULT_SETTINGS.size,
      box: typeof x?.box === 'boolean' ? x.box : DEFAULT_SETTINGS.box,
    };
  } catch {
    return { ...DEFAULT_SETTINGS };
  }
}

export function saveSettings(storage: StorageLike | null, s: SubsSettings): void {
  try {
    storage?.setItem(SETTINGS_KEY, JSON.stringify(s));
  } catch {
    // Storage blocked or full: the settings last until the page closes.
  }
}
