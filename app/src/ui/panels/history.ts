// The chat history's day headings: "Friday 18 December, The Quiet Orchard". A day is the calendar day
// on this laptop. Pure.
import type { StoredMessage } from '../../chat/store.ts';

export interface DayGroup {
  /** Unique among the groups. */
  key: string;
  /** "Friday 18 December", with the year when it is not this one. */
  day: string;
  /** null: no movie was chosen. */
  movie: string | null;
  messages: StoredMessage[];
}

/** The calendar day of `at`, inside a sentence: "today", "yesterday", "18 December". timeZone: as below. */
export function dayOf(at: number, now: number, timeZone?: string): string {
  const day = (ms: number, year: boolean) => new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'long', ...(year ? { year: 'numeric' } : {}), timeZone }).format(ms);
  const full = day(at, true);
  if (full === day(now, true)) return 'today';
  if (full === day(now - 86_400_000, true)) return 'yesterday';
  return full.slice(-4) === day(now, true).slice(-4) ? day(at, false) : full;
}

/** timeZone: tests; this laptop's when absent. */
export function groupByDay(messages: readonly StoredMessage[], now: number, timeZone?: string): DayGroup[] {
  const format = new Intl.DateTimeFormat('en-GB', { weekday: 'long', day: 'numeric', month: 'long', year: 'numeric', timeZone });
  const parts = (ts: number) => Object.fromEntries(format.formatToParts(ts).map((p) => [p.type, p.value]));
  const thisYear = parts(now).year;
  const groups: DayGroup[] = [];
  let date = '';
  for (const m of messages) {
    const p = parts(m.ts);
    const day = `${p.weekday} ${p.day} ${p.month}${p.year === thisYear ? '' : ` ${p.year}`}`;
    const key = `${p.year} ${day}`;
    const last = groups.at(-1);
    // A second movie the same day gets its own heading; a message without one stays where it is.
    if (!last || date !== key || (m.movie && last.movie && m.movie !== last.movie)) {
      groups.push({ key: `${key} ${m.id}`, day, movie: m.movie ?? null, messages: [m] });
    } else {
      last.movie ??= m.movie ?? null;
      last.messages.push(m);
    }
    date = key;
  }
  return groups;
}
