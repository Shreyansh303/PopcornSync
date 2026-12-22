// What this laptop's person chose in Settings that others read: subtitle size and dark box (the
// subtitle layer), and the space for the movie while streaming (the viewer's cache).
import { useSyncExternalStore } from 'react';
import { loadSettings, saveSettings, type SubsSettings } from '../../subs/settings.ts';

function storage(): Storage | null {
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

const listeners = new Set<() => void>();
let cached: SubsSettings | null = null;

export const subsPrefs = {
  /** The same object until something changes. */
  get(): SubsSettings {
    const now = loadSettings(storage());
    // Blocked storage reads as the defaults: what was chosen on this page then counts.
    if (!cached || (storage() && (now.on !== cached.on || now.size !== cached.size || now.box !== cached.box))) cached = now;
    return cached;
  },
  set(change: Partial<SubsSettings>): void {
    cached = { ...subsPrefs.get(), ...change };
    saveSettings(storage(), cached);
    for (const fn of listeners) fn();
  },
  subscribe(fn: () => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },
};

export const useSubsPrefs = (): [SubsSettings, typeof subsPrefs.set] => [useSyncExternalStore(subsPrefs.subscribe, subsPrefs.get), subsPrefs.set];

export const SPACE_KEY = 'popcornsync.space';
export const SPACE_GB = [1, 2, 5] as const;

export function spaceGb(store: Pick<Storage, 'getItem'> | null = storage()): number {
  const n = Number(store?.getItem(SPACE_KEY));
  return SPACE_GB.find((g) => g === n) ?? SPACE_GB[0];
}

/** The viewer cache's cap (viewer/cache.ts). */
export const spaceBytes = (store?: Pick<Storage, 'getItem'> | null): number => spaceGb(store) * 1e9;

export function setSpaceGb(gb: number): void {
  try {
    storage()?.setItem(SPACE_KEY, String(gb));
  } catch {
    // Blocked or full: the default applies.
  }
}
