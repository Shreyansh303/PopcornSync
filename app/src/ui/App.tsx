// The designed app: which screen shows (screen.ts), the saved room and the invite in the address bar.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { browserSupported, checkLaptop, isPhone, type LaptopCheck } from './browser.ts';
import { generateKey } from './key.ts';
import { buildInviteLink, parseHash, type InviteLink } from './link.ts';
import { loadRecord, pageStore, RECORD_KEY, saveRecord, type RoomRecord } from './record.ts';
import { decideScreen } from './screen.ts';
import { BrowserScreen, CodecScreen, InviteScreen, KeyScreen } from './screens/FirstRun.tsx';
import { ElsewhereScreen } from './screens/Elsewhere.tsx';
import { createNight } from './night/browser.ts';
import { NightScreen } from './screens/NightScreen.tsx';
import { CreatedScreen, SetupScreen, type NewRoom } from './screens/Setup.tsx';
import { carriedFrom, madeFrom } from './panels/carry.ts';
import { RoomSession } from './session.ts';
import { t } from './strings.ts';

// One of each for the page.
export const session = new RoomSession({}, createNight);
const store = pageStore();

/** Takes the invite (and with it the key) out of the address bar. */
const clearAddress = () => history.replaceState(history.state, '', location.pathname + location.search);

export function DesignedApp() {
  const [saved, setSaved] = useState(() => loadRecord(store));
  const [blocked, setBlocked] = useState(store === null);
  const [link, setLink] = useState<InviteLink | null>(() => parseHash(location.hash));
  /** The key of a room just made here, while its link is being shown. */
  const [created, setCreated] = useState<string | null>(null);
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
      setCreated(null);
      setJoinAnyway(false);
    };
    window.addEventListener('hashchange', onHash);
    return () => window.removeEventListener('hashchange', onHash);
  }, []);

  // Another tab saved another room: this one follows, so that it never shows a link to a room that this
  // laptop doesn't keep.
  useEffect(() => {
    const onStorage = (e: StorageEvent) => {
      if (e.key !== RECORD_KEY) return;
      const stored = loadRecord(store);
      if (stored) setSaved(stored);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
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
    created: created !== null && created === saved?.key,
    elsewhere: (room.phase === 'elsewhere' || room.phase === 'taken-over') && room.key === saved?.key,
  });

  // A link to the room this laptop is already in: nothing to ask, only the address bar to tidy.
  useEffect(() => {
    if (!browserOk || !link?.key || link.key !== saved?.key || blocked) return;
    clearAddress();
    setLink(null);
  }, [browserOk, link, saved, blocked]);

  /** The room just made or joined in this tab. Other tabs follow (see above), and may get to it first. */
  const chosen = useRef<string | null>(null);
  const inRoom = screen === 'lobby' || screen === 'created' || screen === 'elsewhere';
  useEffect(() => {
    if (!inRoom || !saved) return;
    session.enter({ key: saved.key, role: saved.role, name: saved.me }, chosen.current === saved.key);
    chosen.current = null;
  }, [inRoom, saved]);

  // Remember what the other person calls themself. Another tab may have saved another room since.
  useEffect(() => {
    if (!saved || room.key !== saved.key || !room.peerName || room.peerName === saved.them) return;
    const stored = loadRecord(store);
    if (stored && stored.key !== saved.key) return;
    save({ ...saved, them: room.peerName });
  }, [room, saved, save]);

  const join = async (name: string) => {
    if (!link?.key) return;
    const same = saved?.key === link.key;
    // A new room by the same person: the chat history comes along (panels/carry.ts).
    const past = same ? saved.past : await carriedFrom(saved, link);
    chosen.current = link.key;
    const ok = save({ v: 1, key: link.key, me: name, them: link.name, role: same ? saved.role : 'joiner', note: link.note, ...(past?.length ? { past } : {}), ...(same && saved.proofs ? { proofs: saved.proofs } : {}) });
    setCreated(null);
    // Unsaved, the address bar is all that would bring this room back after a reload.
    if (ok) {
      clearAddress();
      setLink(null);
    }
  };

  /** replaced: the room this one takes the place of; its chat history comes along. */
  const make = async ({ me, them, note }: NewRoom, replaced: RoomRecord | null = null) => {
    const key = generateKey();
    const before = await madeFrom(replaced, key);
    chosen.current = key;
    save({ v: 1, key, me, them, role: 'maker', note, ...before });
    clearAddress();
    setLink(null);
    setCreated(key);
  };

  const keep = () => {
    clearAddress();
    setLink(null);
  };

  // A screen that puts the focus nowhere itself (the lobby): on its heading, where reading starts.
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    const heading = document.querySelector('h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus();
  }, [screen]);

  const inviteLink = saved
    ? buildInviteLink(location.origin + location.pathname, saved.key, ...(saved.role === 'maker' ? [saved.me, saved.them] as const : [saved.them, saved.me] as const), saved.note, saved.proofs)
    : '';
  const theirName = link?.name || saved?.them || '';

  return (
    <>
      {screen === 'browser' && <BrowserScreen url={location.href} name={theirName} phone={phone} />}
      {screen === 'key' && <KeyScreen key={link!.raw} link={link!} onKey={setLink} onKeep={saved && keep} />}
      {screen === 'codec' && (
        <CodecScreen name={link!.name} check={check!} retried={retried} onJoinAnyway={() => setJoinAnyway(true)}
          onRetry={() => void checkLaptop().then((c) => { setCheck(c); setRetried(true); })} />
      )}
      {screen === 'invite' && <InviteScreen key={link!.key} link={link!} savedName={saved?.me || link!.you} current={saved && saved.them} onJoin={join} onKeep={keep} />}
      {screen === 'setup' && <SetupScreen onMake={make} />}
      {screen === 'created' && <CreatedScreen link={inviteLink} roomKey={saved!.key} name={saved!.them} onLobby={() => setCreated(null)} />}
      {screen === 'elsewhere' && <ElsewhereScreen name={room.peerName || saved!.them} onUse={() => session.useThisTab()} />}
      {screen === 'lobby' && (
        <NightScreen key={saved!.key} record={saved!} session={room.key === saved!.key ? room : { ...room, phase: 'idle', peerName: '', present: false }}
          night={room.key === saved!.key ? session.night() : null}
          onRetry={() => { void session.leave().then(() => session.enter({ key: saved!.key, role: saved!.role, name: saved!.me })); }}
          inviteLink={inviteLink} noVideo={saved!.role === 'joiner' && check?.video === false} onNewLink={setLink}
          onNewRoom={() => void make({ me: saved!.me, them: room.peerName || saved!.them, note: saved!.role === 'maker' ? saved!.note : '' }, saved)} /* the other's note is not this person's to send */
          onRename={(me) => save({ ...saved!, me })} />
      )}
      {blocked && <div className="banner blocked" role="status"><p className="banner__text">{t('storage.blocked')}</p></div>}
    </>
  );
}
