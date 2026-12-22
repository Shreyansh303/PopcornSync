// Voice and chat parts of the watch checks: the `voice` scenario, and the voice and chat steps of the
// `drop` scenario. See scripts/watch-check.mjs for how to run them.
//
// What is real and what is not: the microphones are Chrome's fake device (a speech-like WAV), the link,
// Opus, the app's health monitor and the movie's sender are real. "Voice suffers" is injected: a script
// adds lost packets and concealed samples to what getStats() reports in the viewer's page; the viewer's
// health message, the host's monitor, the ceiling on the sender and the recovery are the app's own.
//
// WATCH_BREAK=all|stuck|no-mic (voice) or no-voice|no-chat|chat-twice|no-cut (drop) breaks the thing on purpose, to show
// that the assertions can fail.
import fs from 'node:fs';
import {
  asserts, clock, collectNotesAndCounters, muteAll, r0, r1, result, sample, setExtraSummary, setup, sleep, startPlaying, syncPanel,
} from './watch-lib.mjs';
import { absStats, spreadStats, voiceTotals } from './watch-stats.mjs';

const env = process.env;
const num = (name, dflt) => (env[name] !== undefined && env[name] !== '' ? Number(env[name]) : dflt);
const BREAK = env.WATCH_BREAK ?? '';

const vstats = (page) => page.evaluate(() => window.popcornVoice?.stats() ?? null);
/** Speaking detection's on and off levels (voice/config.ts). */
const HEARD = 0.02;
const SILENT = 0.01;

/** The loudest level received from the other side over ms (the RTP audio level of the packets). */
async function peakHeard(page, ms) {
  let max = 0;
  for (const t = Date.now(); Date.now() - t < ms; ) {
    max = Math.max(max, (await vstats(page))?.levels.peer ?? 0);
    await sleep(100);
  }
  return max;
}

/** Waits until both pages send and receive voice; returns the wall ms, or null. */
async function voiceBothWays(host, viewer, maxMs) {
  for (const t = Date.now(); Date.now() - t < maxMs; ) {
    const s = await Promise.all([vstats(host), vstats(viewer)]);
    if (s.every((x) => x?.sending && x.receiving)) return Date.now() - t;
    await sleep(200);
  }
  return null;
}

/** Voice is on both ways and each side hears the other. */
export async function checkVoice(host, viewer, label) {
  const ms = await voiceBothWays(host, viewer, 30_000);
  await sleep(1500); // a level lingers for about a second: only what arrives from now on counts
  const [atHost, atViewer] = await Promise.all([peakHeard(host, 3000), peakHeard(viewer, 3000)]);
  asserts.check(`${label}: voice is on both ways and heard`, ms !== null && atHost >= HEARD && atViewer >= HEARD, `both ways ${ms === null ? 'not within 30 s' : `after ${ms} ms`}, peak level at host ${atHost.toFixed(3)}, at viewer ${atViewer.toFixed(3)}`);
  return { afterMs: ms, peakAtHost: atHost, peakAtViewer: atViewer };
}

// ---- chat across the cut -----------------------------------------------------------------------------

const chatCount = (page, text) => page.evaluate((t) => window.popcornChat.messages().filter((m) => m.text === t).length, text);

/** Writes one message on each side while the link is down. Returns what to check after the restore. */
export async function writeChatDuringCut(host, viewer) {
  const stamp = Date.now();
  const msgs = [
    { from: host, to: viewer, text: `from the host during the cut ${stamp}` },
    { from: viewer, to: host, text: `from the viewer during the cut ${stamp}` },
  ];
  for (const m of msgs) {
    if (BREAK !== 'no-chat') await m.from.evaluate((t) => window.popcornChat.send(t), m.text);
    if (BREAK === 'chat-twice') await m.from.evaluate((t) => window.popcornChat.send(t), m.text);
  }
  await sleep(1500);
  const early = await Promise.all(msgs.map((m) => chatCount(m.to, m.text)));
  asserts.check('chat written during the cut has not arrived while the link is down', early.every((n) => n === 0), JSON.stringify(early));
  return msgs;
}

