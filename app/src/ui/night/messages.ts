// The `night` extension message: the movie night's shared state, the same on both laptops. It is four
// registers; each carries a counter and its author's id, and the newer one wins (see share.ts).
//
//   show    who hosts tonight and the movie chosen: its cleaned title and facts, never a path.
//   stage   lobby, starting, watching or ended, for one show.
//   maker,  each person's own side: ready, whether this laptop can play the movie, how far it has
//   joiner  watched, and the connection test.
import type { ExtensionValidator } from '../../net/protocol.ts';

export const NIGHT_TYPE = 'night' as const;
export const MAX_TITLE = 120;

/** Who made the room ('maker', person A) and who joined it. Hosting tonight is separate from this. */
export type Seat = 'maker' | 'joiner';
export const otherSeat = (s: Seat): Seat => (s === 'maker' ? 'joiner' : 'maker');

export interface MovieFacts {
  /** Says "the same file again" without naming it (subs/files.ts movieKey). */
  key: string;
  title: string;
  durationSec: number;
  width: number;
  height: number;
  frameRate: number;
  /** Average bits per second of the file. */
  bitrate: number;
  hdr: boolean;
  channels: number;
  videoCodec: string;
  audioCodec: string;
  /** The sound track that plays, when the file has several. */
  sound?: { id: number; label: string };
}

export interface Stamp {
  rev: number;
  by: string;
}

export interface ShowReg extends Stamp {
  /** Changes with every choice, which is what clears both people's readiness. */
  id: string;
  host: Seat;
  movie: MovieFacts | null;
  /** Changes each time the host opens the file; '' while the host has no file open. */
  open: string;
  /** Movie seconds where the two left it: they can carry on from there. */
  resume?: number;
}

export type Stage = 'lobby' | 'starting' | 'watching' | 'ended';

/** What the host can truthfully say about the evening when the movie ends. */
export interface Summary {
  /** Both were watching for at least half of the movie, as far as the host counted. */
  together: boolean;
  /** Chat messages that reached the other side since Start; null when that can't be told. */
  messages: number | null;
}

export interface StageReg extends Stamp {
  stage: Stage;
  /** The show it is about; a stage of another show counts as the lobby. */
  of: string;
  /** Who pressed Start. */
  starter: Seat;
  /** Movie seconds it starts from; absent: the beginning. */
  from?: number;
  /** With 'ended'. */
  sum?: Summary;
}

export interface SideReg extends Stamp {
  /** The show the rest is about. */
  of: string;
  ready: boolean;
  /** Whether this laptop can play the movie; null while unchecked. */
  can: boolean | null;
  /** Movie seconds this person was last at, while watching. */
  pos: number | null;
  /** Whether the movie was playing for both then; null while not watching. */
  playing: boolean | null;
  testing: boolean;
  /** Measured by the connection test, bytes per second. */
  speed: number | null;
  /** The viewer's disk has no room for the movie: bytes needed and free. */
  full?: { need: number; free: number } | null;
  /** The viewer's laptop has checked at the end that nothing of the movie is left on it. */
  cleared?: boolean;
}

export interface NightState {
  show: ShowReg | null;
  stage: StageReg | null;
  maker: SideReg | null;
  joiner: SideReg | null;
}

export const REGISTERS = ['show', 'stage', 'maker', 'joiner'] as const;

export type NightWire = NightState & { k: 'state'; need: boolean };

export const newer = (a: Stamp | null, b: Stamp | null): boolean => a !== null && (b === null || a.rev > b.rev || (a.rev === b.rev && a.by > b.by));

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj => typeof x === 'object' && x !== null && !Array.isArray(x);
const num = (x: unknown, lo: number, hi: number): x is number => typeof x === 'number' && Number.isFinite(x) && x >= lo && x <= hi;
const int = (x: unknown, lo: number, hi: number): x is number => num(x, lo, hi) && Number.isInteger(x);
const text = (x: unknown, re: RegExp): x is string => typeof x === 'string' && re.test(x);
const ID_RE = /^[0-9a-f]{16}$/;
const KEY_RE = /^[0-9a-f]{32}$/;
const CODEC_RE = /^[a-zA-Z0-9.-]{1,40}$/;
const TITLE_RE = /^[^\u0000-\u001f\u007f]{1,120}$/u;
const MAX_REV = 8e15;
export const MAX_TRACK = 2 ** 32;
const seat = (x: unknown): x is Seat => x === 'maker' || x === 'joiner';
const stamped = (x: Obj) => int(x.rev, 1, MAX_REV) && text(x.by, ID_RE);

