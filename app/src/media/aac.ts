// ADTS (raw AAC stream as written by ffmpeg -f adts) to access units + AudioSpecificConfig.

export const AAC_SAMPLE_RATES = [96000, 88200, 64000, 48000, 44100, 32000, 24000, 22050, 16000, 12000, 11025, 8000, 7350];

export interface AdtsStream {
  objectType: number;
  sampleRate: number;
  channels: number;
  /** AudioSpecificConfig for the esds box. */
  asc: Uint8Array;
  frames: Uint8Array[];
}

export function parseAdts(buf: Uint8Array): AdtsStream {
  const frames: Uint8Array[] = [];
  let objectType = 0;
  let freqIndex = 0;
  let channels = 0;
  let p = 0;
  while (p + 7 <= buf.length) {
    if (buf[p] !== 0xff || (buf[p + 1] & 0xf6) !== 0xf0) throw new Error(`ADTS sync lost at byte ${p}`);
    const protectionAbsent = buf[p + 1] & 1;
    const profile = buf[p + 2] >> 6;
    const fi = (buf[p + 2] >> 2) & 0xf;
    const ch = ((buf[p + 2] & 1) << 2) | (buf[p + 3] >> 6);
    const frameLength = ((buf[p + 3] & 3) << 11) | (buf[p + 4] << 3) | (buf[p + 5] >> 5);
    const rawBlocks = buf[p + 6] & 3;
    if (rawBlocks !== 0) throw new Error('ADTS frames with several raw data blocks are not supported');
    const header = protectionAbsent ? 7 : 9;
    if (frameLength < header || p + frameLength > buf.length) break;
    if (!frames.length) {
      objectType = profile + 1;
      freqIndex = fi;
      channels = ch;
    }
    frames.push(buf.subarray(p + header, p + frameLength));
    p += frameLength;
  }
  if (!frames.length) throw new Error('no ADTS frames found');
  const sampleRate = AAC_SAMPLE_RATES[freqIndex] ?? 0;
  const asc = new Uint8Array([(objectType << 3) | (freqIndex >> 1), ((freqIndex & 1) << 7) | (channels << 3)]);
  return { objectType, sampleRate, channels, asc, frames };
}