export async function checkChatAfterCut(msgs) {
  const read = () => Promise.all(msgs.map(async (m) => ({ there: await chatCount(m.to, m.text), here: await chatCount(m.from, m.text), pending: await m.from.evaluate(() => window.popcornChat.stats().pending) })));
  let seen = await read();
  for (const t = Date.now(); Date.now() - t < 20_000 && !seen.every((s) => s.there === 1 && s.pending === 0); ) {
    await sleep(300);
    seen = await read();
  }
  // a late second copy would come from the resend after the reconnect
  await sleep(3000);
  seen = await read();
  asserts.check('each chat message written during the cut arrived exactly once, and is marked delivered', seen.every((s) => s.there === 1 && s.here === 1 && s.pending === 0), JSON.stringify(seen));
  return seen;
}

// ---- the voice scenario ------------------------------------------------------------------------------

/** Wraps getStats(): while window.__voiceFault.on, incoming voice reports about 9% loss and 10% concealment. */
const STATS_FAULT = () => {
  const fault = (window.__voiceFault = { on: false, lost: 0, concealed: 0 });
  const real = RTCPeerConnection.prototype.getStats;
  const pcs = new Set();
  // only for WATCH_BREAK: holds incoming voice back by ms (a real, longer jitter buffer)
  window.__voiceBuffer = (ms) =>
    pcs.forEach((pc) => pc.getReceivers().forEach((r) => r.track.kind === 'audio' && (r.jitterBufferTarget = ms)));
  RTCPeerConnection.prototype.getStats = async function (...args) {
    pcs.add(this);
    const report = await real.apply(this, args);
    const out = new Map();
    let audio = false;
    report.forEach((s, id) => {
      if (s.type === 'inbound-rtp' && s.kind === 'audio') {
        audio = true;
        // the browser's own target for the buffer, kept for the report
        window.__voiceRaw = { emitted: s.jitterBufferEmittedCount ?? 0, target: s.jitterBufferTargetDelay ?? 0 };
        out.set(id, { ...s, packetsLost: (s.packetsLost ?? 0) + fault.lost, concealedSamples: (s.concealedSamples ?? 0) + fault.concealed });
      } else out.set(id, s);
    });
    if (audio && fault.on) {
      // counters are cumulative: they grow while the fault is on and never go back
      fault.lost += 5;
      fault.concealed += 4800;
    }
    return out;
  };
};
const setStatsFault = (page, on) => page.evaluate((x) => (window.__voiceFault.on = x), on);

const sendState = (host) =>
  host.evaluate(() => {
    const s = window.popcornVoice.stats().health;
    return { ceilingBps: s.ceilingBps, floorBps: s.floorBps, effectiveBps: window.popcornStreamer.room.effectiveMaxRate(), sendBps: window.popcornStreamer.room.stats().link?.sendBps ?? null, history: s.history };
  });
const quality = (page) =>
  page.evaluate(() => {
    const q = document.querySelector('video')?.getVideoPlaybackQuality?.();
    return { dropped: q?.droppedVideoFrames ?? 0, total: q?.totalVideoFrames ?? 0 };
  });
const mbps = (b) => (typeof b === 'number' ? Math.round((b * 8) / 1e5) / 10 : b);

/** The voice buffer of both pages: its delay now, and the browser's target for it since the last row. */
async function bufferRow(host, viewer, sinceMs, prev) {
  const [h, v] = await Promise.all([vstats(host), vstats(viewer)]);
  const raw = await Promise.all([host, viewer].map((p) => p.evaluate(() => window.__voiceRaw ?? null)));
  const target = raw.map((x, i) => (x && prev[i] && x.emitted > prev[i].emitted ? r0((1000 * (x.target - prev[i].target)) / (x.emitted - prev[i].emitted)) : null));
  prev.splice(0, 2, ...raw);
  return { sec: r0((Date.now() - sinceMs) / 1000), atHostMs: r0(h?.inbound?.jitterBufferMs ?? null), atViewerMs: r0(v?.inbound?.jitterBufferMs ?? null), targetAtHostMs: target[0], targetAtViewerMs: target[1] };
}

