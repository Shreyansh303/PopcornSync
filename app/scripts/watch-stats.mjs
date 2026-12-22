// Pure helpers of the watch checks (no browser, no I/O): gap statistics, CSV, growth of a series, the
// spread of times between two pages, and a small assertion list. Unit tests: src/watch/checkStats.test.ts.

const round1 = (n) => Math.round(n * 10) / 10;

/** Percentile of an ascending array (nearest rank, as the app's own gap stats). */
export function pct(sortedAsc, p) {
  if (!sortedAsc.length) return null;
  return sortedAsc[Math.min(sortedAsc.length - 1, Math.floor(p * sortedAsc.length))];
}

/** Typical, p95 and max of |values| (milliseconds), rounded to 0.1. Null fields when there are no samples. */
export function absStats(values) {
  const abs = values.filter((v) => Number.isFinite(v)).map(Math.abs).sort((a, b) => a - b);
  if (!abs.length) return { samples: 0, p50Ms: null, p95Ms: null, maxMs: null };
  return { samples: abs.length, p50Ms: round1(pct(abs, 0.5)), p95Ms: round1(pct(abs, 0.95)), maxMs: round1(abs[abs.length - 1]) };
}

const csvCell = (v) => {
  if (v === null || v === undefined) return '';
  const s = typeof v === 'number' ? (Number.isFinite(v) ? String(v) : '') : String(v);
  return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

/** CSV text: a header row, then one row per object, cells in the order of `columns`. */
export function toCsv(columns, rows) {
  const lines = [columns.map(csvCell).join(',')];
  for (const r of rows) lines.push(columns.map((c) => csvCell(r[c])).join(','));
  return `${lines.join('\n')}\n`;
}

function median(values) {
  const s = values.filter((v) => Number.isFinite(v)).sort((a, b) => a - b);
  return s.length ? s[Math.floor(s.length / 2)] : null;
}

/**
 * Growth of a series over a run: the median of the last third minus the median of the first third (after
 * the first `skip` fraction, so start-up filling is not counted). Null when there are too few samples.
 */
export function growth(series, skip = 0.1) {
  const v = series.filter((x) => Number.isFinite(x));
  if (v.length < 9) return null;
  const from = Math.floor(v.length * skip);
  const body = v.slice(from);
  const third = Math.floor(body.length / 3);
  if (third < 1) return null;
  return median(body.slice(body.length - third)) - median(body.slice(0, third));
}

/** First time (ms) at which `pred(event)` holds for an event at or after `fromMs`, in a list of { t, ... }. */
export function firstAfter(events, fromMs, pred) {
  for (const e of events) if (e.t >= fromMs && pred(e)) return e.t;
  return null;
}

/** Largest difference between the values (null entries make the spread null). */
export function spread(values) {
  if (!values.length || values.some((v) => v === null || v === undefined)) return null;
  return Math.max(...values) - Math.min(...values);
}

/** An assertion list: check(name, ok, detail) records, failed() lists what did not hold. */
export function createAssertions() {
  const items = [];
  return {
    items,
    check(name, ok, detail = '') {
      items.push({ name, ok: Boolean(ok), detail: String(detail) });
      return Boolean(ok);
    },
    failed: () => items.filter((i) => !i.ok),
  };
}

/** The values of a monitor timeline (events { t, phase, moving, text }) as the distinct list of one field, in order. */
export function distinct(events, field) {
  const out = [];
  for (const e of events) if (out[out.length - 1] !== e[field]) out.push(e[field]);
  return out;
}

// ---- voice ------------------------------------------------------------------------------------------

/** Overall packet loss and concealment (percent) from per-interval voice samples { packets, lossPct, concealPct }. */
export function voiceTotals(intervals) {
  let got = 0;
  let lost = 0;
  let concealed = 0;
  for (const i of intervals) {
    if (!i || !(i.packets > 0)) continue;
    const loss = Math.min(99, i.lossPct ?? 0);
    got += i.packets;
    lost += (i.packets * loss) / (100 - loss);
    concealed += i.packets * (i.concealPct ?? 0);
  }
  return got ? { packets: got, lossPct: round1((100 * lost) / (lost + got)), concealPct: round1(concealed / got) } : { packets: 0, lossPct: null, concealPct: null };
}

/** p50, p95 and max of the finite values, rounded to 0.1 (null without any). */
export function spreadStats(values) {
  const v = values.filter((x) => Number.isFinite(x)).sort((a, b) => a - b);
  if (!v.length) return { p50: null, p95: null, max: null };
  return { p50: round1(pct(v, 0.5)), p95: round1(pct(v, 0.95)), max: round1(v[v.length - 1]) };
}

/** The level of a stretch from linear amplitude samples (0..1): the mean power and the 95th percentile, in dB (floor -127). */
export function levelDb(samples) {
  const v = samples.filter((x) => Number.isFinite(x) && x >= 0);
  if (!v.length) return { samples: 0, meanDb: null, p95Db: null };
  const db = (power) => round1(Math.max(-127, 10 * Math.log10(power)));
  const powers = v.map((x) => x * x).sort((a, b) => a - b);
  return { samples: v.length, meanDb: db(powers.reduce((a, b) => a + b, 0) / v.length), p95Db: db(pct(powers, 0.95)) };
}

/**
 * The echo verdict from three mean levels in dB, as received by the other side: floor (movie silent),
 * on (movie loud, echo cancellation as shipped), off (movie loud, cancellation off: the control).
 * - inconclusive: the control is not clearly above the floor, so there was no echo to remove;
 * - pass: with cancellation on, the level stays within 6 dB of the room's floor;
 * - fail: cancellation removes less than 10 dB of the control's echo;
 * - partial: in between (some movie sound gets through).
 * removedDb is a lower bound when the cancelled level is down at the floor.
 */
export function echoVerdict({ floor, on, off }) {
  if (![floor, on, off].every(Number.isFinite)) return { verdict: 'inconclusive', why: 'a stretch gave no voice samples', removedDb: null, aboveFloorDb: null };
  const removedDb = round1(off - Math.max(on, floor));
  const aboveFloorDb = round1(on - floor);
  const out = (verdict, why) => ({ verdict, why, removedDb, aboveFloorDb });
  if (off - floor < 10) return out('inconclusive', 'the control (cancellation off) shows no clear echo: headphones on, speakers or microphone too quiet, or a noisy room');
  if (aboveFloorDb <= 6) return out('pass', 'with echo cancellation on, the movie stays at the room’s noise floor');
  if (removedDb < 10) return out('fail', 'the movie reaches the other side: cancellation removes less than 10 dB');
  return out('partial', 'some of the movie reaches the other side, above the room’s noise floor');
}
