import { useEffect, useRef, useState, type FormEvent } from 'react';
import { DEV_EXTENSIONS, DEV_TEST_MAX_WINDOWS, DEV_TEST_WINDOW_BYTES, devTestIndexes, randomWindow } from '../net/devTest.ts';
import { joinRoom, toMbps, type Role, type Room, type RoomStats } from '../net/index.ts';
import type { LogEntry } from '../net/log.ts';

// Plain dev panel for the net layer: join a room, watch the link, send a test transfer. No design work.

const MiB = 1024 * 1024;

interface TestState {
  tag: number;
  /** Bytes per window, and windows in the transfer. */
  windowBytes: number;
  count: number;
  role: 'sending' | 'receiving';
  startedAt: number;
  rtts: number[];
  /** Receiver: request ids not delivered yet. */
  ids: Set<number>;
  /** Sender: requests served so far. Receiver: windows received. */
  done: number;
  maxGapMs: number;
  result: string | null;
  /** Sender only: the random bytes of one window (sent count times), made before the offer so making them does not overlap the transfer. */
  data?: Uint8Array<ArrayBuffer>;
}

const fmtMs = (n: number | null | undefined) => (typeof n === 'number' ? `${Math.round(n)} ms` : '…');
const pct = (sorted: number[], p: number) => sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * p))];
const rttSummary = (rtts: number[]) => {
  if (!rtts.length) return 'no RTT samples';
  const sorted = [...rtts].sort((a, b) => a - b);
  const over = rtts.filter((r) => r > 100).length;
  const list = rtts.length <= 60 ? ` (${rtts.map((r) => Math.round(r)).join(' ')})` : '';
  return `control RTT during the transfer: max ${sorted[sorted.length - 1].toFixed(1)} ms, p99 ${pct(sorted, 0.99).toFixed(1)} ms, p95 ${pct(sorted, 0.95).toFixed(1)} ms, median ${pct(sorted, 0.5).toFixed(1)} ms, avg ${(rtts.reduce((a, b) => a + b, 0) / rtts.length).toFixed(1)} ms, ${over} of ${rtts.length} samples (every 100 ms) over 100 ms${list}`;
};

