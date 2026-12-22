// Chat's single-key shortcuts: T or Enter opens the box, H toggles history, Esc closes the box, then
// history. None of them while a text field has focus (Enter and Esc in the box are the box's own).

export type ChatKeyAction = 'open-box' | 'toggle-history' | 'close' | null;

export interface KeyLike {
  key: string;
  ctrlKey?: boolean;
  metaKey?: boolean;
  altKey?: boolean;
  repeat?: boolean;
  target?: unknown;
}

const NOT_TEXT = new Set(['range', 'checkbox', 'radio', 'button', 'submit', 'file', 'color']);

export function isTextField(target: unknown): boolean {
  const el = target as { tagName?: string; type?: string; isContentEditable?: boolean } | null | undefined;
  if (!el) return false;
  if (el.isContentEditable || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT') return true;
  return el.tagName === 'INPUT' && !NOT_TEXT.has(el.type ?? 'text');
}

export function chatKeyAction(e: KeyLike): ChatKeyAction {
  if (e.ctrlKey || e.metaKey || e.altKey || e.repeat || isTextField(e.target)) return null;
  if (e.key === 't' || e.key === 'T') return 'open-box';
  if (e.key === 'Enter') {
    // On a focused button or link, Enter presses it.
    const tag = (e.target as { tagName?: string } | null | undefined)?.tagName;
    return tag === 'BUTTON' || tag === 'A' || tag === 'SUMMARY' || tag === 'INPUT' ? null : 'open-box';
  }
  if (e.key === 'h' || e.key === 'H') return 'toggle-history';
  return e.key === 'Escape' ? 'close' : null;
}
