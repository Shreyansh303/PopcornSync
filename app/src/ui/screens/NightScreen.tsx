// The room's screens once it is made or joined: the lobby, or the movie. Choosing files (by picker or
// by dropping them anywhere) lives here, above both.
import { useEffect, useMemo, useRef, useState, useSyncExternalStore, type ChangeEvent } from 'react';
import { fromDrop, fromFileList, pickFolder } from '../../views/pickFiles.ts';
import { idleSnapshot, type Night } from '../night/engine.ts';
import { t } from '../strings.ts';
import { LobbyScreen, type LobbyProps } from './Lobby.tsx';
import type { Choose } from './Marquee.tsx';
import { PanelsContext, SidePanel, usePanelStore, type PanelData } from './Panels.tsx';
import { ScreenWatch } from './ScreenWatch.tsx';
import { WatchScreen } from './Watch.tsx';
import { EndScreen } from '../evening/EndScreen.tsx';
import { useCare } from '../evening/useCare.ts';

const nothing = () => () => {};

type RoomActions = Pick<PanelData, 'rooms' | 'linkOf' | 'onOpenRoom' | 'onRemoveRoom' | 'onNewRoom' | 'onRenewLink' | 'onRename'>;

export function NightScreen({ night, rooms, linkOf, onOpenRoom, onRemoveRoom, onNewRoom, onRenewLink, onRename, ...lobby }: LobbyProps & RoomActions & { night: Night | null }) {
  const seat = lobby.record.role;
  const idle = useMemo(() => idleSnapshot(seat), [seat]);
  const snapshot = useSyncExternalStore(night?.subscribe ?? nothing, night ? night.getSnapshot : () => idle);
  const input = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);
  const name = lobby.session.peerName || lobby.record.them;

  const choose = useMemo<Choose>(() => ({
    files: () => input.current?.click(),
    folder: () => void pickFolder().then((files) => files && night?.chooseFiles(files, navigator.language), () => night?.chooseFiles([])),
    movie: (i) => void night?.chooseMovie(i, navigator.language),
  }), [night]);

  const onFiles = (e: ChangeEvent<HTMLInputElement>) => {
    const files = fromFileList(e.target.files ?? []);
    e.target.value = ''; // so the same choice can be made again
    if (files.length) void night?.chooseFiles(files, navigator.language);
  };

  // A file or folder dropped anywhere. Also keeps Chrome from opening it and leaving the page.
  useEffect(() => {
    const files = (e: DragEvent) => Boolean(e.dataTransfer?.types.includes('Files'));
    const over = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      setDragging(true);
    };
    const leave = (e: DragEvent) => {
      if (!e.relatedTarget) setDragging(false);
    };
    const drop = (e: DragEvent) => {
      if (!files(e)) return;
      e.preventDefault();
      setDragging(false);
      void fromDrop(e.dataTransfer!).then((picked) => night?.chooseFiles(picked, navigator.language), () => night?.chooseFiles([]));
    };
    window.addEventListener('dragover', over);
    window.addEventListener('dragleave', leave);
    window.addEventListener('drop', drop);
    return () => {
      window.removeEventListener('dragover', over);
      window.removeEventListener('dragleave', leave);
      window.removeEventListener('drop', drop);
    };
  }, [night]);

  // The control that had the focus is gone (its press changed the screen): the focus goes to the new
  // heading, not to nowhere. After every render, because every render can take it away.
  const focused = useRef<Element | null>(null);
  useEffect(() => {
    const onFocus = (e: FocusEvent) => {
      focused.current = e.target as Element;
    };
    document.addEventListener('focusin', onFocus);
    return () => document.removeEventListener('focusin', onFocus);
  }, []);
  useEffect(() => {
    const old = focused.current;
    if (!old || old.isConnected || (document.activeElement && document.activeElement !== document.body)) return;
    focused.current = null;
    const next = document.querySelector<HTMLElement>('.player') ?? document.getElementById('lobby-h');
    if (!next) return;
    if (next.tabIndex < 0) next.tabIndex = -1;
    next.focus({ preventScroll: true });
  });

  const watching = night && (snapshot.stage === 'watching' || snapshot.stage === 'ended');
  // ---- Chat history and settings (T23) ----
  const panels = usePanelStore();
  // ---- Warnings and the screen kept awake (T24) ----
  const care = useCare(night, snapshot, name);
  const data = { night, snapshot, name, record: lobby.record, inviteLink: lobby.inviteLink, rooms, linkOf, onOpenRoom, onRemoveRoom, onNewRoom, onRenewLink, onRename };
  // The list of rooms is the lobby's: nobody leaves a movie by it.
  const { open, close } = panels;
  const inLobby = snapshot.stage === 'lobby' && snapshot.screen?.role !== 'watching';
  useEffect(() => {
    if (open === 'rooms' && !inLobby) close();
  }, [open, inLobby, close]);
  return (
    <PanelsContext.Provider value={{ ...panels, ...data }}>
      {night && snapshot.stage === 'ended' && !snapshot.needFile ? <EndScreen night={night} snapshot={snapshot} name={name} record={lobby.record} session={lobby.session} />
        : watching ? <WatchScreen night={night} snapshot={snapshot} name={name} choose={choose} care={care} />
        : night && snapshot.screen?.role === 'watching' ? <ScreenWatch night={night} snapshot={snapshot} name={name} />
        : (
          <div className={panels.open ? 'beside has-panel' : 'beside'}>
            <LobbyScreen {...lobby} night={night} snapshot={snapshot} choose={choose} onPanel={(p) => (p === 'shortcuts' ? lobby.onPanel?.(p) : panels.toggle(p))} />
            <SidePanel />
          </div>
        )}
      <input ref={input} className="movie-input" type="file" multiple hidden onChange={onFiles} />
      {dragging && ((snapshot.stage === 'lobby' && !snapshot.screen?.role) || snapshot.needFile) && <div className="drop-over"><p className="mq">{t('lobby.dropHere')}</p></div>}
    </PanelsContext.Provider>
  );
}
