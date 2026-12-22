// What a file name and a file say about a movie: the title to show, whether this app can play it (and
// if not, why, in the design's terms), and the words for its facts.
import type { ByteSource } from '../../media/byteSource.ts';
import { readMkvInfo, type MkvInfo } from '../../media/mkv.ts';
import { openMovie } from '../../media/pipeline.ts';
import { MAX_TITLE } from './messages.ts';

const QUALITY_RE = /^(480p|720p|1080p|1440p|2160p|4k|uhd|hdr|hdr10|dv|bluray|bdrip|brrip|web|webrip|web-dl|dvdrip|remux|x264|x265|h264|h265|hevc|av1|proper|repack)$/i;
const YEAR_RE = /^(19|20)\d\d$/;

/** The title in a file name: no folders, extension, release year or quality words. */
export function cleanTitle(fileName: string): string {
  const base = fileName.split(/[\\/]/).at(-1)!.replace(/\.[^.]{1,4}$/, '');
  const words = base.replace(/\[[^\]]*\]|\{[^}]*\}/g, ' ').replace(/[._()\u0000-\u001f\u007f]+/g, ' ').split(' ').filter(Boolean);
  let end = words.findIndex((w, i) => i > 0 && QUALITY_RE.test(w.split('-')[0]!) );
  if (end < 0) end = words.length;
  // The last year before the quality words is when it was made; an earlier one is part of the name.
  for (let i = end - 1; i > 0; i--) {
    if (YEAR_RE.test(words[i]!)) {
      end = i;
      break;
    }
  }
  const title = words.slice(0, end).join(' ').replace(/[\s-]+$/, '') || base.replace(/[\u0000-\u001f\u007f]/g, ' ').trim() || 'Movie';
  return [...title].slice(0, MAX_TITLE).join('').trim();
}

/** 'cant': the file is fine but this laptop's Chrome can't play it. */
export type FailureReason = 'dv' | 'format' | 'unreadable' | 'audio' | 'cant';

export interface FileFacts {
  durationSec: number | null;
  width: number | null;
  height: number | null;
  channels: number | null;
}

export interface Failure extends FileFacts {
  reason: FailureReason;
  /** Shown on this laptop only. */
  fileName: string;
}

export type Probe = { ok: true; hdr: boolean; channels: number } | ({ ok: false; reason: FailureReason } & FileFacts);

const NOTHING: FileFacts = { durationSec: null, width: null, height: null, channels: null };

/** Reads the file's headers and says whether the engine can play it (MKV, HEVC, E-AC-3 or AC-3). */
export async function probe(src: ByteSource, fileName: string): Promise<Probe> {
  const fail = (reason: FailureReason, facts: FileFacts = NOTHING): Probe => ({ ok: false, reason, ...facts });
  let head: Uint8Array;
  try {
    head = await src.read(0, Math.min(4, src.size));
  } catch {
    return fail('unreadable');
  }
  const matroska = head[0] === 0x1a && head[1] === 0x45 && head[2] === 0xdf && head[3] === 0xa3;
  if (!matroska) return fail(/\.mkv$/i.test(fileName) ? 'unreadable' : 'format');
  let info: MkvInfo;
  try {
    info = await readMkvInfo(src);
  } catch {
    return fail('unreadable');
  }
  const video = info.tracks.find((t) => t.type === 1);
  const audio = info.tracks.find((t) => t.type === 2);
  const facts: FileFacts = {
    durationSec: info.duration ? (info.duration * info.timestampScaleNs) / 1e9 : null,
    width: video?.video?.width || null,
    height: video?.video?.height || null,
    channels: audio?.audio?.channels || null,
  };
  if (!video || video.codecId !== 'V_MPEGH/ISO/HEVC') return fail('format', facts);
  const dv = video.dolbyVision;
  if (dv && (dv.profile === 5 || dv.compatibility === 0)) return fail('dv', facts);
  if (!audio || (audio.codecId !== 'A_EAC3' && audio.codecId !== 'A_AC3')) return fail('audio', facts);
  try {
    const plan = await openMovie(src);
    const transfer = plan.colour?.transfer;
    return { ok: true, hdr: transfer === 16 || transfer === 18, channels: audio.audio?.channels || 2 };
  } catch {
    return fail('unreadable', facts);
  }
}

export function lengthWords(sec: number): { h: number; min: number } {
  const total = Math.max(1, Math.round(sec / 60));
  return { h: Math.floor(total / 60), min: total % 60 };
}

export const is4k = (width: number, height: number): boolean => width >= 3200 || height >= 2000;
export const mbps = (bytesPerSec: number): number => Math.max(1, Math.round((bytesPerSec * 8) / 1e6));
