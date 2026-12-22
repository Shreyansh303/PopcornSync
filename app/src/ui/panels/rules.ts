// What the panels do with keys and focus (docs/design/screens.md, "Keyboard rules"). Pure.
import { isTextField } from '../../chat/keys.ts';

/** 'rooms' opens from the lobby only. */
export type PanelName = 'history' | 'settings' | 'rooms';
export const TABS = ['you', 'subs', 'storage', 'room'] as const;
export type Tab = (typeof TABS)[number];

export interface KeyPress {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  target?: unknown;
}

export interface Layers {
  open: PanelName | null;
  /** A dialog is up: the keys are its own. */
  dialog: boolean;
  /** The chat box over the screen is open: Esc closes that first. */
  chatBox: boolean;
  /** The key came from inside the panel. */
  inPanel: boolean;
}

/** 'leave': Esc in a text field leaves the field, and the next one closes the panel. */
export type PanelAction = PanelName | 'close' | 'leave' | null;

export function panelKey(e: KeyPress, at: Layers): PanelAction {
  if (e.ctrlKey || e.metaKey || e.altKey || at.dialog) return null;
  if (e.key === 'Escape') {
    if (isTextField(e.target)) return at.inPanel ? 'leave' : null;
    return at.chatBox || !at.open ? null : 'close';
  }
  if (e.repeat || isTextField(e.target)) return null;
  const key = e.key.toLowerCase();
  return key === 'h' ? 'history' : key === 's' ? 'settings' : null;
}

/** H, S, their buttons and ✕: the same key closes, the other one switches. */
export const toggled = (open: PanelName | null, name: PanelName): PanelName | null => (open === name ? null : name);

export interface Focusable {
  isConnected: boolean;
  focus(): void;
}

/** Where the focus goes when a panel closes: to what opened it, or the first fallback still there. */
export function returnTarget<T extends Focusable>(opener: T | null, fallbacks: readonly (T | null)[]): T | null {
  return [opener, ...fallbacks].find((el): el is T => el !== null && el.isConnected) ?? null;
}

/** The arrow keys, Home and End on the tabs; null for any other key. */
export function tabAfter(key: string, tab: Tab): Tab | null {
  const i = TABS.indexOf(tab);
  const to = key === 'ArrowRight' ? i + 1 : key === 'ArrowLeft' ? i - 1 : key === 'Home' ? 0 : key === 'End' ? TABS.length - 1 : null;
  return to === null ? null : TABS[(to + TABS.length) % TABS.length]!;
}

/** Keys that are the focused control's own, kept from the player's shortcuts. */
export const ownKey = (key: string): boolean => key === ' ' || key === 'Enter' || key.startsWith('Arrow') || key === 'Home' || key === 'End';
