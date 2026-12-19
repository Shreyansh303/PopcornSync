// Test summary math and the verdict rule, from the per-second samples of one test.

import type { PairInfo } from './candidates.ts';
import { describePair } from './candidates.ts';
import { overlaps, type Pause } from './pauses.ts';
import type { Visibility } from './protocol.ts';
import type { SeqReport, Stall, StallReport } from './receive.ts';

export interface Sample {
  /** Index in this session's sample list. */
  i: number;
  /** Wall clock (epoch ms) at the start of the second. */
  at: number;
  /** Normally 1000; shorter for the partial seconds at the start and end of a test. */
  durMs: number;
  testId: number | null;
  sentBytes: number;
  recvBytes: number;
  sendMbps: number;
  recvMbps: number;
  /** Bulk channel bufferedAmount when the second closed. */
  bufferedAmount: number;
  /** Latest app-level ping/pong round trip on the control channel. */
  rttMs: number | null;
  /** ICE-level round trip from getStats, if reported. */
  iceRttMs: number | null;
  /** This tab: 'hidden' if it was hidden at any point in the second. */
  vis: Visibility;
  /** The other tab's visibility as last reported over the control channel. */
  peerVis: Visibility | null;
  pairId: string | null;
}

export type Role = 'sender' | 'receiver';
export type StopReason = 'completed' | 'stopped-here' | 'stopped-by-peer' | 'peer-left' | 'error';

export interface TestInput {
  testId: number;
  role: Role;
  targetMbps: number | null;
  /** Rate the sender actually paced at (target x headroom); null for Max. */
  pacedMbps: number | null;
  plannedS: number;
  /** Epoch ms of the first byte. */
  startedAt: number;
  stopReason: StopReason;
  /** This test's samples only. */
  samples: Sample[];
  stalls: StallReport | null;
  seq: SeqReport | null;
  /** Sleeps or pauses of either device during the test, on this device's clock. */
  pauses: Pause[];
  pairs: Record<string, PairInfo>;
  userAgent: string;
  peerUserAgent: string | null;
}

/**
 * PASS / FAIL / INCOMPLETE: a paced run judged on the network.
 * INCONCLUSIVE: a paced run whose receiver tab was hidden (5 s or more) or a device slept, so the rate
 * and stall checks could reflect the browser and not the network. MEASURED: a Max run (numbers only). SENDER: the sender side.
 */
export type Verdict = 'PASS' | 'FAIL' | 'INCOMPLETE' | 'INCONCLUSIVE' | 'MEASURED' | 'SENDER';

export interface TestSummary {
  testId: number;
  role: Role;
  targetMbps: number | null;
  pacedMbps: number | null;
  plannedS: number;
  durationS: number;
  startedAt: string;
  stopReason: StopReason;
  bytes: number;
  avgMbps: number;
  worst10sMbps: number;
  fullSeconds: number;
  /** Percent of full seconds at or above the target; null for Max. */
  pctSecondsAtTarget: number | null;
  /** count and longestMs leave out stalls during a sleep or pause; those are in excludedForPause. */
  stalls: { count: number; longestMs: number; longestGapMs: number; excludedForPause: number } | null;
  seq: { received: number; gaps: number; missing: number; outOfOrder: number; expected: number | null } | null;
  connection: {
    kind: 'direct' | 'relayed' | 'mixed' | 'unknown';
    allDirect: boolean;
    pairs: string[];
    changes: number;
    unknownSeconds: number;
  };
  /** Seconds each tab was hidden, by role, and the test rate during those seconds. */
  hidden: {
    selfS: number;
    selfMbps: number | null;
    peerS: number;
    peerMbps: number | null;
    receiverS: number;
    senderS: number;
    senderMbps: number | null;
    bothS: number;
  };
  pauses: { count: number; totalWallMs: number; longestWallMs: number; list: { side: 'this' | 'other'; at: string; wallMs: number }[] };
  userAgent: string;
  peerUserAgent: string | null;
  verdict: Verdict;
  reasons: string[];
}

