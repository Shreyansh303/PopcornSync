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
