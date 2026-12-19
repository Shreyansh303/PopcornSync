import { useState, useSyncExternalStore } from 'react';
import { logFileName } from './lib/log.ts';
import { DEFAULT_PACER } from './lib/pacer.ts';
import { Session, type Phase, type View } from './lib/session.ts';
import { fmtDuration } from './lib/summary.ts';

const session = new Session();

const ROOM_KEY = 'popcornsync-connection:room';
const PASS_KEY = 'popcornsync-connection:passphrase';

const TARGETS = [
  { value: '28', label: '28 Mbps', mbps: 28 },
  { value: '70', label: '70 Mbps', mbps: 70 },
  { value: 'max', label: 'Max', mbps: null },
] as const;

const DURATIONS = [
  { value: '1800', label: '30 min' },
  { value: '120', label: '2 min (quick check)' },
] as const;

const read = (key: string) => {
  try {
    return localStorage.getItem(key) ?? '';
  } catch {
    return '';
  }
};

const write = (key: string, value: string | null) => {
  try {
    if (value === null) localStorage.removeItem(key);
    else localStorage.setItem(key, value);
  } catch {
    // Storage can be unavailable (private mode); the form still works.
  }
};

const PHASE_TEXT: Record<Phase, string> = {
  idle: 'Not in a room',
  waiting: 'Waiting for the other side to join',
  linking: 'Found the other side, opening the data channels',
  connected: 'Connected',
  'peer-left': 'The other side left. Waiting for them to rejoin',
  leaving: 'Leaving',
};

