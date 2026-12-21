import { useEffect, useState } from 'react';
import { formatTime, noteText } from '../sync/notes.ts';
import type { SyncView } from '../sync/session.ts';
import type { WatchStats, WatchTogether } from '../watch/together.ts';

// Plain dev UI for watching together (no design work): the shared controls, the sync state, the
// notes as text lines, the gap to the other side and the clock. Keys: Space or K play/pause,
// ←/→ 10 s back/ahead (held: the steps add up into one seek, sent once the key is let go).

/** "1:00:00", "60:00" or "3600" -> seconds; null if unreadable. */
export const parseClock = (text: string): number | null => {
  const parts = text.trim().split(':').map(Number);
  if (!parts.length || parts.some((n) => !Number.isFinite(n) || n < 0)) return null;
  return parts.reduce((acc, n) => acc * 60 + n, 0);
};

const isTyping = (t: EventTarget | null) => {
  const tag = (t as HTMLElement | null)?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT';
};

function phaseText(v: SyncView, s: WatchStats | null, peer: string, sharedNow: number): string {
  switch (v.phase) {
    case 'playing':
      return 'Playing';
    case 'paused':
      return 'Paused';
    case 'starting':
      return 'Starting…';
    case 'countdown':
      return `Back in ${Math.max(1, Math.ceil(((v.startsAt ?? sharedNow) - sharedNow) / 1000))}`;
    case 'seeking':
      return 'Seeking…';
    case 'catching-up':
      return v.waiting === 'you' ? `Catching up (${peer} is waiting for you)` : `Catching up (waiting for ${peer})`;
    case 'reconnecting':
      return 'Reconnecting…';
    case 'dropped-out':
      return v.waitingForPeer ? `Waiting for ${peer} to come back` : `${peer} dropped out`;
    case 'ended':
      return 'Ended';
  }
  return s?.phase ?? v.phase;
}

const signed = (ms: number) => `${ms >= 0 ? '+' : ''}${ms.toFixed(0)} ms`;