export async function voice() {
  const SETTLE_MAX = num('WATCH_VOICE_SETTLE_MAX_SEC', 20) * 1000;
  const SEC = num('WATCH_VOICE_SEC', 30);
  const SEEKS = [num('WATCH_VOICE_SEEK_SEC', 1800), num('WATCH_VOICE_SEEK2_SEC', 3600)];
  const RECOVER = num('WATCH_RECOVER_MS', 100_000);
  const viewerFirst = env.WATCH_VIEWER_FIRST === '1';
  const noMic = () => (navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException('refused', 'NotAllowedError')));
  const { host, viewer } = await setup({ initScripts: BREAK === 'no-mic' ? [STATS_FAULT, noMic] : [STATS_FAULT], viewerFirst });
  result.steps.pageOrder = viewerFirst ? 'viewer page opened first' : 'host page opened first';

  // voice up; its buffer just after the link, while it settles
  const up = await voiceBothWays(host, viewer, 30_000);
  asserts.check('voice is on both ways', up !== null);
  const upAt = Date.now();
  const start = [];
  const rawPrev = [null, null];
  // After a link the buffer starts long (up to ~0.5 s) and Chrome brings it down over up to a minute: wait
  // for that (at least 10 s, at most SETTLE_MAX) before measuring. The rows are kept in the report.
  while (Date.now() - upAt < SETTLE_MAX) {
    await sleep(2000);
    const row = await bufferRow(host, viewer, upAt, rawPrev);
    start.push(row);
    if (row.sec >= 10 && [row.atHostMs, row.atViewerMs].every((ms) => ms !== null && ms < 100)) break;
  }
  result.steps.bufferAfterLink = start;

  // 1. the movie plays in sync and streams while both talk
  await startPlaying(host, viewer);
  if (BREAK === 'all') {
    await setStatsFault(host, true);
    await setStatsFault(viewer, true);
    await host.evaluate(() => window.popcornVoice.setMuted(true));
    for (const page of [host, viewer]) await page.evaluate(() => window.__voiceBuffer(600));
    await viewer.evaluate(() => {
      // jumps the viewer's picture ahead again and again
      window.__nudge = setInterval(() => {
        const v = document.querySelector('video');
        if (v && !v.paused) v.currentTime += 0.4;
      }, 700);
    });
  }
  const go = async (sec) => {
    await syncPanel(viewer).getByLabel('Go to time').fill(clock(sec));
    await syncPanel(viewer).getByRole('button', { name: 'Go', exact: true }).click();
  };
  const framesAt = await Promise.all([host, viewer].map(quality));
  const rows = [];
  const gaps = [];
  let lastSeekAt = Date.now();
  for (let i = 0; i < SEC; i++) {
    if (i === 3 || i === Math.floor(SEC / 2)) {
      await go(SEEKS[i === 3 ? 0 : 1]);
      lastSeekAt = Date.now();
    }
    await sleep(1000);
    const [h, v, s, send] = await Promise.all([vstats(host), vstats(viewer), sample(host, viewer), sendState(host)]);
    if (s.both && Date.now() - lastSeekAt > 5000) gaps.push(s.gapMs);
    rows.push({ sec: i + 1, atHost: h.inbound, atViewer: v.inbound, heardAtHost: h.levels.peer, heardAtViewer: v.levels.peer, sendMbps: mbps(send.sendBps), ceilingMbps: mbps(send.ceilingBps), gapMs: s.both ? r1(s.gapMs) : null });
  }
  const framesEnd = await Promise.all([host, viewer].map(quality));
  if (BREAK === 'all') {
    await viewer.evaluate(() => clearInterval(window.__nudge));
    for (const page of [host, viewer]) await page.evaluate(() => window.__voiceBuffer(null));
    await setStatsFault(host, false);
    await setStatsFault(viewer, false);
    await host.evaluate(() => window.popcornVoice.setMuted(false));
  }
  result.steps.stretch = rows.map((r) => ({ ...r, atHost: undefined, atViewer: undefined, lossHost: r1(r.atHost?.lossPct ?? null), lossViewer: r1(r.atViewer?.lossPct ?? null), jbHost: r0(r.atHost?.jitterBufferMs ?? null), jbViewer: r0(r.atViewer?.jitterBufferMs ?? null) }));
  const measured = {};
  for (const [name, key, heard] of [['at the host', 'atHost', 'heardAtHost'], ['at the viewer', 'atViewer', 'heardAtViewer']]) {
    const t = voiceTotals(rows.map((r) => r[key]));
    const jitter = spreadStats(rows.map((r) => r[key]?.jitterMs ?? null));
    const buffer = spreadStats(rows.map((r) => r[key]?.jitterBufferMs ?? null));
    const flowing = rows.filter((r) => (r[key]?.packets ?? 0) >= 40).length;
    const peak = Math.max(0, ...rows.map((r) => r[heard]));
    measured[name] = { ...t, jitter, buffer, flowing: `${flowing}/${rows.length}`, peak: r1(peak * 1000) / 1000 };
    asserts.check(`voice ${name}: packets flowed and speech was heard`, flowing >= rows.length * 0.9 && peak >= HEARD, `${flowing}/${rows.length} s, peak level ${peak.toFixed(3)}`);
    asserts.check(`voice ${name}: loss under 1%`, t.lossPct !== null && t.lossPct < 1, `${t.lossPct}%`);
    asserts.check(`voice ${name}: concealment under 2%`, t.concealPct !== null && t.concealPct < 2, `${t.concealPct}%`);
    asserts.check(`voice ${name}: buffer delay p95 under 200 ms`, buffer.p95 !== null && buffer.p95 < 200, `p95 ${buffer.p95} ms`);
  }
  const gap = absStats(gaps);
  result.gap['with voice, streaming'] = gap;
  asserts.check('sync gap p95 under 50 ms', gap.p95Ms !== null && gap.p95Ms < 50, `p95 ${gap.p95Ms} ms over ${gap.samples} samples`);
  const frames = ['host', 'viewer'].map((k, i) => ({ page: k, dropped: framesEnd[i].dropped - framesAt[i].dropped, total: framesEnd[i].total - framesAt[i].total }));
  const send = spreadStats(rows.map((r) => r.sendMbps));
  result.steps.measured = { ...measured, frames, sendMbps: send };

  // 2. mute: nothing is heard from the muted side; unmute: it is heard again
  result.steps.mute = {};
  for (const [name, who, other] of [['host', host, viewer], ['viewer', viewer, host]]) {
    await who.bringToFront();
    await who.evaluate(() => document.activeElement?.blur());
    if (!(BREAK === 'all' && name === 'host')) await who.keyboard.press('m');
    await sleep(1500);
    const muted = await peakHeard(other, 3000);
    const seen = (await vstats(other)).peer.muted;
    asserts.check(`${name} muted: nothing is heard on the other side`, muted < SILENT && seen === true, `peak level ${muted.toFixed(3)}, shown as muted: ${seen}`);
    if (!(BREAK === 'all' && name === 'viewer')) await who.keyboard.press('m');
    await sleep(1000);
    const back = await peakHeard(other, 3000);
    asserts.check(`${name} unmuted: heard again`, back >= HEARD, `peak level ${back.toFixed(3)}`);
    result.steps.mute[name] = { peakWhileMuted: muted, shownAsMuted: seen, peakAfterUnmute: back };
    await who.evaluate(() => window.popcornVoice.setMuted(false));
  }

  // 3. voice suffers while the movie is being sent: the movie's ceiling steps down, then comes back.
  // Emptying the viewer's cache (stop and start watching) gives the host something to send; its ceiling
  // is set to 5x the movie's average rate meanwhile, so that the refill lasts long enough to watch.
  const duration = await viewer.evaluate(() => window.popcornViewer?.stats().durationSec ?? 0);
  const average = fs.statSync(env.MOVIE_PATH).size / duration;
  const base = Math.round(Math.min(30_000_000, Math.max(1_000_000, 5 * average)));
  await viewer.getByRole('button', { name: /Stop watching/ }).click();
  await host.evaluate((bps) => window.popcornStreamer.room.setMaxRate(bps), base);
  await sleep(1000);
  const before = (await sendState(host)).history.length;
  if (BREAK !== 'all') await setStatsFault(viewer, true);
  await viewer.getByRole('button', { name: 'Start watching' }).click();
  let low = null;
  for (const t = Date.now(); Date.now() - t < 30_000; ) {
    const s = await sendState(host);
    if (s.history.slice(before).some((h) => h.why === 'voice-poor')) {
      low = s;
      break;
    }
    await sleep(300);
  }
  asserts.check('voice suffering: the movie’s ceiling stepped down', low !== null && low.ceilingBps < base && low.effectiveBps === low.ceilingBps, low ? `${mbps(base)} -> ${mbps(low.ceilingBps)} Mbit/s, floor ${mbps(low.floorBps)}` : `no step within 30 s; ${JSON.stringify((await sendState(host)).history.slice(before))}`);
  // the sender keeps to it
  const under = [];
  for (let i = 0; i < 6 && low; i++) {
    await sleep(500);
    const s = await sendState(host);
    if (s.ceilingBps !== null) under.push({ sendMbps: mbps(s.sendBps), ceilingMbps: mbps(s.ceilingBps), over: s.sendBps > s.ceilingBps * 1.2 });
  }
  if (BREAK !== 'stuck') await setStatsFault(viewer, false);
  const releasedAt = Date.now();
  let recoveredMs = null;
  while (low && Date.now() - releasedAt < RECOVER) {
    const s = await sendState(host);
    if (s.ceilingBps === null && s.effectiveBps === base) {
      recoveredMs = Date.now() - releasedAt;
      break;
    }
    await sleep(500);
  }
  const after = await sendState(host);
  asserts.check('voice well again: the movie’s ceiling recovered', recoveredMs !== null, recoveredMs === null ? `ceiling ${mbps(after.ceilingBps)} Mbit/s after ${RECOVER / 1000} s` : `after ${recoveredMs} ms`);
  result.steps.ceiling = {
    baseMbps: mbps(base),
    steppedTo: low ? mbps(low.ceilingBps) : null,
    floorMbps: low ? mbps(low.floorBps) : null,
    whileLimited: under,
    recoveredMs,
    changes: after.history.slice(before).map((h) => ({ why: h.why, mbps: mbps(h.bps) })),
  };
  await host.evaluate(() => window.popcornStreamer.room.setMaxRate(15_000_000));
  await muteAll(viewer);
  await collectNotesAndCounters(host, viewer);

  setExtraSummary(() => [
    `Page order: ${result.steps.pageOrder}. Voice up after ${up} ms. Voice buffer after the link (s: at host / at viewer, ms): ${start.map((r) => `${r.sec}: ${r.atHostMs}/${r.atViewerMs} (target ${r.targetAtHostMs}/${r.targetAtViewerMs})`).join(', ')}.`,
    '',
    '| Voice received while streaming | Loss | Concealed | Jitter p50/p95 | Buffer p50/p95/max | Seconds flowing |',
    '| --- | --- | --- | --- | --- | --- |',
    ...Object.entries(measured).map(([k, m]) => `| ${k} | ${m.lossPct}% | ${m.concealPct}% | ${m.jitter.p50} / ${m.jitter.p95} ms | ${m.buffer.p50} / ${m.buffer.p95} / ${m.buffer.max} ms | ${m.flowing} |`),
    '',
    `Host send rate p50/p95/max ${send.p50} / ${send.p95} / ${send.max} Mbit/s. Dropped frames: ${frames.map((f) => `${f.page} ${f.dropped} of ${f.total}`).join(', ')}.`,
    `Mute: ${JSON.stringify(result.steps.mute)}.`,
    `Ceiling (voice trouble injected into the viewer's getStats; monitor, messages and sender real): ${JSON.stringify(result.steps.ceiling)}.`,
  ]);
}
