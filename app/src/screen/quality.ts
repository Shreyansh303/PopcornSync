// How sharp and how smooth a shared screen is: the two choices, what they ask of Chrome and of the line,
// and the lines added to the connection's description. Pure.

export const SIZES = [720, 1080, 1440] as const;
export const RATES = [30, 60] as const;

export interface Quality {
  /** Lines of the picture for a 16:9 screen; 1080 stands for 1920x1080, and for 1920x1200 on a 16:10 one. */
  size: (typeof SIZES)[number];
  fps: (typeof RATES)[number];
}

export const DEFAULT_QUALITY: Quality = { size: 1080, fps: 60 };

/** Megabits per second at most, for a picture that moves all the time. */
const MBPS: Record<Quality['size'], Record<Quality['fps'], number>> = {
  720: { 30: 4, 60: 6 },
  1080: { 30: 8, 60: 12 },
  1440: { 30: 14, 60: 22 },
};

export const maxBps = (q: Quality): number => MBPS[q.size][q.fps] * 1e6;

/** The box the picture has to fit in: 16:10, so that a laptop's whole screen keeps its width. */
export const boxOf = (q: Quality): { width: number; height: number } => ({ width: (q.size * 16) / 9, height: (((q.size * 16) / 9) * 10) / 16 });

/** What the encoder has to divide a picture by to fit the box; 1 when it already does. */
export const scaleFor = (q: Quality, width: number, height: number): number => {
  const box = boxOf(q);
  return Math.max(1, width / box.width, height / box.height);
};

export function isQuality(x: unknown): x is Quality {
  const q = x as Quality | null;
  return typeof q === 'object' && q !== null && SIZES.includes(q.size) && RATES.includes(q.fps);
}

/** The saved choice, or the default for anything that is not one. */
export function parseQuality(text: string | null): Quality {
  try {
    const q: unknown = JSON.parse(text ?? 'null');
    return isQuality(q) ? { size: q.size, fps: q.fps } : DEFAULT_QUALITY;
  } catch {
    return DEFAULT_QUALITY;
  }
}

const EOL = '\r\n';

/** Applies `change` to the settings (a=fmtp) of every codec of a kind that `wanted` names, adding the line where there is none. */
function settings(sdp: string, kind: 'audio' | 'video', wanted: RegExp, change: string): string {
  const parts = sdp.split(/(?=^m=)/m);
  return parts.map((part) => {
    if (!part.startsWith(`m=${kind}`)) return part;
    const lines = part.split(/\r?\n/);
    for (const line of [...lines]) {
      const codec = /^a=rtpmap:(\d+) ([^/]+)\//.exec(line);
      if (!codec || !wanted.test(codec[2]!)) continue;
      const at = lines.findIndex((l) => l.startsWith(`a=fmtp:${codec[1]} `));
      if (at >= 0) lines[at] += `;${change}`;
      else lines.splice(lines.indexOf(line) + 1, 0, `a=fmtp:${codec[1]} ${change}`);
    }
    return lines.join(EOL);
  }).join('');
}

/**
 * For the answer as the sharing side takes it in. Without it Chrome starts at 0.3 Mbps and shrinks the
 * picture for the first half minute. It still goes down at once when the line has less.
 */
export const startFast = (sdp: string, q: Quality): string =>
  settings(sdp, 'video', /^(H264|VP9|VP8|AV1)$/i, `x-google-start-bitrate=${Math.round(Math.min(12e6, maxBps(q) * 0.7) / 1000)};x-google-min-bitrate=300`);

/**
 * For the same answer. The picture's speed then follows lost packets alone and not their timing, which over 5G
 * jumps about and made Chrome slow down to almost nothing (guard.ts has the other half).
 */
export const byLossOnly = (sdp: string): string =>
  sdp.replace(/^a=rtcp-fb:\S+ (?:transport-cc|goog-remb)\r?\n/gm, '').replace(/^a=extmap:\S+ \S*transport-wide-cc\S*\r?\n/gm, '');

/** The shared sound as music, not as a voice call: two channels and room for them. */
export const inStereo = (sdp: string): string => settings(sdp, 'audio', /^opus$/i, 'stereo=1;sprop-stereo=1;maxaveragebitrate=256000');