function parseMovie(x: unknown): MovieFacts | null {
  if (!isObj(x)) return null;
  const { key, title, durationSec, width, height, frameRate, bitrate, hdr, channels, videoCodec, audioCodec, sound } = x as unknown as MovieFacts;
  if (!text(key, KEY_RE) || !text(title, TITLE_RE) || !num(durationSec, 0, 1e6) || !int(width, 1, 20000) || !int(height, 1, 20000)) return null;
  if (!num(frameRate, 0, 1000) || !num(bitrate, 0, 2e9) || typeof hdr !== 'boolean' || !int(channels, 1, 64)) return null;
  if (!text(videoCodec, CODEC_RE) || !text(audioCodec, CODEC_RE)) return null;
  if (sound !== undefined && (!isObj(sound) || !int(sound.id, 0, MAX_TRACK) || !text(sound.label, TITLE_RE))) return null;
  return { key, title, durationSec, width, height, frameRate, bitrate, hdr, channels, videoCodec, audioCodec, ...(sound ? { sound: { id: sound.id, label: sound.label } } : {}) };
}

function parseShow(x: unknown): ShowReg | null {
  if (!isObj(x) || !stamped(x)) return null;
  const { rev, by, id, host, open, resume } = x as unknown as ShowReg;
  const movie = x.movie === null ? null : parseMovie(x.movie);
  if (!text(id, ID_RE) || !seat(host) || (x.movie !== null && !movie) || (open !== '' && !text(open, ID_RE))) return null;
  if (resume !== undefined && !num(resume, 0, 1e6)) return null;
  return { rev, by, id, host, movie, open, ...(resume === undefined ? {} : { resume }) };
}

function parseStage(x: unknown): StageReg | null {
  if (!isObj(x) || !stamped(x)) return null;
  const { rev, by, stage, of, starter, from, sum } = x as unknown as StageReg;
  if (!['lobby', 'starting', 'watching', 'ended'].includes(stage) || !text(of, ID_RE) || !seat(starter)) return null;
  if (from !== undefined && !num(from, 0, 1e6)) return null;
  const reg: StageReg = { rev, by, stage, of, starter, ...(from === undefined ? {} : { from }) };
  if (sum === undefined) return reg;
  if (!isObj(sum) || typeof sum.together !== 'boolean' || (sum.messages !== null && !int(sum.messages, 0, 1e7))) return null;
  return { ...reg, sum: { together: sum.together, messages: sum.messages } };
}

function parseSide(x: unknown): SideReg | null {
  if (!isObj(x) || !stamped(x)) return null;
  const { rev, by, of, ready, can, pos, testing, speed, full, cleared } = x as unknown as SideReg;
  if (!text(of, ID_RE) || typeof ready !== 'boolean' || (can !== null && typeof can !== 'boolean') || typeof testing !== 'boolean') return null;
  if ((pos !== null && !num(pos, 0, 1e6)) || (speed !== null && !num(speed, 0, 1e11))) return null;
  const playing = typeof x.playing === 'boolean' ? x.playing : null; // a page from before this field
  if (cleared !== undefined && typeof cleared !== 'boolean') return null;
  if (full != null && (!isObj(full) || !num(full.need, 0, 1e13) || !num(full.free, 0, 1e13))) return null;
  return {
    rev, by, of, ready, can, pos, playing, testing, speed,
    ...(full ? { full: { need: full.need, free: full.free } } : {}),
    ...(cleared ? { cleared } : {}),
  };
}

const PARSERS = { show: parseShow, stage: parseStage, maker: parseSide, joiner: parseSide } as const;

/** The message, or null when anything about it is wrong. Never throws. */
export function parseNightWire(m: unknown): NightWire | null {
  if (!isObj(m) || m.t !== NIGHT_TYPE || m.k !== 'state' || typeof m.need !== 'boolean') return null;
  const out: Obj = { k: 'state', need: m.need };
  for (const field of REGISTERS) {
    const value = m[field] === null ? null : PARSERS[field](m[field]);
    if (m[field] !== null && !value) return null;
    out[field] = value;
  }
  return out as unknown as NightWire;
}

export const NIGHT_EXTENSIONS: ReadonlyMap<string, ExtensionValidator> = new Map<string, ExtensionValidator>([[NIGHT_TYPE, (m) => parseNightWire(m) !== null]]);

/** Other extension maps plus the night message, for RoomOptions.extensions. */
export const withNight = (other: ReadonlyMap<string, ExtensionValidator>): ReadonlyMap<string, ExtensionValidator> => new Map([...other, ...NIGHT_EXTENSIONS]);
