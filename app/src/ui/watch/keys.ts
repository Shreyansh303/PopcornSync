// The watching screen's single-key shortcuts (docs/design/screens.md, "Keyboard"). Pure. H, S and Esc
// are not here: the panels handle H and S, and Esc is the screen's own, in the design's order.
// Chat's and the subtitles' keys are decided by their engines (chat/keys.ts, subs/keys.ts).
import { chatKeyAction, isTextField, type KeyLike } from '../../chat/keys.ts';
import { subsKeyAction } from '../../subs/keys.ts';

export type WatchKey =
  | { do: 'play' | 'mute' | 'deafen' | 'subs' | 'chat' | 'fullscreen' | 'help' }
  | { do: 'seek'; delta: number }
  | { do: 'to'; where: 'start' | 'end' }
  | { do: 'volume'; delta: number }
  | { do: 'timing'; dir: 1 | -1 }
  | { do: 'react'; which: number; held: boolean };

export interface WatchKeyPress extends KeyLike {
  /** e.getModifierState('AltGraph'). */
  altGraph?: boolean;
  target?: unknown;
}

export interface KeyContext {
  /** A confirm dialog is up: every key is its own. */
  dialog?: boolean;
  /** The shortcut list is up: only ? still works. */
  help?: boolean;
}

export const SEEK_SEC = 10;
export const PAGE_SEC = 60;
export const VOLUME_STEP = 0.1;

interface Target {
  tagName?: string;
  type?: string;
  getAttribute?(name: string): string | null;
}

export function watchKey(e: WatchKeyPress, at: KeyContext = {}): WatchKey | null {
  // AltGr is how [ and ] are typed on many European keyboards (Windows reports it as Ctrl+Alt).
  // Every other key with a modifier is Chrome's, or a character being typed.
  const bracket = e.altGraph && !e.metaKey && (e.key === '[' || e.key === ']');
  if (at.dialog || (!bracket && (e.altGraph || e.ctrlKey || e.metaKey || e.altKey)) || isTextField(e.target)) return null;
  const k = e.key.length === 1 ? e.key.toLowerCase() : e.key;
  if (k === '?') return e.repeat ? null : { do: 'help' };
  if (at.help) return null;

  const el = e.target as Target | null | undefined;
  const tag = el?.tagName;
  const seekBar = el?.getAttribute?.('role') === 'slider' && tag !== 'INPUT';
  // A radio button, a checkbox or a volume slider keeps its arrows.
  const ownsArrows = tag === 'INPUT';
  // On a focused button, Space presses it.
  const pressable = tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || tag === 'INPUT';

  if (k === ' ' || k === 'k') return e.repeat || (k === ' ' && pressable) ? null : { do: 'play' };
  if (k === 'ArrowLeft' || k === 'ArrowRight') return ownsArrows ? null : { do: 'seek', delta: k === 'ArrowLeft' ? -SEEK_SEC : SEEK_SEC };
  if (k === 'ArrowUp' || k === 'ArrowDown') return ownsArrows ? null : { do: 'volume', delta: k === 'ArrowUp' ? VOLUME_STEP : -VOLUME_STEP };
  if (seekBar && (k === 'PageUp' || k === 'PageDown')) return { do: 'seek', delta: k === 'PageDown' ? -PAGE_SEC : PAGE_SEC };
  if (seekBar && (k === 'Home' || k === 'End')) return e.repeat ? null : { do: 'to', where: k === 'Home' ? 'start' : 'end' };
  if (k === 'm') return e.repeat ? null : { do: 'mute' };
  if (k === 'd') return e.repeat ? null : { do: 'deafen' };
  if (k === 'f') return e.repeat ? null : { do: 'fullscreen' };

  if (/^[1-6]$/.test(k)) return { do: 'react', which: Number(k) - 1, held: Boolean(e.repeat) };

  const subs = subsKeyAction(bracket ? { key: e.key, repeat: e.repeat, target: e.target } : e);
  if (subs === 'toggle') return { do: 'subs' };
  if (subs) return { do: 'timing', dir: subs === 'later' ? 1 : -1 };
  return chatKeyAction(e) === 'open-box' ? { do: 'chat' } : null;
}

/** Keys that move or stop the movie (or retime it) for both. */
export const isShared = (a: WatchKey): boolean => a.do === 'play' || a.do === 'seek' || a.do === 'to' || a.do === 'timing';
