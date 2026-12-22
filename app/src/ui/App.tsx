// The designed app: which screen shows (screen.ts), the saved room and the invite in the address bar.

import { useCallback, useEffect, useState, useSyncExternalStore } from 'react';
import { browserSupported, checkLaptop, isPhone, type LaptopCheck } from './browser.ts';
import { generateKey } from './key.ts';
import { buildInviteLink, parseHash, type InviteLink } from './link.ts';
import { loadRecord, pageStore, saveRecord, type RoomRecord } from './record.ts';
import { decideScreen } from './screen.ts';
import { BrowserScreen, CodecScreen, InviteScreen, KeyScreen } from './screens/FirstRun.tsx';
import { ElsewhereScreen } from './screens/Elsewhere.tsx';
import { LobbyScreen } from './screens/Lobby.tsx';
import { CreatedScreen, SetupScreen, type NewRoom } from './screens/Setup.tsx';
import { RoomSession } from './session.ts';
import { t } from './strings.ts';

// One of each for the page.
const session = new RoomSession();
const store = pageStore();

/** Takes the invite (and with it the key) out of the address bar. */
const clearAddress = () => history.replaceState(history.state, '', location.pathname + location.search);

export function DesignedApp() {
  const [saved, setSaved] = useState(() => loadRecord(store));
  const [blocked, setBlocked] = useState(store === null);
  const [link, setLink] = useState<InviteLink | null>(() => parseHash(location.hash));
  const [created, setCreated] = useState(false);
  const [joinAnyway, setJoinAnyway] = useState(false);
  const [check, setCheck] = useState<LaptopCheck | null>(null);
  const [retried, setRetried] = useState(false);
  const room = useSyncExternalStore(session.subscribe, session.getState);
  const phone = isPhone(navigator.userAgent, navigator.maxTouchPoints);
  const browserOk = !phone && browserSupported(navigator.userAgent, navigator.maxTouchPoints);

  const save = useCallback((record: RoomRecord) => {
    const ok = saveRecord(store, record);
    setSaved(record);
    setBlocked(!ok);
    return ok;
  }, []);

  // A link opened in a tab that already shows the app only changes the hash.
  useEffect(() => {
    const onHash = () => {
      setLink(parseHash(location.hash));
      setCreated(false);
      setJoinAnyway(false);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  const otherRoom = Boolean(link?.key && link.key !== saved?.key);
  const needCheck = browserOk && (otherRoom || saved?.role === 'joiner');
  useEffect(() => {
    if (needCheck && !check) void checkLaptop().then(setCheck);
  }, [needCheck, check]);

  const screen = decideScreen({
    browserOk,
    saved,
    link,
    playable: check ? check.video : null,
    joinAnyway,
    created,
    elsewhere: (room.phase === 'elsewhere' || room.phase === 'taken-over') && room.key === saved?.key,
  });

  // A link to the room this laptop is already in: nothing to ask, only the address bar to tidy.
  useEffect(() => {
    if (!browserOk || !link?.key || link.key !== saved?.key || blocked) return;
    clearAddress();
    setLink(null);
  }, [browserOk, link, saved, blocked]);

  const inRoom = screen === 'lobby' || screen === 'created' || screen === 'elsewhere';
  useEffect(() => {
    if (inRoom && saved) session.enter({ key: saved.key, role: saved.role, name: saved.me });
  }, [inRoom, saved]);

  // Remember what the other person calls themself. Another tab may have saved another room since.
  useEffect(() => {
    if (!saved || room.key !== saved.key || !room.peerName || room.peerName === saved.them) return;
    const stored = loadRecord(store);
    if (stored && stored.key !== saved.key) return;
    save({ ...saved, them: room.peerName });
  }, [room, saved, save]);

  const join = (name: string) => {
    if (!link?.key) return;
    const same = saved?.key === link.key;
    const ok = save({ v: 1, key: link.key, me: name, them: link.name, role: same ? saved.role : 'joiner', note: link.note });
    setCreated(false);
    // Unsaved, the address bar is all that would bring this room back after a reload.
    if (ok) {
      clearAddress();
      setLink(null);
    }
  };

  const make = ({ me, them, note }: NewRoom) => {
    save({ v: 1, key: generateKey(), me, them, role: 'maker', note });
    clearAddress();
    setLink(null);
    setCreated(true);
  };

  const inviteLink = saved
    ? buildInviteLink(location.origin + location.pathname, saved.key, ...(saved.role === 'maker' ? [saved.me, saved.them] as const : [saved.them, saved.me] as const), saved.note)
    : '';
  const theirName = link?.name || saved?.them || '';

  return (
    <>
      {screen === 'browser' && <BrowserScreen url={location.href} name={theirName} phone={phone} />}
      {screen === 'key' && <KeyScreen key={link!.raw} link={link!} onKey={setLink} />}
      {screen === 'codec' && (
        <CodecScreen name={link!.name} check={check!} retried={retried} onJoinAnyway={() => setJoinAnyway(true)}
          onRetry={() => void checkLaptop().then((c) => { setCheck(c); setRetried(true); })} />
      )}
      {screen === 'invite' && <InviteScreen key={link!.key} link={link!} savedName={saved?.me || link!.you} onJoin={join} />}
      {screen === 'setup' && <SetupScreen onMake={make} />}
      {screen === 'created' && <CreatedScreen link={inviteLink} roomKey={saved!.key} name={saved!.them} onLobby={() => setCreated(false)} />}
      {screen === 'elsewhere' && <ElsewhereScreen name={room.peerName || saved!.them} onUse={() => session.useThisTab()} />}
      {screen === 'lobby' && (
        <LobbyScreen key={saved!.key} record={saved!} session={room.key === saved!.key ? room : { ...room, phase: 'idle', peerName: '', present: false }}
          inviteLink={inviteLink} noVideo={saved!.role === 'joiner' && check?.video === false} onNewLink={setLink}
          onNewRoom={() => make({ me: saved!.me, them: room.peerName || saved!.them, note: saved!.note })} />
      )}
      {blocked && <div className="banner blocked" role="status"><p className="banner__text">{t('storage.blocked')}</p></div>}
    </>
  );
}
