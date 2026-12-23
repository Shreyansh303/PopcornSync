// E3 to E6: the settings, in four tabs. Changes apply at once. Without sending movies ahead.
import { useEffect, useRef, useState } from 'react';
import { srtBytes } from '../../views/pickFiles.ts';
import { STEP_MS } from '../../subs/keys.ts';
import type { SubsSize } from '../../subs/settings.ts';
import type { VoiceSession } from '../../voice/session.ts';
import { CopyDetails } from '../evening/CopyDetails.tsx';
import { gatherDetails } from '../evening/gather.ts';
import { formatKey } from '../key.ts';
import { Owner, useCopy } from '../parts.tsx';
import { t } from '../strings.ts';
import { cleanText, MAX_NAME } from '../text.ts';
import { Confirm } from './Confirm.tsx';
import { NewRoomDialog } from './NewRoom.tsx';
import { usePanels } from './context.ts';
import { useChat } from './History.tsx';
import { PanelIcon } from './icons.tsx';
import { setSpaceGb, SPACE_GB, spaceGb, useSubsPrefs } from './prefs.ts';
import { tabAfter, TABS, type Tab } from './rules.ts';

export function Settings() {
  const { tab, setTab } = usePanels();
  const select = (to: Tab) => {
    setTab(to);
    document.getElementById(`tab-${to}`)?.focus();
  };
  return (
    <>
      <div className="tabs" role="tablist" aria-label={t('settings.title')}
        onKeyDown={(e) => { const to = tabAfter(e.key, tab); if (to) { e.preventDefault(); e.stopPropagation(); select(to); } }}>
        {TABS.map((id) => (
          <button key={id} id={`tab-${id}`} type="button" className="tab" role="tab" aria-selected={tab === id} aria-controls="tabpanel"
            tabIndex={tab === id ? 0 : -1} onClick={() => setTab(id)}>{t(`settings.tab.${id}`)}</button>
        ))}
      </div>
      <div id="tabpanel" className="panel__body" role="tabpanel" aria-labelledby={`tab-${tab}`}>
        {tab === 'you' ? <You /> : tab === 'subs' ? <Subtitles /> : tab === 'storage' ? <Storage /> : <Room />}
      </div>
    </>
  );
}

// ---- You and sound ----------------------------------------------------------------------------

function You() {
  const { night, name } = usePanels();
  return (
    <>
      <Name />
      {night?.voice ? <Sound voice={night.voice} name={name} /> : <p className="setting__desc">{t('settings.noSound')}</p>}
    </>
  );
}

/** A new name is joined with again (names travel in the hello), so it is taken on Enter or leaving. */
function Name() {
  const { record, name, snapshot: s, onRename } = usePanels();
  const [value, setValue] = useState(record.me);
  const typed = useRef(value);
  const set = (v: string) => { typed.current = v; setValue(v); };
  useEffect(() => set(record.me), [record.me]);
  const commit = () => {
    const clean = cleanText(typed.current, MAX_NAME);
    if (!clean) return set(record.me);
    set(clean);
    if (clean !== record.me) onRename(clean);
  };
  const watching = s.stage === 'watching' || s.stage === 'countdown';
  // What joining again costs right now, if anything.
  const felt = s.role === 'host' && s.movie ? t('settings.nameFeltHost')
    : watching ? t('settings.nameFeltWatching')
    : s.ready.you ? t('settings.nameFeltReady')
    : null;
  return (
    <div className="setting">
      <label className="setting__title" htmlFor="set-name">{t('settings.name')}</label>
      <input id="set-name" className="input" value={value} maxLength={MAX_NAME} autoComplete="off"
        onChange={(e) => set(e.target.value)} onBlur={commit}
        onKeyDown={(e) => {
          if (e.key === 'Enter') commit();
          if (e.key === 'Escape') set(record.me); // leaving the field then changes nothing
        }} />
      <p className="setting__desc">{t('settings.nameHint', { name })}</p>
      {felt && cleanText(value, MAX_NAME) !== record.me && <p className="setting__desc" role="status"><strong>{felt}</strong></p>}
    </div>
  );
}

const SEGMENTS = 14;

