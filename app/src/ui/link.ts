// The invite link: <site>?ui=1#k=<key>&n=<name>&t=<who it is for>&m=<note>. Everything is after the #, which browsers
// never send to a server. f: proofs that a new room's maker had the rooms before it (panels/carry.ts). d: the laptop it was sent from.

import { isLaptop } from '../net/laptop.ts';
import { readKey, type KeyError } from './key.ts';
import type { RoomRecord } from './record.ts';
import { cleanText, MAX_NAME, MAX_NOTE } from './text.ts';

/** A link longer than this was not made here; the rest is ignored. */
const MAX_HASH = 4000;

export interface InviteLink {
  /** null: the link has no key, or a wrong one (see error). */
  key: string | null;
  error: KeyError | null;
  /** The key as it arrived, to show in the paste field. */
  raw: string;
  /** The inviter's name; may be empty. */
  name: string;
  /** What the inviter calls the one invited, to fill in their name; may be empty. */
  you: string;
  note: string;
  /** The proofs of a new room; absent in a first room's link. */
  from?: string[];
  /** The laptop it was sent from (net/laptop.ts): whoever joins knows it at the door. */
  laptop?: string;
}

export const isProof = (s: string): boolean => /^[0-9a-f]{32}$/.test(s);

/** The invite in a location.hash, or null when there is none. Never throws. */
export function parseHash(hash: string): InviteLink | null {
  // URLSearchParams keeps broken percent-encoding as it is instead of throwing.
  const params = new URLSearchParams(hash.slice(0, MAX_HASH).replace(/^#/, ''));
  if (!params.has('k') && !params.has('n') && !params.has('m')) return null;
  const read = readKey(params.get('k') ?? '');
  const from = (params.get('f') ?? '').split('.').filter(isProof).slice(0, 4);
  const laptop = params.get('d');
  return {
    ...(from.length ? { from } : {}),
    ...(isLaptop(laptop) ? { laptop } : {}),
    key: read.ok ? read.key : null,
    error: read.ok ? null : read.error === 'short' || read.error === 'long' ? { error: read.error, n: read.n } : { error: read.error },
    raw: cleanText(params.get('k'), 200),
    name: cleanText(params.get('n'), MAX_NAME),
    you: cleanText(params.get('t'), MAX_NAME),
    note: cleanText(params.get('m'), MAX_NOTE),
  };
}

/** A pasted key or whole link: the invite it holds, or what is wrong with it. */
export function parsePasted(input: string): InviteLink {
  // The # of the link, not one in the message around it ("Room #1: https://...").
  const hash = /#[^\s#]*\bk=\S*/i.exec(input);
  const link = hash ? parseHash(hash[0]) : null;
  if (link?.key) return link;
  const read = readKey(input);
  return {
    key: read.ok ? read.key : null,
    error: read.ok ? null : read,
    raw: cleanText(input, 200),
    name: link?.name ?? '',
    you: link?.you ?? '',
    note: link?.note ?? '',
  };
}

/** The link into a saved room, for the other person: it always names the one who made the room as the inviter. */
export function linkInto(site: string, r: RoomRecord, laptop: string | null = null): string {
  const [inviter, invited] = r.role === 'maker' ? [r.me, r.them] : [r.them, r.me];
  return buildInviteLink(site, r.key, inviter, invited, r.note, r.proofs, laptop);
}

/** `site` is the page's origin and path, without query or hash. */
export function buildInviteLink(site: string, key: string, name: string, you: string, note: string, from: readonly string[] = [], laptop: string | null = null): string {
  let link = `${site}?ui=1#k=${key}`;
  if (laptop) link += `&d=${laptop}`;
  if (from.length) link += `&f=${from.join('.')}`;
  if (name) link += `&n=${encodeURIComponent(name)}`;
  if (you) link += `&t=${encodeURIComponent(you)}`;
  if (note) link += `&m=${encodeURIComponent(note)}`;
  return link;
}
