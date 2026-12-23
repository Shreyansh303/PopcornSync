// What the panels are built from, and which one is open. NightScreen makes it; the lobby and the
// watching screen read it through usePanels() (screens/Panels.tsx).
import { createContext, useContext, useEffect, useMemo, useRef, useState } from 'react';
import type { Night, NightSnapshot } from '../night/engine.ts';
import type { RoomRecord } from '../record.ts';
import type { KnownRoom } from '../rooms.ts';
import type { NewRoom } from '../screens/Setup.tsx';
import { panelKey, returnTarget, toggled, type PanelName, type Tab } from './rules.ts';

export interface PanelData {
  night: Night | null;
  snapshot: NightSnapshot;
  /** The other person's name. */
  name: string;
  record: RoomRecord;
  inviteLink: string;
  /** Every room of this laptop, the last used first. */
  rooms: readonly KnownRoom[];
  linkOf: (room: RoomRecord) => string;
  onOpenRoom: (room: KnownRoom) => void;
  onRemoveRoom: (key: string) => void;
  /** Another room, beside the others. */
  onNewRoom: (room: NewRoom) => void;
  /** A new room in the place of this one, for the person of this name: the old link stops working. */
  onRenewLink: (name: string) => void;
  onRename: (name: string) => void;
  /** Opens the file window for subtitles. */
  pickSubs: () => void;
}

export interface PanelStore {
  open: PanelName | null;
  /** The settings tab, kept while the panel is closed. */
  tab: Tab;
  setTab(tab: Tab): void;
  /** H, S and the buttons: opens, switches, or closes the one that is open. */
  toggle(name: PanelName): void;
  close(): void;
  /** True once after a press opened a panel: it takes the focus. */
  takeFocus(): boolean;
}

/** The open panel, with H, S and Esc. One per screen of the night. */
export function usePanelStore(): PanelStore {
  const [open, setOpen] = useState<PanelName | null>(null);
  const [tab, setTab] = useState<Tab>('you');
  const now = useRef<PanelName | null>(null);
  const opener = useRef<HTMLElement | null>(null);
  const wantFocus = useRef(false);

  const actions = useMemo(() => {
    const go = (next: PanelName | null) => {
      const was = now.current;
      if (next === was) return;
      now.current = next;
      setOpen(next);
      if (next) {
        const active = document.activeElement as HTMLElement | null;
        // What opened it, unless the press came from inside the panel that was open.
        if (!was) opener.current = active === document.body ? null : active;
        wantFocus.current = true;
      } else {
        returnTarget(opener.current, [document.querySelector<HTMLElement>(`[data-panel="${was}"]`)])?.focus();
      }
    };
    return {
      toggle: (name: PanelName) => go(toggled(now.current, name)),
      close: () => go(null),
      takeFocus: () => {
        const want = wantFocus.current;
        wantFocus.current = false;
        return want;
      },
    };
  }, []);

  // On the window, so that whatever else wants a key (a chat box, a popover) has had it first.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.defaultPrevented) return;
      const action = panelKey(e, {
        open: now.current,
        dialog: document.querySelector('dialog[open]') !== null,
        chatBox: document.querySelector('.lobby-chat form') !== null,
        inPanel: Boolean((e.target as Element | null)?.closest?.('.panel')),
      });
      if (!action) return;
      e.preventDefault();
      if (action === 'close') actions.close();
      else if (action === 'leave') document.querySelector<HTMLElement>('.panel__close')?.focus();
      else actions.toggle(action);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [actions]);

  return { open, tab, setTab, ...actions };
}

export const PanelsContext = createContext<(PanelStore & PanelData) | null>(null);

export function usePanels(): PanelStore & PanelData {
  const panels = useContext(PanelsContext);
  if (!panels) throw new Error('usePanels() outside the movie night screens');
  return panels;
}
