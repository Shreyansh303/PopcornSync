// The connection, behind the globe in the controls: how much of the movie is loaded ahead, how fast it
// comes in, how fast it has to. The person with the file sees what is loaded on the other laptop.
import { useEffect, useId, useRef, useState } from 'react';
import { Icon } from '../icons.tsx';
import { t } from '../strings.ts';
import { aheadText, connectionState, mbps, type ConnectionNow } from './model.ts';

const EVERY_MS = 1000;
/** The speed shown is the average of this many readings: windows of the movie come in bursts. */
const READINGS = 5;

export function Connection({ read, name }: { read: () => ConnectionNow; name: string }) {
  const src = useRef(read);
  src.current = read;
  const speeds = useRef<number[]>([]);
  const [now, setNow] = useState<(ConnectionNow & { state: ReturnType<typeof connectionState> }) | null>(null);

  useEffect(() => {
    const tick = () => {
      const n = src.current();
      speeds.current = [...speeds.current, n.bps].slice(-READINGS);
      const bps = speeds.current.reduce((a, b) => a + b, 0) / speeds.current.length;
      setNow({ ...n, bps, state: connectionState({ ...n, bps: Math.max(bps, n.bps) }) }); // right after a jump the average lags
    };
    tick();
    const timer = setInterval(tick, EVERY_MS);
    return () => clearInterval(timer);
  }, []);

  if (!now) return null;
  const { state } = now;
  const rows: [string, string][] = [
    [t(now.theirs ? 'conn.aheadThem' : 'conn.ahead', { name }), aheadText(now)],
    [t('conn.speed'), t('conn.mbps', { n: mbps(now.bps) })],
    [t('conn.need'), now.needBps === null ? '–' : t('conn.mbps', { n: mbps(now.needBps) })],
  ];
  return <Globe rows={rows} say={t(`conn.${state}`)} alert={state === 'short'} />;
}

/** The button and the card that shows while it is pointed at. */
export function Globe({ rows, say, alert }: { rows: [string, string][]; say: string; alert: boolean }) {
  const [open, setOpen] = useState(false);
  const id = useId();
  return (
    <span className="conn" onPointerEnter={() => setOpen(true)} onPointerLeave={() => setOpen(false)}>
      <button type="button" className={alert ? 'icon-btn has-alert' : 'icon-btn'} aria-label={t('conn.label')} aria-describedby={open ? id : undefined}
        onFocus={(e) => setOpen(e.currentTarget.matches(':focus-visible') || open)} onBlur={() => setOpen(false)}>
        <Icon name="globe" />
      </button>
      {open && (
        <span id={id} role="tooltip" className="popover conn__card">
          {rows.map(([label, value]) => (
            <span key={label} className="conn__row"><span>{label}</span> <b className="tnum">{value}</b></span>
          ))}
          <span className="conn__say">{say}</span>
        </span>
      )}
    </span>
  );
}