export function NetDevPanel() {
  const [roomName, setRoomName] = useState('');
  const [passphrase, setPassphrase] = useState('');
  const [name, setName] = useState('');
  const [role, setRole] = useState<Role>('host');
  const [testMiB, setTestMiB] = useState(50);
  const maxTestMiB = (DEV_TEST_MAX_WINDOWS * DEV_TEST_WINDOW_BYTES) / MiB;
  const [room, setRoom] = useState<Room | null>(null);
  const [stats, setStats] = useState<RoomStats | null>(null);
  const [log, setLog] = useState<readonly LogEntry[]>([]);
  const [notes, setNotes] = useState<string[]>([]);
  const [test, setTest] = useState<TestState | null>(null);
  const testRef = useRef<TestState | null>(null);

  const note = (s: string) => setNotes((n) => [`${new Date().toLocaleTimeString()} ${s}`, ...n].slice(0, 30));
  const updateTest = (t: TestState | null) => {
    testRef.current = t;
    setTest(t ? { ...t } : null);
  };

  useEffect(() => {
    if (!room) return;
    const tick = setInterval(() => {
      setStats(room.stats());
      setLog([...room.log.entries()].slice(-15).reverse());
    }, 500);
    const offs = [
      room.events.on('status', (p) => note(`status: ${p}`)),
      room.events.on('peer-arrived', () => note('someone is connecting')),
      room.events.on('peer-connected', (p) => note(`connected to ${p.name} (${p.role})${p.restored ? ', restored' : ''}`)),
      room.events.on('peer-left', (p) => note(`${p.name} left (${p.reason})`)),
      room.events.on('link-lost', (p) => note(`link lost: ${p.reason}`)),
      room.events.on('link-restored', (p) => note(`link restored with ${p.name}`)),
      room.events.on('room-full', (p) => note(p.side === 'rejected-us' ? 'room full: this room already has two people' : `room full: turned away ${p.name ?? 'someone'}`)),
      room.events.on('connection-kind', (k) => note(`connection: ${k.words}; ${k.text}`)),
      room.events.on('retrying', (r) => note(`retrying (attempt ${r.attempt}) in ${r.inMs} ms: ${r.reason}`)),
      room.events.on('error', (e) => note(`error ${e.code}: ${e.message}`)),
      room.events.on('elsewhere', () => note('this room is open in another tab of this browser; this tab waits')),
      room.events.on('taken-over', () => note('another tab took this room over; this tab has left')),
      room.events.on('message', (m) => {
        if (m.t === 'dev.ping') room.send({ t: 'dev.pong', ts: m.ts });
        else if (m.t === 'dev.pong') {
          const t = testRef.current;
          if (t && !t.result) t.rtts.push(performance.now() - (m.ts as number));
        } else if (m.t === 'dev.test-offer') {
          const count = m.count as number;
          const ids = room.request(devTestIndexes(count));
          if (!ids) return note('test offer refused: not linked or too many requests');
          updateTest({ tag: m.tag as number, windowBytes: m.bytes as number, count, role: 'receiving', startedAt: performance.now(), rtts: [], ids: new Set(ids), done: 0, maxGapMs: 0, result: null });
        } else if (m.t === 'dev.test-result') {
          const t = testRef.current;
          if (!t || t.tag !== m.tag || t.role !== 'sending') return;
          const secs = (m.ms as number) / 1000;
          const verdict = m.ok
            ? `arrived intact (length and SHA-256 of each window checked on the other side): ${((m.bytes as number) / MiB).toFixed(0)} MiB in ${secs.toFixed(2)} s, ${toMbps((m.bytes as number) / secs)} Mbps, longest gap between frames ${fmtMs(m.maxGapMs as number | undefined)}`
            : `failed on the other side: ${String(m.reason)}`;
          updateTest({ ...t, data: undefined, result: `${verdict}; ${rttSummary(t.rtts)}` });
        }
      }),
      room.events.on('request', (r) => {
        const t = testRef.current;
        if (t && t.role === 'sending' && t.data && t.done < t.count && devTestIndexes(t.count).includes(r.index)) {
          // The clock starts with the first request; every window is the same random bytes.
          updateTest({ ...t, done: t.done + 1, ...(t.done === 0 ? { startedAt: performance.now(), rtts: [] } : {}) });
          room.supply(r, t.data);
        } else room.failRequest(r, 'not-available', 'this dev panel only serves its own test transfer');
      }),
      room.events.on('window', (w) => {
        const t = testRef.current;
        if (!t || t.role !== 'receiving' || !t.ids.has(w.id) || t.result) return;
        t.ids.delete(w.id);
        const next = { ...t, done: t.done + 1, maxGapMs: Math.max(t.maxGapMs, w.maxGapMs) };
        if (next.done < t.count) return updateTest(next);
        const ms = performance.now() - t.startedAt;
        const total = t.count * t.windowBytes;
        room.send({ t: 'dev.test-result', tag: t.tag, ok: true, bytes: total, ms, maxGapMs: next.maxGapMs });
        updateTest({ ...next, result: `arrived intact (length and SHA-256 of each window checked): ${t.count} x ${(t.windowBytes / MiB).toFixed(0)} MiB = ${(total / MiB).toFixed(0)} MiB in ${(ms / 1000).toFixed(2)} s, ${toMbps(total / (ms / 1000))} Mbps, longest gap between frames ${next.maxGapMs} ms; ${rttSummary(t.rtts)}` });
      }),
      room.events.on('window-failed', (f) => {
        const t = testRef.current;
        if (!t || t.role !== 'receiving' || !t.ids.has(f.id) || t.result) return;
        t.ids.delete(f.id);
        room.cancel([...t.ids]);
        room.send({ t: 'dev.test-result', tag: t.tag, ok: false, bytes: 0, ms: performance.now() - t.startedAt, reason: `${f.reason} (window ${t.done + 1} of ${t.count})`.slice(0, 200) });
        updateTest({ ...t, result: `failed: ${f.reason} (after ${t.done} of ${t.count} windows)` });
      }),
    ];
    return () => {
      clearInterval(tick);
      for (const off of offs) off();
    };
  }, [room]);

  useEffect(() => () => void room?.leave(), [room]);

  // While a test window is moving, measure the control round trip every 100 ms (both sides).
  const testRunning = test !== null && test.result === null;
  useEffect(() => {
    if (!room || !testRunning) return;
    const timer = setInterval(() => room.send({ t: 'dev.ping', ts: performance.now() }), 100);
    return () => clearInterval(timer);
  }, [room, testRunning]);

  const join = (e: FormEvent) => {
    e.preventDefault();
    if (room || !roomName.trim() || !passphrase || !name.trim()) return;
    // Dev switches: ?ctlprio=0 turns off the control channel priority, ?maxmbps=N caps the send rate,
    // ?tabs=0 turns off the one-tab-per-room rule (for the two-tab test in one browser).
    const params = new URLSearchParams(location.search);
    const controlPriority = params.get('ctlprio') !== '0';
    const maxMbps = Number(params.get('maxmbps'));
    const scheduler = maxMbps > 0 ? { maxRateBps: (maxMbps * 1e6) / 8 } : undefined;
    const tabs = params.get('tabs') === '0' ? null : undefined;
    const r = joinRoom(roomName, passphrase, name, { role, extensions: DEV_EXTENSIONS, controlPriority, scheduler, tabs });
    setRoom(r);
    setStats(r.stats());
    note(`joined ${r.roomName} as ${role}${controlPriority ? '' : ' (control priority off)'}`);
  };

  const leave = async () => {
    const r = room;
    setRoom(null);
    updateTest(null);
    await r?.leave();
    note('left');
  };

  const sendTest = () => {
    if (!room?.linked) return;
    const total = Math.max(1, Math.min(maxTestMiB, Math.round(testMiB))) * MiB;
    const windowBytes = Math.min(total, DEV_TEST_WINDOW_BYTES);
    const count = Math.ceil(total / windowBytes);
    const tag = crypto.getRandomValues(new Uint32Array(1))[0];
    updateTest({ tag, windowBytes, count, role: 'sending', startedAt: performance.now(), rtts: [], ids: new Set(), done: 0, maxGapMs: 0, result: null, data: randomWindow(windowBytes) });
    room.send({ t: 'dev.test-offer', tag, bytes: windowBytes, count });
  };

  const copyLog = async () => {
    if (!room) return;
    const text = JSON.stringify({ stats: room.stats(), log: room.log.entries() }, null, 2);
    try {
      await navigator.clipboard.writeText(text);
      note('log copied');
    } catch {
      note('could not copy the log');
    }
  };

  const l = stats?.link ?? null;
  return (
    <section className="net-dev">
      <h2>Room (dev panel)</h2>
      {!room ? (
        <form className="controls" onSubmit={join} autoComplete="off">
          <label>Room <input value={roomName} onChange={(e) => setRoomName(e.target.value)} required /></label>
          <label>Passphrase <input type="password" value={passphrase} onChange={(e) => setPassphrase(e.target.value)} required /></label>
          <label>Name <input value={name} onChange={(e) => setName(e.target.value)} maxLength={64} required /></label>
          <label>Role <select value={role} onChange={(e) => setRole(e.target.value as Role)}><option value="host">host</option><option value="viewer">viewer</option></select></label>
          <button type="submit">Join</button>
        </form>
      ) : (
        <div className="controls">
          <button onClick={leave}>Leave</button>
          {stats?.phase === 'elsewhere' && <button onClick={() => void room?.useThisTab()}>Use this tab</button>}
          <label>Test transfer <input type="number" min={1} max={maxTestMiB} value={testMiB} onChange={(e) => setTestMiB(Number(e.target.value))} /> MiB</label>
          <button onClick={sendTest} disabled={!stats || stats.phase !== 'connected' || (test !== null && test.result === null)}>Send a test transfer</button>
          <button onClick={copyLog}>Copy log</button>
        </div>
      )}
      {stats && (
        <table className="net-stats">
          <tbody>
            <tr><th>Status</th><td>{stats.phase} · attempt {stats.attempt} · relays {stats.relays.open}/{stats.relays.total}</td></tr>
            <tr><th>Room</th><td>{stats.room} · me: {stats.self.name} ({stats.self.role})</td></tr>
            <tr><th>Peer</th><td>{stats.peer ? `${stats.peer.name} (${stats.peer.role})` : 'nobody yet'}</td></tr>
            <tr><th>Connection</th><td>{stats.connectionText} · control priority {stats.controlPriority ?? 'not supported'}</td></tr>
            <tr><th>RTT</th><td>{l ? `${fmtMs(l.rttMs)} (max ${fmtMs(l.rttMaxMs)} in the last 10 s)` : '…'}</td></tr>
            <tr><th>Rates</th><td>{l ? `send ${toMbps(l.sendBps)} Mbps · receive ${toMbps(l.recvBps)} Mbps · pacing ${l.pacingBps === null ? '…' : `${toMbps(l.pacingBps)} Mbps`}` : '…'}</td></tr>
            <tr><th>Queue</th><td>{l ? `bufferedAmount ${(l.bufferedAmount / 1024).toFixed(0)} KiB (max ${(l.maxBufferedSeen / 1024).toFixed(0)} KiB) · in flight ${(l.inFlightBytes / 1024).toFixed(0)} of ${(l.inFlightCapBytes / 1024).toFixed(0)} KiB (queue ${fmtMs(l.queueMs)}) · ${l.queueLength} windows queued (${(l.queuedBytes / MiB).toFixed(1)} MiB) · ${l.outstandingRequests} requested` : '…'}</td></tr>
            <tr><th>Flow control</th><td>{l ? `${l.flowMode ?? '…'} · bandwidth ${toMbps(l.deliveryBps)} Mbps · minimum RTT ${fmtMs(l.minRttMs)}` : '…'}</td></tr>
            <tr><th>Windows</th><td>{l ? `sent ${l.windowsSent} · received ${l.windowsReceived} · frames dropped ${l.framesDropped.malformed + l.framesDropped.staleSession + l.framesDropped.unknownRequest} · control dropped ${l.controlDropped}` : '…'}</td></tr>
            {test && <tr><th>Test transfer</th><td className="net-test">{test.role} {test.count} x {(test.windowBytes / MiB).toFixed(0)} MiB: {test.result ?? `in progress… ${test.done} of ${test.count}`}</td></tr>}
          </tbody>
        </table>
      )}
      {notes.length > 0 && <ul className="net-notes">{notes.map((n, i) => <li key={i}>{n}</li>)}</ul>}
      {log.length > 0 && (
        <details>
          <summary>Recent log</summary>
          <pre>{log.map((e) => `${(e.at / 1000).toFixed(1)}s ${e.type} ${e.data ? JSON.stringify(e.data) : ''}`).join('\n')}</pre>
        </details>
      )}
    </section>
  );
}