export function SyncPanel({ together, peerName, durationSec }: { together: WatchTogether; peerName: string; durationSec: number }) {
  const session = together.session;
  const [view, setView] = useState<SyncView>(session.view);
  const [stats, setStats] = useState<WatchStats | null>(null);
  const [notes, setNotes] = useState<{ id: number; text: string }[]>([]);
  const [seekText, setSeekText] = useState('1:00:00');
  const [drag, setDrag] = useState<number | null>(null);
  const [now, setNow] = useState(session.sharedNow());

  useEffect(() => {
    setView(session.view);
    const offView = session.events.on('view', setView);
    const offNote = session.events.on('note', (n) =>
      setNotes((list) => {
        const text = noteText(n, peerName);
        const i = list.findIndex((x) => x.id === n.id);
        if (i >= 0) return list.map((x, j) => (j === i ? { id: n.id, text } : x));
        return [...list, { id: n.id, text }].slice(-8);
      }),
    );
    const tick = setInterval(() => {
      setStats(together.stats());
      setNow(session.sharedNow());
    }, 250);
    return () => {
      offView();
      offNote();
      clearInterval(tick);
    };
  }, [together, session, peerName]);

  // Space / K: play or pause. ←/→: 10 s, on key-down and every key repeat; one seek after key-up.
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if (isTyping(e.target) || e.ctrlKey || e.metaKey || e.altKey) return;
      if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
        e.preventDefault(); // no page scroll, no click on a focused button
        if (!e.repeat) session.togglePlay();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        session.nudge(e.key === 'ArrowLeft' ? -10 : 10);
      }
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') session.nudgeEnd();
      if (e.key === ' ' && !isTyping(e.target)) e.preventDefault();
    };
    document.addEventListener('keydown', down);
    document.addEventListener('keyup', up);
    return () => {
      document.removeEventListener('keydown', down);
      document.removeEventListener('keyup', up);
    };
  }, [session]);

  const goTo = () => {
    const sec = parseClock(seekText);
    if (sec !== null) session.seek(sec);
  };
  const commitDrag = () => {
    if (drag !== null) session.seek(drag);
    setDrag(null);
  };

  const pos = drag ?? stats?.positionSec ?? 0;
  const pending = session.pendingSeekTarget;
  const g = stats?.gap;
  return (
    <div className="sync-panel">
      <div className="controls">
        <button onClick={() => session.play()}>Play</button>
        <button onClick={() => session.pause()}>Pause</button>
        <button onClick={() => session.seek(Math.max(0, session.positionNow() - 10))}>−10 s</button>
        <button onClick={() => session.seek(session.positionNow() + 10)}>+10 s</button>
        <label>Go to <input value={seekText} onChange={(e) => setSeekText(e.target.value)} onKeyDown={(e) => e.key === 'Enter' && goTo()} size={8} aria-label="Go to time" /></label>
        <button onClick={goTo}>Go</button>
        {view.choices.includes('wait') && <button onClick={() => session.chooseWait()}>Wait for {peerName}</button>}
        {view.choices.includes('alone') && <button onClick={() => session.chooseAlone()}>Keep watching alone</button>}
      </div>
      {durationSec > 0 && (
        <input
          type="range"
          aria-label="Seek bar"
          min={0}
          max={Math.floor(durationSec)}
          value={Math.floor(pos)}
          onChange={(e) => setDrag(Number(e.target.value))}
          onPointerUp={commitDrag}
          onKeyUp={commitDrag}
          onBlur={() => drag !== null && commitDrag()}
          style={{ width: '100%' }}
        />
      )}
      <p className="sync-state" role="status">
        <strong>{phaseText(view, stats, peerName, now)}</strong>
        {` · ${formatTime(pos)} of ${formatTime(durationSec)}`}
        {pending !== null && ` · going to ${formatTime(pending)}`}
        {view.solo && ' · watching alone'}
        {!together.syncLinked && !view.solo && view.phase !== 'reconnecting' && view.phase !== 'dropped-out' && ` · ${peerName} is not watching yet`}
      </p>
      <ul className="sync-notes" aria-live="polite">
        {notes.map((n) => (
          <li key={n.id}>{n.text}</li>
        ))}
      </ul>
      {stats && (
        <table className="net-stats">
          <tbody>
            <tr>
              <th>Gap to {peerName}</th>
              <td>{g?.lastMs != null ? `${signed(g.lastMs)} (${g.lastMs >= 0 ? 'you are ahead' : 'you are behind'})` : '—'}{g && g.samples > 0 ? ` · typical ${g.p50Ms!.toFixed(0)} ms, max ${g.maxMs!.toFixed(0)} ms over ${g.samples} s` : ''}</td>
            </tr>
            <tr>
              <th>Clock</th>
              <td>{stats.role === 'host' ? 'host (the reference)' : `offset ${stats.offsetMs.toFixed(1)} ms, error ±${stats.errorBoundMs.toFixed(1)} ms`}{stats.clockReady ? '' : ' (not ready)'}{stats.minRttMs !== null ? ` · RTT ${stats.minRttMs.toFixed(1)} ms` : ''}{stats.peer ? ` · ${peerName}'s error ±${stats.peer.errorBoundMs.toFixed(1)} ms` : ''}</td>
            </tr>
            <tr>
              <th>Sync</th>
              <td>expected {stats.expectedSec.toFixed(2)} s · rate {stats.rate} · {stats.rateNudges} rate nudges · {stats.hardSeeks} hard seeks · {stats.resyncs} resyncs · {stats.mismatches} mismatches</td>
            </tr>
            {stats.seeks.length > 0 && (
              <tr>
                <th>Seeks</th>
                <td>{stats.seeks.slice(-4).reverse().map((s) => `${formatTime(s.fromSec)} → ${formatTime(s.toSec)}: ready ${s.readyMs ?? '…'} ms, playing ${s.playingMs ?? '—'} ms`).join(' · ')}</td>
              </tr>
            )}
          </tbody>
        </table>
      )}
    </div>
  );
}
