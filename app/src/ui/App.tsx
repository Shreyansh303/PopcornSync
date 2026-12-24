// The designed app: which screen shows (screen.ts), the saved room and the invite in the address bar.

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { browserSupported, checkLaptop, isPhone, type LaptopCheck } from './browser.ts';
import { generateKey } from './key.ts';
import { linkInto, parseHash, type InviteLink } from './link.ts';
import { dropRecord, loadRecord, pageStore, RECORD_KEY, saveRecord, leaveTabInside, setTabInside, tabInside, withLaptops, type RoomRecord } from './record.ts';
import { forgetRoom, loadRooms, rememberRoom, ROOMS_KEY, type KnownRoom } from './rooms.ts';
import { decideScreen } from './screen.ts';
import { BrowserScreen, CodecScreen, InviteScreen, KeyScreen } from './screens/FirstRun.tsx';
import { KnockTicket } from './screens/Door.tsx';
import { ElsewhereScreen } from './screens/Elsewhere.tsx';
import { HomeScreen } from './screens/Home.tsx';
import { createNight } from './night/browser.ts';
import { NightScreen } from './screens/NightScreen.tsx';
import { CreatedScreen, SetupScreen, type NewRoom } from './screens/Setup.tsx';
import { dropHistory, madeFrom, renewedBy } from './panels/carry.ts';
import { openLaptopKey, type LaptopKey } from '../net/laptop.ts';
import { LOOK_AT, watchCrossing } from './crossing.ts';
import { FrontPage } from './front/Front.tsx';
import { RoomSession } from './session.ts';
import { moveSpots } from './spots.ts';
import { t } from './strings.ts';

// One of each for the page.
let ownLaptop: Promise<LaptopKey> | null = null;
/** Made when it is first needed: not for someone who only looks at the front page. */
const laptopKey = () => (ownLaptop ??= openLaptopKey());
export const session = new RoomSession({}, createNight, laptopKey);
const store = pageStore();

/** Takes the invite (and with it the key) out of the address bar. */
const clearAddress = () => history.replaceState(history.state, '', location.pathname + location.search);

