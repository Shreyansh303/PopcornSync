// The control bar (D1) and the subtitles bar it turns into (D10), with the seek bar.
import { useEffect, useRef, useState, type PointerEvent as ReactPointerEvent, type ReactNode } from 'react';
import { STEP_MS } from '../../subs/keys.ts';
import type { SubsSession, SubsView } from '../../subs/session.ts';
import { formatTime } from '../../sync/notes.ts';
import { Icon } from '../icons.tsx';
import { PanelButtons } from '../screens/Panels.tsx';
import { Big } from '../parts.tsx';
import { t } from '../strings.ts';
import type { MovieFacts } from '../night/messages.ts';
import { SizeSteps } from './SizeSteps.tsx';
import { Sounds, SubsFiles, type InsideActions } from './SubsFiles.tsx';
import { Connection } from './Connection.tsx';
import { mergeRanges, type ConnectionNow } from './model.ts';

export interface SeekSource {
  position(): number | null;
  /** Where held arrows are heading, or null. */
  heading(): number | null;
  /** The stretches already on this laptop. */
  held(): [number, number][];
  seek(sec: number): void;
}

function SeekBar({ source, duration }: { source: SeekSource; duration: number }) {
  const src = useRef(source);
  src.current = source;
  const read = () => ({ at: src.current.heading() ?? src.current.position() ?? 0, heading: src.current.heading() !== null, held: mergeRanges(src.current.held()) });
  const [now, setNow] = useState(read);
  /** Under the pointer, as a fraction; dragging shows it as the spot to go to. */
  const [hover, setHover] = useState<number | null>(null);
  const [drag, setDrag] = useState<number | null>(null);
  const [focused, setFocused] = useState(false);

  useEffect(() => {
    const tick = setInterval(() => setNow(read()), 200);
    return () => clearInterval(tick);
  }, []);

  const under = (e: ReactPointerEvent<HTMLElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return Math.min(1, Math.max(0, (e.clientX - r.left) / r.width));
  };
  const at = drag !== null ? drag * duration : now.at;
  const share = (sec: number) => `${duration > 0 ? Math.min(100, Math.max(0, (sec / duration) * 100)) : 0}%`;
  const tip = hover !== null ? hover * duration : now.heading || focused ? at : null;
  return (
    <div className="seek-row tnum">
      <span className="time">{formatTime(at)}</span>
      <div className={drag !== null || hover !== null ? 'seek is-hover' : 'seek'} role="slider" tabIndex={0} aria-label={t('ctl.seek')}
        aria-valuemin={0} aria-valuemax={Math.round(duration)} aria-valuenow={Math.round(at)}
        aria-valuetext={t('ctl.seekValue', { time: formatTime(at), length: formatTime(duration) })}
        onFocus={(e) => setFocused(e.currentTarget.matches(':focus-visible'))}
        onBlur={() => setFocused(false)}
        onPointerDown={(e) => {
          if (e.button !== 0) return;
          e.currentTarget.setPointerCapture(e.pointerId);
          setDrag(under(e));
        }}
        onPointerMove={(e) => {
          setHover(under(e));
          if (drag !== null) setDrag(under(e));
        }}
        onPointerUp={(e) => {
          // One action for both, where it was let go.
          if (drag === null) return;
          src.current.seek(under(e) * duration);
          setNow({ ...now, at: under(e) * duration });
          setDrag(null);
          (e.currentTarget.closest('.player') as HTMLElement | null)?.focus();
        }}
        onPointerCancel={() => setDrag(null)}
        onPointerLeave={() => setHover(null)}>
        <div className="seek__track">
          {now.held.map(([from, to]) => (
            <div key={from} className="seek__buffered" style={{ left: share(from), width: share(to - from) }} />
          ))}
          <div className="seek__played" style={{ width: share(at) }} />
        </div>
        <div className="seek__thumb" style={{ left: share(at) }} />
        {tip !== null && <div className="tooltip seek__tip" style={{ left: share(tip) }}>{formatTime(tip)}</div>}
      </div>
      <span className="time time--total">{formatTime(duration)}</span>
    </div>
  );
}

export interface Control extends InsideActions {
  sound: MovieFacts['sound'];
  playing: boolean;
  volume: number;
  mic: 'on' | 'muted' | 'blocked' | 'off';
  subsOn: boolean;
  /** Null: there is no subtitles file to time. */
  offsetMs: number | null;
  chatOpen: boolean;
  helpOpen: boolean;
  full: boolean;
  timing: boolean;
  subs: SubsView;
  useSubs(id: string): void;
  addSubs(): void;
  play(): void;
  setVolume(v: number): void;
  toggleVolume(): void;
  toggleMic(): void;
  deaf: boolean;
  toggleDeaf(): void;
  toggleSubs(): void;
  /** In percent; this laptop's own. */
  subsSize: number;
  resizeSubs(dir: 1 | -1): void;
  connection(): ConnectionNow;
  openTiming(keyboard: boolean): void;
  closeTiming(keyboard: boolean): void;
  toggleChat(): void;
  toggleHelp(): void;
  toggleFull(): void;
}

export const signed = (ms: number) => `${ms > 0 ? '+' : ms < 0 ? '−' : ''}${(Math.abs(ms) / 1000).toFixed(1)} s`;

export function IconButton({ label, icon, onClick, pressed, alert }: { label: string; icon: Parameters<typeof Icon>[0]['name']; onClick: () => void; pressed?: boolean; alert?: boolean }) {
  return (
    <button type="button" className={alert ? 'icon-btn has-alert' : 'icon-btn'} aria-label={label} title={label} aria-pressed={pressed} onClick={onClick}>
      <Icon name={icon} />
    </button>
  );
}

