// This person's own subtitle settings: on or off, size, dark box. Only these are remembered (in
// localStorage); nothing about any file is.

export type SubsSize = 's' | 'm' | 'l' | 'xl';
/** Text height as a fraction of the height of a 16:9 picture as wide as the movie's (docs/design/screens.md). */
export const SIZE_FRACTION: Record<SubsSize, number> = { s: 0.051, m: 0.0625, l: 0.078, xl: 0.093 };
export const SIZE_NAMES: Record<SubsSize, string> = { s: 'Small', m: 'Medium', l: 'Large', xl: 'Extra large' };

export interface SubsSettings {
  on: boolean;
  size: SubsSize;
  box: boolean;
}

export const SETTINGS_KEY = 'popcornsync-subs-settings';
export const DEFAULT_SETTINGS: SubsSettings = { on: true, size: 'm', box: false };

type StorageLike = Pick<Storage, 'getItem' | 'setItem'>;

export function loadSettings(storage: StorageLike | null): SubsSettings {
  try {
    const x = JSON.parse(storage?.getItem(SETTINGS_KEY) ?? 'null') as Partial<SubsSettings> | null;
    return {
      on: typeof x?.on === 'boolean' ? x.on : DEFAULT_SETTINGS.on,
      size: x?.size && x.size in SIZE_FRACTION ? x.size : DEFAULT_SETTINGS.size,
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