export function DesignedApp() {
  const [saved, setSaved] = useState(() => loadRecord(store));
  /** Every room of this laptop, the saved one included. */
  const [rooms, setRooms] = useState(() => loadRooms(store, loadRecord(store)));
  const [blocked, setBlocked] = useState(store === null);
  const [link, setLink] = useState<InviteLink | null>(() => parseHash(location.hash));
  const [inside, setInside] = useState(tabInside);
  /** The key of a room just made here, while its link is being shown. */
  const [created, setCreated] = useState<string | null>(null);
  /** Past the front page, to the form. A step in the tab's history: Back leads to the front page again. */
  const [making, setMaking] = useState(() => history.state?.making === true);
  useEffect(() => {
    const onStep = (e: PopStateEvent) => setMaking(e.state?.making === true);
    window.addEventListener('popstate', onStep);
    return () => window.removeEventListener('popstate', onStep);
  }, []);
  const startMaking = () => {
    history.pushState({ making: true }, '');
    setMaking(true);
    window.scrollTo(0, 0);
  };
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
      const stored = loadRecord(store);
      if (e.key === ROOMS_KEY || e.key === RECORD_KEY) setRooms(loadRooms(store, stored));
      if (e.key === RECORD_KEY && stored) setSaved(stored);
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, []);

  const otherRoom = Boolean(link?.key && link.key !== saved?.key);
  /** The link is into another room of this laptop: it just opens. */
  const known = (otherRoom && rooms.find((r) => r.key === link!.key)) || null;
  const needCheck = browserOk && ((otherRoom && !known) || saved?.role === 'joiner');
  useEffect(() => {
    if (needCheck && !check) void checkLaptop().then(setCheck);
  }, [needCheck, check]);

  const screen = decideScreen({
    browserOk,
    saved,
    link,
    playable: check ? check.video : null,
    joinAnyway,
    rooms: rooms.length > 0 || saved !== null,
    inside,
    known: known !== null,
    created: created !== null && created === saved?.key,
    making,
    elsewhere: (room.phase === 'elsewhere' || room.phase === 'taken-over') && room.key === saved?.key,
  });

  // A link to the room this laptop is already in: nothing to ask, only the address bar to tidy.
  useEffect(() => {
    if (!browserOk || !link?.key || link.key !== saved?.key || blocked) return;
    setInside(true);
    clearAddress();
    setLink(null);
  }, [browserOk, link, saved, blocked]);

  /** The room just made, joined or opened in this tab. Other tabs follow (see above), and may get to it first. */
  const chosen = useRef<string | null>(null);

  /** Another room of this laptop, from the list or by its link. */
  const openRoom = useCallback(({ usedAt: _usedAt, ...record }: KnownRoom) => {
    chosen.current = record.key;
    setInside(true);
    setCreated(null);
    save(record);
    clearAddress();
    setLink(null);
  }, [save]);
  useEffect(() => {
    if (browserOk && known) openRoom(known);
  }, [browserOk, known, openRoom]);

  // Alone here: the other one may be waiting in another room of the two (crossing.ts).
  const [moved, setMoved] = useState<string | null>(null);
  const here = (screen === 'lobby' || screen === 'created') && room.key === saved?.key && room.phase === 'waiting' ? saved!.key : null;
  const others = rooms.filter((r) => r.key !== here).slice(0, LOOK_AT).map((r) => r.key).join(' ');
  useEffect(() => {
    if (!here || !others) return;
    const stop = watchCrossing({
      here, others: others.split(' '),
      onMove: (key) => {
        const there = loadRooms(store).find((r) => r.key === key);
        if (!there) return;
        openRoom(there);
        setMoved(there.them);
      },
    });
    return () => void stop();
  }, [here, others, openRoom]);
  useEffect(() => {
    if (moved === null) return;
    const timer = setTimeout(() => setMoved(null), 12_000);
    return () => clearTimeout(timer);
  }, [moved]);

  /** The room that the link on the screen is a new link to; undefined while that is being found out. */
  const [renews, setRenews] = useState<RoomRecord | null | undefined>(undefined);
  useEffect(() => {
    setRenews(undefined);
    if (!link?.key || !otherRoom) return;
    let gone = false;
    void renewedBy(rooms, link).then((r) => { if (!gone) setRenews(r?.room ?? null); });
    return () => { gone = true; };
  }, [link, otherRoom, rooms]);

  const inRoom = screen === 'lobby' || screen === 'created' || screen === 'elsewhere';
  useEffect(() => {
    if (!inRoom || !saved) return;
    setInside(true);
    setTabInside();
    session.enter({ key: saved.key, role: saved.role, name: saved.me, laptops: saved.laptops }, chosen.current === saved.key);
    chosen.current = null;
    setRooms(rememberRoom(store, saved));
  }, [inRoom, saved]);

  // Remember what the other person calls themself, and their laptop. Another tab may have saved another room since.
  useEffect(() => {
    if (!saved || room.key !== saved.key) return;
    const them = room.peerName || saved.them;
    const fresh = (room.laptops ?? []).filter((l) => !saved.laptops?.includes(l));
    if (them === saved.them && !fresh.length) return;
    const stored = loadRecord(store);
    if (stored && stored.key !== saved.key) return;
    save({ ...saved, them, ...withLaptops([...(saved.laptops ?? []), ...fresh]) });
  }, [room, saved, save]);

  const join = async (name: string) => {
    if (!link?.key) return;
    const same = saved?.key === link.key;
    // A new link to a room of this laptop: it takes that one's place, and the chat history comes along (panels/carry.ts).
    const renewed = same ? null : await renewedBy(rooms, link);
    const past = same ? saved.past : renewed?.past;
    if (renewed) replace(renewed.room.key, link.key);
    chosen.current = link.key;
    setInside(true);
    const ok = save({ v: 1, key: link.key, me: name, them: link.name, role: same ? saved.role : 'joiner', note: link.note, ...(past?.length ? { past } : {}), ...(same && saved.proofs ? { proofs: saved.proofs } : {}),
      // The laptop the link came from is known, and so are those of the room it takes the place of.
      ...withLaptops(same ? (saved.laptops ?? []) : [...(renewed?.room.laptops ?? []), link.laptop]) });
    setCreated(null);
    // Unsaved, the address bar is all that would bring this room back after a reload.
    if (ok) {
      clearAddress();
      setLink(null);
    }
  };

  /** A room goes from the list, and what this laptop knows about its movies goes to the new one. */
  const replace = (old: string, key: string) => {
    forgetRoom(store, old);
    moveSpots(store, old, key);
  };

  /** replaced: the room this one takes the place of; its chat history comes along. Without it the others all stay. */
  const make = async ({ me, them, note }: NewRoom, replaced: RoomRecord | null = null) => {
    const key = generateKey();
    const [before] = await Promise.all([madeFrom(replaced, key), nameLaptop()]); // the first link shown is the whole one
    if (replaced) replace(replaced.key, key);
    chosen.current = key;
    setInside(true);
    save({ v: 1, key, me, them, role: 'maker', note, ...before, ...withLaptops(replaced?.laptops ?? []) });
    clearAddress();
    setLink(null);
    setCreated(key);
  };

  const keep = () => {
    clearAddress();
    setLink(null);
  };

  /** Not the room this page is in: that one has no such button in the lobby. */
  const remove = (key: string) => {
    const last = key === saved?.key;
    if (last && inside) return;
    if (last) {
      dropRecord(store);
      setSaved(null);
      setMaking(false);
    }
    forgetRoom(store, key);
    moveSpots(store, key);
    void dropHistory(key);
    setRooms(loadRooms(store, last ? null : saved));
  };

  // A screen that puts the focus nowhere itself (the lobby): on its heading, where reading starts.
  useEffect(() => {
    if (document.activeElement !== document.body) return;
    const heading = document.querySelector('h1');
    heading?.setAttribute('tabindex', '-1');
    heading?.focus();
  }, [screen]);

  // This laptop's name in the links. A key that is gone with the page is no good there.
  const [laptop, setLaptop] = useState<string | null>(null);
  const nameLaptop = useCallback(() => laptopKey().then((k) => setLaptop(k.kept ? k.id : null)), []);
  const hasRooms = rooms.length > 0 || saved !== null;
  useEffect(() => {
    if (browserOk && hasRooms) void nameLaptop();
  }, [browserOk, hasRooms, nameLaptop]);
  const linkOf = (record: RoomRecord) => linkInto(location.origin + location.pathname, record, laptop);
  const inviteLink = saved ? linkOf(saved) : '';

  return (
    <>
      {screen === 'front' && <FrontPage phone={phone} canJoin={browserOk} onMake={startMaking} onLink={setLink} />}
      {screen === 'browser' && <BrowserScreen url={location.href} phone={phone} invited={link !== null} />}
      {screen === 'key' && <KeyScreen key={link!.raw} link={link!} onKey={setLink} onKeep={saved && keep} />}
      {screen === 'codec' && (
        <CodecScreen name={link!.name} check={check!} retried={retried} onJoinAnyway={() => setJoinAnyway(true)}
          onRetry={() => void checkLaptop().then((c) => { setCheck(c); setRetried(true); })} />
      )}
      {screen === 'invite' && <InviteScreen key={link!.key} link={link!} savedName={saved?.me || link!.you || rooms[0]?.me || ''} current={saved && saved.them} renews={renews && renews.them} onJoin={join} onKeep={keep} />}
      {screen === 'home' && <HomeScreen rooms={rooms} linkOf={linkOf} onOpen={openRoom} onRemove={remove} onNew={(next) => void make(next)} onLink={setLink} />}
      {screen === 'setup' && <SetupScreen onMake={make} />}
      {screen === 'created' && <CreatedScreen link={inviteLink} name={saved!.them} onLobby={() => setCreated(null)} />}
      {screen === 'created' && room.door?.side === 'in' && <KnockTicket key={room.door.laptop} door={room.door} onAnswer={(letIn) => session.answerDoor(room.door!.laptop, letIn)} />}
      {screen === 'elsewhere' && <ElsewhereScreen name={room.peerName || saved!.them} onUse={() => session.useThisTab()} />}
      {screen === 'lobby' && (
        <NightScreen key={saved!.key} record={saved!} session={room.key === saved!.key ? room : { ...room, phase: 'idle', peerName: '', present: false }}
          night={room.key === saved!.key ? session.night() : null} onDoor={(who, letIn) => session.answerDoor(who, letIn)}
          onRetry={() => { void session.leave().then(() => session.enter({ key: saved!.key, role: saved!.role, name: saved!.me, laptops: saved!.laptops })); }}
          onLeave={() => { void session.leave(); leaveTabInside(); setInside(false); keep(); }}
          inviteLink={inviteLink} noVideo={saved!.role === 'joiner' && check?.video === false} onNewLink={setLink}
          rooms={rooms} linkOf={linkOf} onOpenRoom={openRoom} onRemoveRoom={remove}
          onNewRoom={(next) => void make(next)} onRenewLink={(name) => void make({ me: saved!.me, them: name, note: saved!.role === 'maker' ? saved!.note : '' }, saved)}
          onRename={(me) => save({ ...saved!, me })} />
      )}
      {moved !== null && !blocked && <div className="banner blocked" role="status"><p className="banner__text">{t(moved ? 'rooms.moved' : 'rooms.movedNoName', { name: moved })}</p></div>}
      {blocked && <div className="banner blocked" role="status"><p className="banner__text">{t('storage.blocked')}</p></div>}
    </>
  );
}