const mbps = (x: number | null | undefined) => (x === null || x === undefined ? '-' : `${x.toFixed(1)} Mbps`);
const bytes = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(2)} MiB` : `${Math.round(n / 1024)} KiB`);
const ms = (x: number | null) => (x === null ? '-' : `${x.toFixed(1)} ms`);

export function App() {
  const view = useSyncExternalStore(session.subscribe, session.getView);
  const [room, setRoom] = useState(() => read(ROOM_KEY));
  const [pass, setPass] = useState(() => read(PASS_KEY));
  const [target, setTarget] = useState<string>('28');
  const [duration, setDuration] = useState<string>('1800');
  const [copyNote, setCopyNote] = useState('');
  const [manualCopy, setManualCopy] = useState<string | null>(null);

  const joined = view.phase !== 'idle';

  const onJoin = (e: React.FormEvent) => {
    e.preventDefault();
    if (!room.trim() || !pass) return;
    write(ROOM_KEY, room.trim());
    write(PASS_KEY, pass);
    session.join(room, pass);
  };

  const onForget = () => {
    write(PASS_KEY, null);
    setPass('');
  };

  const onSend = () => {
    const t = TARGETS.find((x) => x.value === target) ?? TARGETS[0];
    session.startSending({ targetMbps: t.mbps, durationS: Number(duration) });
  };

  const onDownload = () => {
    const json = JSON.stringify(session.buildLog(), null, 1);
    const url = URL.createObjectURL(new Blob([json], { type: 'application/json' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = logFileName();
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10000);
  };

  const onCopy = async () => {
    const text = session.summaryText() ?? statusText(view);
    try {
      await navigator.clipboard.writeText(text);
      setManualCopy(null);
      setCopyNote('Copied');
      setTimeout(() => setCopyNote(''), 2000);
    } catch {
      setManualCopy(text);
      setCopyNote('Copy was blocked; select the text below and copy it');
    }
  };

  const t = view.test;
  const sendAvg = t?.role === 'sender' ? t.avgMbps : null;
  const recvAvg = t?.role === 'receiver' ? t.avgMbps : null;

  return (
    <main>
      <h1>PopcornSync connection spike</h1>
      <p className="muted">
        Links two browsers through public Nostr relays, opens a direct WebRTC data channel and checks whether it can hold a
        movie's bitrate. Nothing but test bytes is sent.
      </p>

      {!joined ? (
        <form className="join" onSubmit={onJoin}>
          <label>
            Room name
            <input value={room} onChange={(e) => setRoom(e.target.value)} autoComplete="off" required />
          </label>
          <label>
            Passphrase
            <input type="password" value={pass} onChange={(e) => setPass(e.target.value)} autoComplete="off" required />
          </label>
          <button type="submit" disabled={!room.trim() || !pass}>
            Join
          </button>
          <button type="button" onClick={onForget} disabled={!read(PASS_KEY)}>
            Forget saved passphrase
          </button>
          <p className="muted">Both sides type the same room name and passphrase. The passphrase is kept in this browser only.</p>
        </form>
      ) : (
        <div className="controls">
          <span className={`phase phase-${view.phase}`}>{PHASE_TEXT[view.phase]}</span>
          {(view.phase === 'waiting' || view.phase === 'peer-left') && (
            <span className="muted">
              relays connected: {view.relays.open} of {view.relays.total}
            </span>
          )}
          <span className="muted">room: {view.room}</span>
          <button onClick={() => void session.leave()} disabled={view.phase === 'leaving'}>
            Leave room
          </button>
        </div>
      )}

      {view.phase === 'connected' && (
        <div className="controls">
          <label>
            Target{' '}
            <select value={target} onChange={(e) => setTarget(e.target.value)} disabled={!!t}>
              {TARGETS.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
          <label>
            Duration{' '}
            <select value={duration} onChange={(e) => setDuration(e.target.value)} disabled={!!t}>
              {DURATIONS.map((x) => (
                <option key={x.value} value={x.value}>
                  {x.label}
                </option>
              ))}
            </select>
          </label>
          {t ? (
            <button onClick={() => session.stopTest()}>Stop test</button>
          ) : (
            <button onClick={onSend}>I send</button>
          )}
          <span className="muted">
            Receiver: keep this tab in front for the whole run. If the receiver tab is hidden for 5 s or more, a paced run is INCONCLUSIVE.
          </span>
        </div>
      )}

      <table className="live">
        <tbody>
          <tr>
            <th></th>
            <th>Last second</th>
            <th>Test average</th>
          </tr>
          <tr>
            <td>This side sends</td>
            <td>{mbps(view.current?.sendMbps)}</td>
            <td>{mbps(sendAvg)}</td>
          </tr>
          <tr>
            <td>This side receives</td>
            <td>{mbps(view.current?.recvMbps)}</td>
            <td>{mbps(recvAvg)}</td>
          </tr>
          <tr>
            <td>Target</td>
            <td colSpan={2}>
              {t
                ? t.targetMbps === null
                  ? 'Max (as fast as flow control allows)'
                  : `${t.targetMbps} Mbps (paced at ${(t.targetMbps * DEFAULT_PACER.headroom).toFixed(1)} Mbps for headroom)`
                : '-'}
            </td>
          </tr>
          <tr>
            <td>Test</td>
            <td colSpan={2}>
              {t
                ? `${t.role === 'sender' ? 'sending' : 'receiving'} (${t.state}), ${fmtDuration(t.elapsedS)} of ${fmtDuration(t.durationS)}, ` +
                  `${t.messages} messages` +
                  (t.ackedMsgs !== null ? `, ${t.ackedMsgs} confirmed by receiver` : '') +
                  (t.stalls !== null ? `, ${t.stalls} stalls, ${t.gaps} sequence gaps` : '')
                : view.testsDone
                  ? `${view.testsDone} test(s) done`
                  : 'none yet'}
            </td>
          </tr>
          <tr>
            <td>Send buffer (bufferedAmount)</td>
            <td colSpan={2}>
              {bytes(view.bufferedAmount)}{' '}
              <span className="muted">
                (refill below {bytes(DEFAULT_PACER.lowWaterBytes)}, cap {bytes(DEFAULT_PACER.highWaterBytes)})
              </span>
            </td>
          </tr>
          <tr>
            <td>Round trip</td>
            <td colSpan={2}>
              {ms(view.rttMs)} app ping <span className="muted">/ {ms(view.iceRttMs)} ICE</span>
            </td>
          </tr>
          <tr>
            <td>Connection</td>
            <td colSpan={2}>
              <strong>{view.connection}</strong> <span className="muted">{view.pairText}</span>
            </td>
          </tr>
          <tr>
            <td>Tabs</td>
            <td colSpan={2}>
              this tab {view.selfVis}, other tab {view.peerVis ?? '-'}
            </td>
          </tr>
        </tbody>
      </table>

      <div className="controls">
        <button onClick={onDownload}>Download log</button>
        <button onClick={() => void onCopy()}>Copy summary</button>
        <span className="muted">{copyNote}</span>
      </div>
      {manualCopy && <textarea className="manual" readOnly value={manualCopy} onFocus={(e) => e.target.select()} />}

      {view.lastSummary && (
        <>
          <h3>Last test</h3>
          <pre className="summary">{view.lastSummary}</pre>
        </>
      )}

      <h3>Events (newest first)</h3>
      <ol className="events" reversed>
        {view.recentEvents.map((e, k) => (
          <li key={`${e.at}-${k}`}>
            <code>{e.t.toFixed(1)}s</code> <strong>{e.type}</strong> {e.data ? <span className="muted">{JSON.stringify(e.data)}</span> : null}
          </li>
        ))}
      </ol>
    </main>
  );
}

function statusText(v: View): string {
  return [
    'PopcornSync connection spike: no test finished yet',
    `Status: ${PHASE_TEXT[v.phase]}`,
    `Connection: ${v.connection} ${v.pairText}`,
    `Round trip: ${ms(v.rttMs)} app, ${ms(v.iceRttMs)} ICE`,
    `This browser: ${navigator.userAgent}`,
  ].join('\n');
}