export const STALL_FAIL_MS = 2000;
const WINDOW_S = 10;

const round = (x: number, digits = 2) => {
  const f = 10 ** digits;
  return Math.round(x * f) / f;
};

const mbps = (bytes: number, ms: number) => (ms > 0 ? (bytes * 8) / ms / 1000 : 0);

/** Lowest average over any `n` consecutive entries (all of them if there are fewer than n). */
export function worstWindowMbps(bytes: number[], durMs: number[], n: number): number {
  if (bytes.length === 0) return 0;
  if (bytes.length <= n) return mbps(sum(bytes), sum(durMs));
  let b = 0;
  let d = 0;
  for (let k = 0; k < n; k++) {
    b += bytes[k];
    d += durMs[k];
  }
  let worst = mbps(b, d);
  for (let k = n; k < bytes.length; k++) {
    b += bytes[k] - bytes[k - n];
    d += durMs[k] - durMs[k - n];
    worst = Math.min(worst, mbps(b, d));
  }
  return worst;
}

function sum(xs: number[]): number {
  let s = 0;
  for (const x of xs) s += x;
  return s;
}

function hiddenRate(samples: Sample[], metric: (s: Sample) => number, pick: (s: Sample) => boolean) {
  const hid = samples.filter(pick);
  const ms = sum(hid.map((s) => s.durMs));
  return { s: round(ms / 1000, 1), mbps: hid.length ? round(mbps(sum(hid.map(metric)), ms)) : null };
}

/** Splits stalls into those to judge and those that overlap a sleep or pause of either device. */
export function splitStalls(stalls: Stall[], pauses: Pause[]): { judged: Stall[]; excluded: Stall[] } {
  const judged: Stall[] = [];
  const excluded: Stall[] = [];
  for (const s of stalls) {
    const hit = pauses.some((p) => overlaps(s.from, s.from + s.ms, p.fromPerf, p.toPerf));
    (hit ? excluded : judged).push(s);
  }
  return { judged, excluded };
}