function Sound({ voice, name }: { voice: VoiceSession; name: string }) {
  const [, setVersion] = useState(0);
  const bump = () => setVersion((v) => v + 1);
  useEffect(() => {
    const off = voice.events.on('change', bump);
    const timer = window.setInterval(bump, 100); // the level
    void voice.mic.listDevices();
    return () => {
      off();
      window.clearInterval(timer);
    };
  }, [voice]);

  const s = voice.stats();
  const inputs = voice.devices.filter((d) => d.kind === 'audioinput' && d.deviceId && d.deviceId !== 'default');
  const outputs = voice.devices.filter((d) => d.kind === 'audiooutput' && d.deviceId && d.deviceId !== 'default');
  const lit = Math.round(Math.min(1, Math.sqrt(s.levels.self)) * SEGMENTS);
  const trouble = s.mic === 'blocked' ? `${t('mic.blockedTitle')}. ${t('mic.stepsWindowed')}`
    : s.mic === 'no-device' || s.mic === 'lost' ? t('mic.none')
    : s.mic === 'busy' || s.mic === 'error' ? t('mic.failed')
    : null;
  return (
    <>
      <div className="setting">
        <label className="setting__title" htmlFor="set-mic">{t('settings.mic')}</label>
        <select id="set-mic" className="select" value={inputs.some((d) => d.deviceId === s.micDevice) ? s.micDevice! : ''} onChange={(e) => { void voice.chooseMic(e.target.value || null); bump(); }}>
          <option value="">{t('settings.default')}</option>
          {inputs.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `${t('settings.mic')} ${i + 1}`}</option>)}
        </select>
        {trouble && <p className="setting__desc" role="status">{trouble}</p>}
        {s.mic === 'on' ? (
          <div className="setting__row">
            <span className="fine panel__label">{t('settings.micLevel')}</span>
            <div className="meter panel__grow" role="img" aria-label={t('settings.micTest')} data-level={lit}>
              {Array.from({ length: SEGMENTS }, (_, i) => <i key={i} className={i < lit ? 'on' : undefined} />)}
            </div>
          </div>
        ) : (
          <div><button type="button" className="btn btn--secondary btn--sm" disabled={s.mic === 'asking'} onClick={() => void voice.start()}>{t(s.mic === 'idle' || s.mic === 'asking' ? 'mic.allow' : 'mic.retry')}</button></div>
        )}
      </div>
      {s.output.canPick && (
        <div className="setting">
          <label className="setting__title" htmlFor="set-out">{t('settings.output')}</label>
          <select id="set-out" className="select" value={outputs.some((d) => d.deviceId === s.output.sink) ? s.output.sink! : ''} onChange={(e) => { void voice.chooseOutput(e.target.value || null); bump(); }}>
            <option value="">{t('settings.default')}</option>
            {outputs.map((d, i) => <option key={d.deviceId} value={d.deviceId}>{d.label || `${t('settings.output')} ${i + 1}`}</option>)}
          </select>
          <p className="setting__desc">{t('settings.outputHint', { name })}</p>
        </div>
      )}
      <div className="setting">
        <Volume id="set-movie-volume" label={t('settings.movieVolume')} value={s.volumes.movie} onChange={(v) => voice.setMovieVolume(v)} />
        <Volume id="set-voice-volume" label={t('settings.voiceVolume', { name })} value={s.volumes.voice} onChange={(v) => voice.setVoiceVolume(v)} />
        <p className="setting__desc">{t('settings.volumeHint', { name })}</p>
      </div>
    </>
  );
}

