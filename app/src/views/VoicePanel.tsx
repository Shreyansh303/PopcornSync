import { useEffect, useState } from 'react';
import type { VoiceSession, VoiceStats } from '../voice/session.ts';

// Plain dev UI for voice (no design work), in the words of docs/design/microcopy.md: the microphone's
// state (with the steps when Chrome blocks it), mute (button and the M key), the microphone and output
// pickers, movie and voice volume (↑ and ↓ change the movie volume), the level meter, who is talking,
// and the voice-health readout with the movie's send ceiling.

const isTyping = (t: EventTarget | null) => {
  const el = t as HTMLElement | null;
  const tag = el?.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || Boolean(el?.isContentEditable);
};

const mbps = (bps: number | null | undefined) => (bps === null || bps === undefined ? 'none' : `${((bps * 8) / 1e6).toFixed(1)} Mbps`);
const pct = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${x.toFixed(1)}%`);
const ms = (x: number | null | undefined) => (x === null || x === undefined ? '–' : `${Math.round(x)} ms`);
const db = (level: number) => (level > 0 ? `${(20 * Math.log10(level)).toFixed(0)} dB` : '–∞ dB');

function MicHelp({ stats, session, peerName, onLater }: { stats: VoiceStats; session: VoiceSession; peerName: string; onLater: () => void }) {
  const retry = <button onClick={() => void session.mic.retry()}>Try again</button>;
  switch (stats.mic) {
    case 'idle':
      return <p><button onClick={() => void session.start()}>Turn on the microphone</button></p>;
    case 'asking':
      return <p className="muted">Chrome will ask to use your microphone so you and {peerName} can talk.</p>;
    case 'blocked':
      return (
        <div className="mic-help" role="alert">
          <strong>Chrome is blocking your microphone</strong>
          <p>{document.fullscreenElement ? '1. Press F to leave full screen. 2. Click the icon at the left of the address bar. 3. Turn Microphone on, then come back here.' : '1. Click the icon at the left of the address bar. 2. Turn Microphone on.'}</p>
          <p className="muted">The movie keeps playing for both of you, and chat still works.</p>
          {retry} <button onClick={onLater}>Not now</button>
        </div>
      );
    case 'no-device':
      return <p>No microphone found. Plug one in, or keep chatting by text. {retry}</p>;
    case 'lost':
      return <p>Your microphone was unplugged. Plug it back in, or pick another one below.</p>;
    case 'busy':
      return <p>Another app is using your microphone. Close it, then try again. {retry}</p>;
    case 'error':
      return <p>The microphone did not start{stats.micError ? ` (${stats.micError})` : ''}. {retry}</p>;
    default:
      return null;
  }
}

export function VoicePanel({ session, peerName }: { session: VoiceSession; peerName: string }) {
  const [stats, setStats] = useState<VoiceStats>(() => session.stats());
  const [note, setNote] = useState<string | null>(null);
  const [helpHidden, setHelpHidden] = useState(false);

  useEffect(() => {
    const refresh = () => setStats(session.stats());
    const off = session.events.on('change', refresh);
    const offMuted = session.events.on('muted', (m) => setNote(m ? 'You muted. Press M to talk.' : 'You’re talking again'));
    const tick = setInterval(refresh, 250);
    return () => {
      off();
      offMuted();
      clearInterval(tick);
    };
  }, [session]);

  useEffect(() => {
    if (!note) return;
    const t = setTimeout(() => setNote(null), 4000);
    return () => clearTimeout(t);
  }, [note]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.ctrlKey || e.metaKey || e.altKey || isTyping(e.target)) return;
      if (e.key === 'm' || e.key === 'M') {
        e.preventDefault();
        if (!e.repeat) session.toggleMute();
      } else if (e.key === 'ArrowUp' || e.key === 'ArrowDown') {
        e.preventDefault();
        session.setMovieVolume(session.stats().volumes.movie + (e.key === 'ArrowUp' ? 0.1 : -0.1));
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [session]);

  const s = stats;
  const inputs = session.devices.filter((d) => d.kind === 'audioinput');
  const outputs = session.devices.filter((d) => d.kind === 'audiooutput');
  const micOff = s.mic === 'blocked';
  const youText = s.muted ? 'muted' : s.mic !== 'on' ? 'no microphone' : s.speaking.self ? 'talking' : 'quiet';
  const peerText = s.peer.muted ? `${peerName} is muted` : s.speaking.peer ? `${peerName} is talking` : s.receiving ? `${peerName}: quiet` : `${peerName}: no voice yet`;
  const h = s.health;
  const pi = s.peerInbound;
  return (
    <div className="voice-panel">
      <h3>Voice</h3>
      {!(helpHidden && s.mic === 'blocked') && <MicHelp stats={s} session={session} peerName={peerName} onLater={() => setHelpHidden(true)} />}
      <div className="controls">
        {micOff ? (
          <button onClick={() => setHelpHidden(false)}>Microphone blocked. Show how to fix it</button>
        ) : (
          <button onClick={() => session.toggleMute()} aria-pressed={s.muted}>{s.muted ? 'Unmute your voice (M)' : 'Mute your voice (M)'}</button>
        )}
        <span className={s.speaking.self ? 'voice-chip talking' : 'voice-chip'}>You: {youText}</span>
        <span className={s.speaking.peer ? 'voice-chip talking' : 'voice-chip'}>{peerText}</span>
        {note && <span className="muted">{note}</span>}
      </div>
      <div className="controls">
        <label>
          Your level <meter min={0} max={1} value={Math.min(1, Math.sqrt(s.levels.self))} /> {db(s.levels.self)}
        </label>
        <span className="muted">Talk to see your level.</span>
      </div>
      {s.mic === 'on' && s.micFallback && <p>The microphone you chose isn’t plugged in, so the default one is on. It switches back when it’s plugged in again.</p>}
      <div className="controls">
        <label>
          Microphone{' '}
          <select value={s.micDevice ?? ''} onChange={(e) => void session.chooseMic(e.target.value || null)}>
            <option value="">Default</option>
            {inputs.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Microphone ${i + 1}`}</option>)}
          </select>
        </label>
        {s.output.canPick && (
          <label>
            Sound comes out of{' '}
            <select value={s.output.sink ?? ''} onChange={(e) => void session.chooseOutput(e.target.value || null)}>
              <option value="">Default</option>
              {outputs.map((d, i) => <option key={d.deviceId || i} value={d.deviceId}>{d.label || `Output ${i + 1}`}</option>)}
            </select>
          </label>
        )}
      </div>
      <p className="muted">Headphones stop {peerName} hearing the movie back through your microphone.</p>
      <div className="controls">
        <label>
          Movie volume <input type="range" min={0} max={1} step={0.05} value={s.volumes.movie} onChange={(e) => session.setMovieVolume(Number(e.target.value))} /> {Math.round(s.volumes.movie * 100)}%
        </label>
        <label>
          {peerName}’s voice <input type="range" min={0} max={1} step={0.05} value={s.volumes.voice} onChange={(e) => session.setVoiceVolume(Number(e.target.value))} /> {Math.round(s.volumes.voice * 100)}%
        </label>
      </div>
      <p className="muted">Separate from each other, so you can turn the movie up without {peerName} getting louder. ↑ and ↓ change the movie volume during the movie.</p>
      <table className="net-stats">
        <tbody>
          <tr><th>Microphone</th><td>{s.mic}{s.micError ? ` (${s.micError})` : ''}{s.processing ? ` · echo cancellation ${String(s.processing.echoCancellation)}, noise suppression ${String(s.processing.noiseSuppression)}, auto gain ${String(s.processing.autoGainControl)}${s.processing.echoModes.length ? ` (modes: ${s.processing.echoModes.join(', ')})` : ''}` : ''}</td></tr>
          <tr><th>Voice link</th><td>{s.linked ? 'linked' : 'not linked'} · sending {s.sending ? 'yes' : 'no'} · receiving {s.receiving ? 'yes' : 'no'} · priority {s.priority ?? (s.priorityError ? `not set (${s.priorityError})` : '–')} · {s.codec ? `${s.codec.mimeType} ${s.codec.fmtp ?? ''}` : 'no codec yet'}</td></tr>
          <tr><th>Voice here</th><td>loss {pct(s.inbound?.lossPct)} · concealed {pct(s.inbound?.concealPct)} · jitter {ms(s.inbound?.jitterMs)} · buffer {ms(s.inbound?.jitterBufferMs)} · {s.inbound?.bps ? `${Math.round(s.inbound.bps / 1000)} kbps` : '–'}</td></tr>
          <tr><th>Your voice there</th><td>{pi ? `loss ${pct(pi.loss)} · concealed ${pct(pi.conceal)} · jitter ${ms(pi.jitter)} · buffer ${ms(pi.jb)}` : '–'} · sending {s.outbound?.bps ? `${Math.round(s.outbound.bps / 1000)} kbps` : '–'} · round trip {ms(s.rttMs)}</td></tr>
          {s.source && (s.source.echoReturnLoss !== null || s.source.echoReturnLossEnhancement !== null) && (
            <tr><th>Echo</th><td>return loss {s.source.echoReturnLoss?.toFixed(1) ?? '–'} dB · enhancement {s.source.echoReturnLossEnhancement?.toFixed(1) ?? '–'} dB</td></tr>
          )}
          <tr><th>Voice health</th><td>{h.state} · movie ceiling from voice {mbps(h.ceilingBps)} · in effect {mbps(h.effectiveBps)} · floor {mbps(h.floorBps)}</td></tr>
          {h.history.length > 0 && (
            <tr><th>Ceiling changes</th><td>{h.history.slice(-6).reverse().map((c) => `${(c.atMs / 1000).toFixed(0)} s ${c.why} ${mbps(c.bps)}`).join(' · ')}</td></tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