export function summarize(input: TestInput): TestSummary {
  const { samples, role, targetMbps } = input;
  const metric = (s: Sample) => (role === 'receiver' ? s.recvBytes : s.sentBytes);
  const totalMs = sum(samples.map((s) => s.durMs));
  const bytes = sum(samples.map(metric));
  const full = samples.filter((s) => s.durMs === 1000);
  const worst = full.length >= WINDOW_S
    ? worstWindowMbps(full.map(metric), full.map((s) => s.durMs), WINDOW_S)
    : mbps(bytes, totalMs);
  const atTarget = targetMbps === null || full.length === 0
    ? null
    : (100 * full.filter((s) => mbps(metric(s), s.durMs) >= targetMbps).length) / full.length;

  // Connection: which pairs carried the test, and was every known second direct?
  const pairs: string[] = [];
  let changes = 0;
  let unknownSeconds = 0;
  let directSeen = false;
  let relayedSeen = false;
  let prev: string | null = null;
  for (const s of samples) {
    const p = s.pairId ? input.pairs[s.pairId] : undefined;
    if (!p) {
      unknownSeconds++;
      continue;
    }
    if (p.relayed) relayedSeen = true;
    else directSeen = true;
    const d = describePair(p);
    if (!pairs.includes(d)) pairs.push(d);
    if (prev !== null && prev !== p.id) changes++;
    prev = p.id;
  }
  const kind = directSeen && relayedSeen ? 'mixed' : relayedSeen ? 'relayed' : directSeen ? 'direct' : 'unknown';
  const allDirect = directSeen && !relayedSeen;

  const selfHidden = hiddenRate(samples, metric, (s) => s.vis === 'hidden');
  const peerHidden = hiddenRate(samples, metric, (s) => s.peerVis === 'hidden');
  const bothHidden = hiddenRate(samples, metric, (s) => s.vis === 'hidden' && s.peerVis === 'hidden');
  const senderHidden = role === 'sender' ? selfHidden : peerHidden;
  const avgMbps = mbps(bytes, totalMs);

  let stalls: TestSummary['stalls'] = null;
  if (input.stalls) {
    const { judged, excluded } = splitStalls(input.stalls.stalls, input.pauses);
    // The stall list is capped; anything past the cap counts as judged.
    const beyondList = Math.max(0, input.stalls.count - input.stalls.stalls.length);
    stalls = {
      count: judged.length + beyondList,
      longestMs: Math.round(judged.reduce((m, s) => Math.max(m, s.ms), 0)),
      longestGapMs: Math.round(input.stalls.longestGapMs),
      excludedForPause: excluded.length,
    };
  }

  const summary: TestSummary = {
    testId: input.testId,
    role,
    targetMbps,
    pacedMbps: input.pacedMbps,
    plannedS: input.plannedS,
    durationS: round(totalMs / 1000, 1),
    startedAt: new Date(input.startedAt).toISOString(),
    stopReason: input.stopReason,
    bytes,
    avgMbps: round(avgMbps),
    worst10sMbps: round(worst),
    fullSeconds: full.length,
    pctSecondsAtTarget: atTarget === null ? null : round(atTarget, 1),
    stalls,
    seq: input.seq
      ? { received: input.seq.received, gaps: input.seq.gaps, missing: input.seq.missing, outOfOrder: input.seq.outOfOrder, expected: input.seq.expected }
      : null,
    connection: { kind, allDirect, pairs, changes, unknownSeconds },
    hidden: {
      selfS: selfHidden.s,
      selfMbps: selfHidden.mbps,
      peerS: peerHidden.s,
      peerMbps: peerHidden.mbps,
      receiverS: role === 'receiver' ? selfHidden.s : peerHidden.s,
      senderS: senderHidden.s,
      senderMbps: senderHidden.mbps,
      bothS: bothHidden.s,
    },
    pauses: {
      count: input.pauses.length,
      totalWallMs: Math.round(sum(input.pauses.map((p) => p.wallMs))),
      longestWallMs: Math.round(input.pauses.reduce((m, p) => Math.max(m, p.wallMs), 0)),
      list: input.pauses.slice(0, 50).map((p) => ({ side: p.side, at: new Date(p.atWall).toISOString(), wallMs: Math.round(p.wallMs) })),
    },
    userAgent: input.userAgent,
    peerUserAgent: input.peerUserAgent,
    verdict: 'SENDER',
    reasons: [],
  };
  if (role === 'receiver') Object.assign(summary, judge(summary));
  return summary;
}

/** A hidden receiver tab under this many seconds in total is listed but not judged (a brief tab switch). */
export const RECEIVER_HIDDEN_LIMIT_S = 5;

/** Checks that tab throttling or a sleep could explain: the rate and stalls. */
function softFailures(s: TestSummary): string[] {
  const reasons: string[] = [];
  if (s.targetMbps !== null && s.avgMbps < s.targetMbps) {
    reasons.push(`average ${s.avgMbps} Mbps is below the ${s.targetMbps} Mbps target`);
  }
  if (s.stalls && s.stalls.longestMs > STALL_FAIL_MS) {
    reasons.push(`a stall lasted ${(s.stalls.longestMs / 1000).toFixed(1)} s (limit 2 s)`);
  }
  return reasons;
}