function Volume({ id, label, value, onChange }: { id: string; label: string; value: number; onChange: (v: number) => void }) {
  const percent = Math.round(value * 100);
  return (
    <>
      <label className="setting__title" htmlFor={id}>{label}</label>
      <input id={id} className="range" type="range" min={0} max={100} step={5} value={percent} style={{ '--fill': `${percent}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value) / 100)} />
    </>
  );
}

// ---- Subtitles --------------------------------------------------------------------------------

const SIZES: SubsSize[] = ['s', 'm', 'l', 'xl'];
const seconds = (ms: number) => (Math.abs(ms) / 1000).toFixed(1);

function Subtitles() {
  const { night, name, snapshot: s } = usePanels();
  const [prefs, setPrefs] = useSubsPrefs();
  const input = useRef<HTMLInputElement>(null);
  const file = s.subs.file;
  const offset = s.subs.offsetMs;
  return (
    <>
      <div className="setting">
        <span className="setting__title">{t('settings.subsFile', { name })}</span>
        {file ? (
          <div className="file-row">
            <PanelIcon name="cc" size="sm" />
            <span className="file-row__name">{file.name}</span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => input.current?.click()}>{t('settings.subsChange')}</button>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => night?.subs.remove()}>{t('settings.subsRemove')}</button>
          </div>
        ) : (
          <div><button type="button" className="btn btn--secondary btn--sm" disabled={!night} onClick={() => input.current?.click()}>{t('settings.subsAdd')}</button></div>
        )}
        <input ref={input} id="set-subs-file" type="file" accept=".srt" hidden
          onChange={(e) => {
            const picked = e.target.files?.[0];
            e.target.value = ''; // so the same file can be chosen again
            if (picked) void srtBytes(picked).then((bytes) => night?.addSubtitles(picked.name, bytes));
          }} />
        {s.subs.problem && <p className="setting__desc" role="alert"><strong>{s.subs.problem}</strong></p>}
        {file && !file.ready && !s.subs.problem && <p className="setting__desc">{t('settings.subsGetting', { percent: Math.floor((100 * file.received) / Math.max(1, file.size)) })}</p>}
        {file?.ready && s.linked && (
          <p className="setting__desc">{t(file.from === 'you' ? 'settings.subsAddedByYou' : 'settings.subsAddedByThem', { name })}</p>
        )}
      </div>
      <div className="setting">
        <span className="setting__title">{t('settings.subsTiming', { name })}</span>
        <div className="setting__row">
          <button type="button" className="icon-btn" aria-label={t('timing.earlier')} disabled={!file} onClick={() => night?.subs.nudge(-STEP_MS)}><PanelIcon name="minus" /></button>
          <span className="stepper__value tnum panel__offset" aria-live="polite">{`${offset > 0 ? '+' : offset < 0 ? '−' : ''}${seconds(offset)} s`}</span>
          <button type="button" className="icon-btn" aria-label={t('timing.later')} disabled={!file} onClick={() => night?.subs.nudge(STEP_MS)}><PanelIcon name="plus" /></button>
          <button type="button" className="btn btn--ghost btn--sm" disabled={offset === 0} onClick={() => night?.subs.resetTiming()}>{t('timing.reset')}</button>
        </div>
        <p className="setting__desc">
          {offset === 0 ? t('settings.subsTimingZero') : t(offset > 0 ? 'settings.subsTimingLater' : 'settings.subsTimingEarlier', { n: seconds(offset) })}
        </p>
      </div>
      <div className="setting">
        <span className="setting__title" id="set-size">{t('settings.subsSize')}</span>
        <div className="segmented" role="radiogroup" aria-labelledby="set-size">
          {SIZES.map((size) => (
            <label key={size}>
              <input type="radio" name="subs-size" value={size} checked={prefs.size === size} onChange={() => setPrefs({ size })} />
              <span>{t(`settings.subsSize.${size}`)}</span>
            </label>
          ))}
        </div>
      </div>
      <div className="setting">
        <div className="switch-row">
          <button type="button" className="switch" role="switch" aria-checked={prefs.box} aria-labelledby="set-box" onClick={() => setPrefs({ box: !prefs.box })} />
          <div className="switch-row__text">
            <span id="set-box" className="switch-row__title">{t('settings.subsBox')}</span>
            <span className="switch-row__desc">{t('settings.subsBoxHint')}</span>
          </div>
        </div>
      </div>
    </>
  );
}

// ---- Storage ----------------------------------------------------------------------------------

const size = (bytes: number) => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(bytes >= 1e11 ? 0 : 1)} GB` : `${Math.round(bytes / 1e6)} MB`);

function Storage() {
  const { night } = usePanels();
  const [gb, setGb] = useState(() => spaceGb());
  const [disk, setDisk] = useState<{ usage: number; quota: number } | null>(null);
  const [, setTick] = useState(0);
  useEffect(() => {
    let gone = false;
    const read = () => {
      setTick((n) => n + 1);
      void navigator.storage?.estimate?.().then((e) => {
        if (!gone && e.usage !== undefined && e.quota !== undefined) setDisk({ usage: e.usage, quota: e.quota });
      }, () => {});
    };
    read();
    const timer = window.setInterval(read, 1000);
    return () => {
      gone = true;
      window.clearInterval(timer);
    };
  }, []);
  const viewer = night?.parts().viewer;
  const now = viewer?.storage?.() ?? null;
  const share = now ? Math.min(100, (100 * now.bytes) / now.capBytes) : 0;
  return (
    <>
      <div className="setting">
        <label className="setting__title" htmlFor="set-space">{t('settings.space')}</label>
        <select id="set-space" className="select" value={gb} onChange={(e) => { setSpaceGb(Number(e.target.value)); setGb(spaceGb()); }}>
          {SPACE_GB.map((n, i) => <option key={n} value={n}>{t(i === 0 ? 'settings.spaceRecommended' : 'settings.spaceOption', { n })}</option>)}
        </select>
        {now ? (
          <div className="usage">
            <div className="progress" style={{ '--value': `${share}%` } as React.CSSProperties}><div className="progress__fill" /></div>
            <span className="tnum">{t('settings.spaceUse', { used: size(now.bytes), minutes: Math.round((viewer!.leadSec() ?? 0) / 60) })}</span>
          </div>
        ) : (
          <p className="setting__desc">{t('settings.spaceIdle')}</p>
        )}
        {now && now.capBytes !== gb * 1e9 && <p className="setting__desc" role="status"><strong>{t('settings.spaceNext')}</strong></p>}
      </div>
      <div className="setting">
        <span className="setting__title">{t('settings.disk')}</span>
        <p className="setting__desc tnum">{disk ? t('settings.diskValue', { used: size(disk.usage), free: size(Math.max(0, disk.quota - disk.usage)) }) : t('settings.diskUnknown')}</p>
      </div>
    </>
  );
}

// ---- Room and chat ----------------------------------------------------------------------------

function Room() {
  const { night, name, record, inviteLink, onNewRoom, onRenewLink, close } = usePanels();
  const { copied, failed, copy } = useCopy();
  const [shown, setShown] = useState(false);
  const [asking, setAsking] = useState<'chat' | 'link' | 'room' | null>(null);
  const chat = night?.chat ?? null;
  useChat(chat);
  const count = chat?.stats().count ?? 0;
  return (
    <>
      <div className="setting">
        <span className="setting__title">{t('settings.invite')}</span>
        <button type="button" className="btn btn--secondary" onClick={() => copy(inviteLink)}>
          <PanelIcon name={copied ? 'check' : 'copy'} />
          <span aria-live="polite">{copied ? t('created.copied') : t('settings.inviteCopy')}</span>
        </button>
        {/* The link holds the key: it is written out only once the key is shown. */}
        {failed && !shown && <p className="setting__desc" role="alert">{t('settings.copyFailed')}</p>}
        {failed && shown && <input className="input" readOnly aria-label={t('settings.invite')} value={inviteLink} onFocus={(e) => e.target.select()} />}
        <p className="setting__desc">{t('settings.inviteHint', { name })}</p>
      </div>
      <div className="setting">
        <span className="setting__title">{t('settings.key')}</span>
        <div className="setting__row panel__key">
          <span className="key tnum">{shown ? formatKey(record.key) : '••••-'.repeat(6) + '••••'}</span>
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => setShown(!shown)}>
            <PanelIcon name="eye" size="sm" />{t(shown ? 'settings.keyHide' : 'settings.keyShow')}
          </button>
        </div>
        <p className="setting__desc">{t('settings.keyHint')}</p>
      </div>
      <div className="setting">
        <span className="setting__title">{t('settings.chat')}</span>
        <p className="setting__desc">{t('settings.chatCount', { count, name })}</p>
        <div><button type="button" className="btn btn--danger btn--sm" disabled={count === 0} onClick={() => setAsking('chat')}><PanelIcon name="trash" size="sm" />{t('settings.chatDelete')}</button></div>
      </div>
      <div className="setting">
        <span className="setting__title">{t('settings.newLink')}</span>
        <p className="setting__desc">{t('settings.newLinkHint', { name })}</p>
        <div><button type="button" className="btn btn--danger btn--sm" onClick={() => setAsking('link')}><PanelIcon name="key" size="sm" />{t('settings.newLinkBtn')}</button></div>
      </div>
      <div className="setting">
        <span className="setting__title">{t('settings.newRoom')}</span>
        <p className="setting__desc">{t('settings.newRoomHint', { name })}</p>
        <div><button type="button" className="btn btn--secondary btn--sm" onClick={() => setAsking('room')}><PanelIcon name="plus" size="sm" />{t('settings.newRoomBtn')}</button></div>
      </div>
      {/* T24: for when something is wrong. */}
      <div className="setting">
        <span className="setting__title">{t('details.title')}</span>
        <p className="setting__desc">{t('details.hint')}</p>
        <div><CopyDetails className="btn btn--secondary btn--sm" details={() => gatherDetails(night)} /></div>
      </div>
      <Owner />
      {asking === 'chat' && (
        <Confirm title={t('confirm.chat.title', { count })} body={t('confirm.chat.body', { name })} keep={t('confirm.chat.cancel')}
          ok={t('confirm.chat.ok')} icon="trash"
          onKeep={() => setAsking(null)}
          onOk={() => {
            chat?.deleteAll();
            setAsking(null);
            document.querySelector<HTMLElement>('.panel__close')?.focus(); // the button that asked is off now
          }} />
      )}
      {asking === 'link' && (
        <Confirm title={t('confirm.newLink.title')} body={t('confirm.newLink.body', { name })} keep={t('confirm.newLink.keep')} ok={t('confirm.newLink.ok')}
          onKeep={() => setAsking(null)}
          onOk={() => {
            setAsking(null);
            close();
            onRenewLink(name);
          }} />
      )}
      {asking === 'room' && (
        <NewRoomDialog me={record.me} onKeep={() => setAsking(null)}
          onMake={(room) => {
            setAsking(null);
            close();
            onNewRoom(room);
          }} />
      )}
    </>
  );
}
