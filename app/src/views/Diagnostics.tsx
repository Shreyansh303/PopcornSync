import { PATH_NAME } from '../media/localPlayer.ts';

// The report is plain JSON built by LocalPlayer.report(); the panel only reads it.
export type Report = Record<string, any>;

export const fmtTime = (sec: number) => {
  const s = Math.max(0, Math.floor(sec));
  return `${Math.floor(s / 3600)}:${String(Math.floor((s % 3600) / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
};

const mb = (n: number | null | undefined) => (typeof n === 'number' ? `${(n / 1e6).toFixed(1)} MB` : 'n/a');
const yesNo = (b: unknown) => (b === true ? 'yes' : b === false ? 'no' : 'n/a');

export function Diagnostics({ report: r, onReset }: { report: Report | null; onReset: () => void }) {
  if (!r) return <section className="diag"><h2>Diagnostics</h2><p className="muted">Load a file. Path: {PATH_NAME}.</p></section>;
  const s = r.support;
  const w = r.windows;
  const p = r.playback;
  const dec = (d: Report | null | undefined) => (d ? `supported ${yesNo(d.supported)}, smooth ${yesNo(d.smooth)}, power efficient ${yesNo(d.powerEfficient)}${d.error ? ` (${d.error})` : ''}` : 'n/a');
  return (
    <section className="diag">
      <h2>
        Diagnostics <button onClick={onReset}>Reset frame and stall counters</button>
      </h2>
      <table>
        <tbody>
          <tr><th>Path</th><td>{r.path}</td></tr>
          {r.codecs && <tr><th>Codec strings</th><td>{r.codecs.video} · {r.codecs.audio}</td></tr>}
          {s && (
            <>
              <tr><th>isTypeSupported</th><td>{Object.entries(s.isTypeSupported).map(([k, v]) => `${k} → ${yesNo(v)}`).join('  |  ')}</td></tr>
              <tr><th>decodingInfo, HDR10</th><td>{dec(s.decodingHdr)}</td></tr>
              <tr><th>decodingInfo, no HDR fields</th><td>{dec(s.decodingSdr)}</td></tr>
              <tr><th>Display</th><td>dynamic-range high {yesNo(s.display.dynamicRangeHigh)}, video-dynamic-range high {yesNo(s.display.videoDynamicRangeHigh)}, rec2020 {yesNo(s.display.gamutRec2020)}, p3 {yesNo(s.display.gamutP3)}</td></tr>
            </>
          )}
          {r.movie && <tr><th>Movie</th><td>{r.movie.video}; {r.movie.audioIn} → {r.movie.audioOut}; colour {JSON.stringify(r.movie.colour)}; mastering {r.movie.masteringDisplay ? `${r.movie.masteringDisplay.maxLuminance} / ${r.movie.masteringDisplay.minLuminance} cd/m²` : 'none'}; CLL {r.movie.contentLightLevel ? `${r.movie.contentLightLevel.maxCLL}/${r.movie.contentLightLevel.maxFALL}` : 'none'}</td></tr>}
          <tr><th>Startup</th><td>header+index {r.startup.headerAndIndexMs} ms · ffmpeg load {r.startup.ffmpegLoadMs.join(', ')} ms · first frame {r.startup.firstFrameMs ?? '…'} ms · playing {r.startup.selectToPlayingMs ?? '…'} ms after picking the file</td></tr>
          <tr><th>Windows</th><td>{w.produced} produced · avg {w.avgProduceMs ?? '…'} ms each · realtime factor {w.avgRealtimeFactor ?? '…'}x (audio alone {w.audioRealtimeFactor ?? '…'}x) · {w.ffmpegEncodes} ffmpeg runs, {w.ffmpegFailures} failures ({w.ffmpegTimeouts} timeouts), {w.ffmpegWorkersStarted} workers started ({w.ffmpegRecycles} planned recycles) · DTS delay raised {w.dtsDelayIncreases}x</td></tr>
          <tr><th>Playback quality</th><td>dropped {p.droppedFrames} / {p.totalFrames} frames ({p.droppedPct}%) · stalls {p.stalls.length}{p.stalls.length ? ` (${p.stalls.map((x: Report) => `${x.ms} ms at ${fmtTime(x.atSec)}`).join(', ')})` : ''} · stalls while seeking {p.stallsDuringSeeks}</td></tr>
          <tr><th>Buffered (movie s)</th><td>video {JSON.stringify(p.buffered.video)} · audio {JSON.stringify(p.buffered.audio)}</td></tr>
          <tr><th>Memory</th><td>peak movie data in JS {mb(r.memory.peakMovieBytesInJs)} · video ahead in SourceBuffer {mb(r.memory.videoBytesAheadInSourceBuffer)} · JS heap {mb(r.memory.jsHeapUsedBytes)} · quota errors {r.memory.quotaExceededErrors}</td></tr>
          {r.errors.length > 0 && <tr><th>Errors</th><td>{r.errors.join(' | ')}</td></tr>}
        </tbody>
      </table>

      <h3>Seeks</h3>
      {r.seeks.length ? (
        <table className="grid">
          <thead><tr><th>from</th><th>to</th><th>in buffer</th><th>seeked (ms)</th><th>first frame (ms)</th><th>playing (ms)</th></tr></thead>
          <tbody>
            {r.seeks.map((x: Report, i: number) => (
              <tr key={i}><td>{fmtTime(x.fromSec)}</td><td>{fmtTime(x.toSec)}</td><td>{yesNo(x.buffered)}</td><td>{x.seekedMs ?? '…'}</td><td>{x.firstFrameMs ?? '…'}</td><td>{x.playingMs ?? '-'}</td></tr>
            ))}
          </tbody>
        </table>
      ) : <p className="muted">none yet</p>}

      <h3>Recent windows</h3>
      <table className="grid">
        <thead><tr><th>#</th><th>start</th><th>media s</th><th>MB</th><th>read+parse ms</th><th>mux ms</th><th>audio ms</th><th>append ms</th><th>produce ms</th><th>realtime</th></tr></thead>
        <tbody>
          {w.recent.map((x: Report) => (
            <tr key={x.index}><td>{x.index}</td><td>{fmtTime(x.startSec)}</td><td>{x.mediaSec}</td><td>{(x.bytes / 1e6).toFixed(1)}</td><td>{x.readMs}</td><td>{x.muxMs}</td><td>{x.audioMs}</td><td>{x.appendMs}</td><td>{x.produceMs}</td><td>{x.realtime}x</td></tr>
          ))}
        </tbody>
      </table>

      <details>
        <summary>Full report JSON</summary>
        <pre>{JSON.stringify(r, null, 2)}</pre>
      </details>
    </section>
  );
}