/** Checks that throttling cannot cause: lost or reordered data, a relayed path, the other side leaving. */
function hardFailures(s: TestSummary): string[] {
  const reasons: string[] = [];
  if (s.seq && (s.seq.gaps > 0 || s.seq.missing > 0 || s.seq.outOfOrder > 0)) {
    reasons.push(`sequence problems: ${s.seq.gaps} gaps, ${s.seq.missing} missing, ${s.seq.outOfOrder} out of order`);
  }
  if (!s.connection.allDirect) {
    reasons.push(s.connection.kind === 'unknown' ? 'connection type unknown' : `connection was ${s.connection.kind}, not direct the whole run`);
  }
  if (s.stopReason === 'peer-left' || s.stopReason === 'error') {
    reasons.push(`test did not finish (${s.stopReason === 'peer-left' ? 'the other side left' : 'error'}) after ${s.durationS} s`);
  }
  return reasons;
}

/**
 * Things that make a slow rate or a stall possibly the browser's or the device's, not the network's.
 * `causes` are judged; `blips` (a hidden receiver under RECEIVER_HIDDEN_LIMIT_S in total) are only listed.
 */
function browserCauses(s: TestSummary): { causes: string[]; blips: string[] } {
  const causes: string[] = [];
  const blips: string[] = [];
  const recv = s.hidden.receiverS;
  if (recv >= RECEIVER_HIDDEN_LIMIT_S) {
    if (s.hidden.bothS > 0) causes.push(`both tabs were hidden at the same time for ${s.hidden.bothS} s`);
    causes.push(`receiver tab was hidden for ${recv} s`);
  } else if (recv > 0) {
    blips.push(`receiver tab was hidden for ${recv} s in all (under ${RECEIVER_HIDDEN_LIMIT_S} s, not judged)`);
  }
  if (s.pauses.count > 0) {
    causes.push(`a device slept or paused ${s.pauses.count} time(s), ${(s.pauses.totalWallMs / 1000).toFixed(1)} s in all`);
  }
  return { causes, blips };
}

/**
 * Paced runs, receiver side:
 * - FAIL if a check that throttling cannot explain failed: sequence gaps, missing or reordered
 *   messages, a connection that was not direct the whole run, or the other side leaving. A hidden tab
 *   or a pause is then added as a note after the reasons.
 * - Otherwise INCONCLUSIVE if the receiver tab was hidden for at least RECEIVER_HIDDEN_LIMIT_S in
 *   total (both tabs hidden counts) or a device slept or paused: the rate and stall checks are not
 *   judged; if they failed they are listed after the cause as "also: ...".
 * - Otherwise FAIL if the average was below the target or a stall went over 2 s (stalls during a
 *   pause are listed, not judged), INCOMPLETE if stopped early, else PASS.
 * Short receiver-hidden blips are listed, never judged. Max runs: MEASURED, the reasons are notes.
 */
export function judge(s: TestSummary): { verdict: Verdict; reasons: string[] } {
  const soft = softFailures(s);
  const hard = hardFailures(s);
  const { causes, blips } = browserCauses(s);
  if (s.targetMbps === null) {
    const notes = [...causes, ...blips];
    if (s.stopReason !== 'completed') notes.push(`stopped after ${s.durationS} of ${s.plannedS} s (${s.stopReason})`);
    return { verdict: 'MEASURED', reasons: notes };
  }
  if (hard.length > 0) {
    return { verdict: 'FAIL', reasons: [...hard, ...soft, ...causes.map((c) => `note: ${c}`), ...blips] };
  }
  if (causes.length > 0) {
    return { verdict: 'INCONCLUSIVE', reasons: [...causes, ...soft.map((f) => `also: ${f}`), ...blips] };
  }
  if (soft.length > 0) return { verdict: 'FAIL', reasons: [...soft, ...blips] };
  if (s.stopReason !== 'completed') {
    return { verdict: 'INCOMPLETE', reasons: [`stopped after ${s.durationS} of ${s.plannedS} s; all checks passed so far`, ...blips] };
  }
  return { verdict: 'PASS', reasons: blips };
}

export const fmtDuration = (s: number): string => {
  const t = Math.round(s);
  return `${Math.floor(t / 60)}:${String(t % 60).padStart(2, '0')}`;
};