export function VolumeRange({ value, onChange, label }: { value: number; onChange: (v: number) => void; label: string }) {
  return (
    <input type="range" className="volume__range" min={0} max={1} step={0.05} value={value} aria-label={label}
      aria-valuetext={`${Math.round(value * 100)}%`} style={{ ['--level' as string]: `${value * 100}%` }}
      onChange={(e) => onChange(Number(e.target.value))}
      // Given back after a drag, or the arrows would turn the volume instead of seeking.
      onPointerUp={(e) => (e.currentTarget.closest('.player') as HTMLElement | null)?.focus()} />
  );
}

export function Controls({ c, seek, duration, subs, name, react }: { c: Control; seek: SeekSource; duration: number; subs: SubsSession; name: string; react: ReactNode }) {
  const icon = (label: string, name_: Parameters<typeof Icon>[0]['name'], onClick: () => void, more: { pressed?: boolean; alert?: boolean } = {}) => (
    <IconButton label={label} icon={name_} onClick={onClick} {...more} />
  );
  const offset = c.offsetMs ?? 0;
  const micLabel = c.mic === 'blocked' ? t('ctl.micBlocked') : c.mic === 'off' ? t('mic.allow') : t(c.mic === 'muted' ? 'ctl.unmute' : 'ctl.mute');
  return (
    <>
      <SeekBar source={seek} duration={duration} />
      {c.timing && <Sounds inside={c.inside} sound={c.sound} name={name} onSound={c.onSound} />}
      {c.timing && <SubsFiles subs={c.subs} name={name} onUse={c.useSubs} onAdd={c.addSubs} inside={c.inside} onInside={c.onInside} />}
      {c.timing ? (
        <div className="controls__row timing-row" role="group" aria-label={t('ctl.timingLabel', { name })}>
          <button type="button" className="icon-btn" data-timing="back" aria-label={t('timing.back')} title={t('timing.back')} onClick={(e) => c.closeTiming(e.detail === 0)}><Icon name="back" /></button>
          <span className="timing-row__label mq">{t('timing.title')}</span>
          <button type="button" className="switch" role="switch" aria-checked={c.subsOn} aria-label={t('timing.show')} title={t('timing.show')} onClick={c.toggleSubs} />
          {c.offsetMs === null ? (!c.subs.file && !c.inside?.subs.length && <span className="timing-row__none">{t('timing.none')}</span>) : (
            <>
              <span className="timing-row__of">{t('timing.label')}</span>
              {icon(t('timing.earlier'), 'minus', () => subs.nudge(-STEP_MS))}
              <output className="timing-row__value tnum" aria-live="polite">{signed(offset)}</output>
              {icon(t('timing.later'), 'plus', () => subs.nudge(STEP_MS))}
              <span className="timing-row__hint">
                {offset === 0 ? t('timing.hintZero') : t(offset > 0 ? 'timing.hintLater' : 'timing.hintEarlier', { n: (Math.abs(offset) / 1000).toFixed(1) })}
              </span>
              <button type="button" className="btn btn--ghost btn--sm" aria-disabled={offset === 0} onClick={() => offset !== 0 && subs.resetTiming()}>{t('timing.reset')}</button>
              <span className="timing-row__size" role="group" aria-label={t('settings.subsSize')}>
                <span className="timing-row__of">{t('subs.size')}</span>
                <SizeSteps size={c.subsSize} onStep={c.resizeSubs} />
              </span>
            </>
          )}
          <div className="controls__spacer" />
          {c.offsetMs !== null && <span className="timing-row__shared"><Icon name="users" small />{t('timing.shared', { name })}</span>}
          <button type="button" className="btn btn--primary btn--sm" onClick={(e) => c.closeTiming(e.detail === 0)}><Big>{t('timing.done')}</Big></button>
        </div>
      ) : (
        <div className="controls__row">
          {icon(t(c.playing ? 'ctl.pause' : 'ctl.play'), c.playing ? 'pause' : 'play', c.play)}
          {icon(t('ctl.volume'), c.volume === 0 ? 'volumeOff' : 'volume', c.toggleVolume, { pressed: c.volume === 0 })}
          <VolumeRange label={t('ctl.volume')} value={c.volume} onChange={c.setVolume} />
          {icon(micLabel, c.mic === 'on' ? 'mic' : 'micOff', c.toggleMic, { pressed: c.mic === 'muted', alert: c.mic === 'blocked' })}
          {icon(t(c.deaf ? 'ctl.undeafen' : 'ctl.deafen'), c.deaf ? 'headphonesOff' : 'headphones', c.toggleDeaf, { pressed: c.deaf })}
          <div className="controls__spacer" />
          {react}
          <button type="button" className={c.subsOn ? 'icon-btn' : 'icon-btn is-off'} data-timing="open" aria-expanded={false} aria-label={t(c.sound ? 'ctl.soundSubs' : 'ctl.subs')} title={t(c.sound ? 'ctl.soundSubs' : 'ctl.subs')}
            onClick={(e) => c.openTiming(e.detail === 0)}><Icon name="cc" /></button>
          {icon(t('ctl.chat'), 'chat', c.toggleChat, { pressed: c.chatOpen })}
          <PanelButtons />
          <Connection read={c.connection} name={name} />
          {icon(t('ctl.help'), 'keyboard', c.toggleHelp, { pressed: c.helpOpen })}
          {icon(t(c.full ? 'ctl.exitFullscreen' : 'ctl.fullscreen'), c.full ? 'fullscreenExit' : 'fullscreen', c.toggleFull)}
        </div>
      )}
    </>
  );
}
