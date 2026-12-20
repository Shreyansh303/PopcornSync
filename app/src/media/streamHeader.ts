// The stream header: everything a viewer needs to set up playback without ever seeing the MKV.
// A host builds it with `WindowSource.header()`, sends it (see encodeStreamHeader), and the viewer
// builds an MseSink from it and checks browser support with `checkSupport(header)`.
// Window bytes then follow separately (WindowSource.produce on the host, MseSink.appendWindow on the viewer).

export interface StreamWindow {
  /** Movie seconds. */
  startSec: number;
  durationSec: number;
  /** Size of the byte range read from the MKV (informational for a viewer). */
  sourceBytes: number;
}

export interface StreamColour {
  primaries: number;
  transfer: number;
  matrix: number;
  fullRange: boolean;
}

export interface StreamHeaderInfo {
  version: 1;
  /** E.g. `hvc1.2.4.L150.90` and `mp4a.40.2`. */
  videoCodec: string;
  audioCodec: string;
  /** MSE timeline = movie time + offsetSec. */
  offsetSec: number;
  durationSec: number;
  width: number;
  height: number;
  frameRate: number;
  /** Average bit rate of the source in bits per second (for decodingInfo). */
  bitrate: number;
  /** Colour description of the video (BT.2020 + PQ means HDR10), or null when the stream has none. */
  colour: StreamColour | null;
  /** Window table; window N is windows[N]. */
  windows: StreamWindow[];
}

export interface StreamHeader extends StreamHeaderInfo {
  initVideo: Uint8Array<ArrayBuffer>;
  initAudio: Uint8Array<ArrayBuffer>;
}

export const videoMimeType = (h: Pick<StreamHeader, 'videoCodec'>): string => `video/mp4; codecs="${h.videoCodec}"`;
export const audioMimeType = (h: Pick<StreamHeader, 'audioCodec'>): string => `audio/mp4; codecs="${h.audioCodec}"`;

/** Index of the window containing a movie time in seconds (clamped to the table; -1 for an empty table). */
export function windowIndexAtSec(windows: readonly StreamWindow[], sec: number): number {
  if (!windows.length) return -1;
  let lo = 0;
  let hi = windows.length - 1;
  if (sec <= windows[0].startSec) return 0;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (windows[mid].startSec <= sec) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

// Binary layout: "PSH1" | u32 JSON length | u32 video init length | u32 audio init length | JSON | video init | audio init
// (big-endian lengths; the JSON is the StreamHeaderInfo).
const MAGIC = [0x50, 0x53, 0x48, 0x31];

export function encodeStreamHeader(h: StreamHeader): Uint8Array<ArrayBuffer> {
  const { initVideo, initAudio, ...info } = h;
  const json = new TextEncoder().encode(JSON.stringify(info));
  const out = new Uint8Array(16 + json.length + initVideo.length + initAudio.length);
  out.set(MAGIC, 0);
  const dv = new DataView(out.buffer);
  dv.setUint32(4, json.length);
  dv.setUint32(8, initVideo.length);
  dv.setUint32(12, initAudio.length);
  out.set(json, 16);
  out.set(initVideo, 16 + json.length);
  out.set(initAudio, 16 + json.length + initVideo.length);
  return out;
}

/** Inverse of encodeStreamHeader. Throws on a truncated or foreign buffer. */
export function decodeStreamHeader(buf: Uint8Array): StreamHeader {
  if (buf.length < 16 || MAGIC.some((b, i) => buf[i] !== b)) throw new Error('Not a stream header.');
  const dv = new DataView(buf.buffer, buf.byteOffset, buf.byteLength);
  const jsonLen = dv.getUint32(4);
  const vLen = dv.getUint32(8);
  const aLen = dv.getUint32(12);
  if (16 + jsonLen + vLen + aLen !== buf.length) throw new Error('Stream header has the wrong length.');
  const info = JSON.parse(new TextDecoder().decode(buf.subarray(16, 16 + jsonLen))) as StreamHeaderInfo;
  if (info.version !== 1 || !Array.isArray(info.windows) || typeof info.videoCodec !== 'string' || typeof info.audioCodec !== 'string') {
    throw new Error('Unsupported stream header.');
  }
  return {
    ...info,
    initVideo: buf.slice(16 + jsonLen, 16 + jsonLen + vLen),
    initAudio: buf.slice(16 + jsonLen + vLen, buf.length),
  };
}