const headroomText = (s: TestSummary) =>
  s.targetMbps !== null && s.pacedMbps !== null ? `target + ${Math.round((s.pacedMbps / s.targetMbps - 1) * 100)}%` : '';

/** Short plain-text summary for pasting into a chat. */
export function formatSummary(s: TestSummary): string {
  const lines: string[] = [];
  const max = s.targetMbps === null;
  lines.push(`PopcornSync connection test #${s.testId}, ${s.role.toUpperCase()}`);
  if (s.role === 'sender') lines.push('Sender side (the verdict is on the receiver)');
  else if (s.verdict === 'MEASURED') lines.push('Result: MEASURED (Max run: no pass or fail, read the numbers)');
  else lines.push(`Result: ${s.verdict}`);
  for (const r of s.reasons) lines.push(`  - ${r}`);
  lines.push(
    max
      ? 'Target: Max (no rate target; the sender sent as fast as the link and flow control allowed)'
      : `Target: ${s.targetMbps} Mbps. The sender paced at ${s.pacedMbps} Mbps (${headroomText(s)}), so the rate below is that paced rate, not the link's capacity`,
  );
  lines.push(`Ran ${fmtDuration(s.durationS)} of ${fmtDuration(s.plannedS)} (${s.stopReason}), started ${s.startedAt}`);
  const dir = s.role === 'receiver' ? 'received' : 'sent';
  lines.push(
    `Average ${dir}: ${s.avgMbps} Mbps${max ? ' (measured maximum)' : ` (paced at ${s.pacedMbps})`}; worst 10 s: ${s.worst10sMbps} Mbps` +
      (s.pctSecondsAtTarget === null ? '' : `; seconds at or above the ${s.targetMbps} Mbps target: ${s.pctSecondsAtTarget}%`),
  );
  if (s.stalls) {
    lines.push(
      `Stalls (over 1 s with no data): ${s.stalls.count}, longest ${(s.stalls.longestMs / 1000).toFixed(2)} s; ` +
        `longest gap between messages ${(s.stalls.longestGapMs / 1000).toFixed(2)} s` +
        (s.stalls.excludedForPause ? `; ${s.stalls.excludedForPause} more during a sleep or pause (not judged)` : ''),
    );
  }
  if (s.seq) {
    lines.push(
      `Sequence: ${s.seq.received} messages, ${s.seq.gaps} gaps, ${s.seq.missing} missing, ${s.seq.outOfOrder} out of order` +
        (s.seq.expected === null ? ' (sender count not received)' : ` (sender sent ${s.seq.expected})`),
    );
  }
  const c = s.connection;
  lines.push(
    `Connection: ${c.kind}${c.allDirect ? ' the whole run' : ''}; ${c.pairs.join('; ') || 'no pair seen'}` +
      (c.changes ? `; pair changed ${c.changes} times` : '') +
      (c.unknownSeconds ? `; pair unknown for ${c.unknownSeconds} s` : ''),
  );
  const h = s.hidden;
  lines.push(
    `Tabs hidden: receiver ${h.receiverS} s, sender ${h.senderS} s` +
      (h.senderMbps === null ? '' : ` (${h.senderMbps} Mbps while the sender was hidden)`) +
      `, both at once ${h.bothS} s`,
  );
  if (s.pauses.count > 0) {
    const list = s.pauses.list.map((p) => `${p.side === 'this' ? 'this device' : 'other device'} ${(p.wallMs / 1000).toFixed(1)} s at ${p.at}`);
    lines.push(`Device slept or paused: ${s.pauses.count} (${list.join('; ')})`);
  }
  const other = s.role === 'receiver' ? 'Sender' : 'Receiver';
  lines.push(`This browser: ${s.userAgent}`);
  if (s.peerUserAgent) lines.push(`${other} browser: ${s.peerUserAgent}`);
  return lines.join('\n');
}
