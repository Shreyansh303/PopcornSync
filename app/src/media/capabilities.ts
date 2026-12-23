// What the browser says it can decode, for the exact streams the pipeline produces.
import { type StreamHeader, audioMimeType, videoMimeType } from './streamHeader.ts';

export interface DecodingResult {
  supported: boolean;
  smooth: boolean;
  powerEfficient: boolean;
  error?: string;
}

export interface SupportReport {
  videoType: string;
  audioType: string;
  isTypeSupported: Record<string, boolean>;
  /** decodingInfo with the HDR10 fields (BT.2020, PQ, SMPTE ST 2086). */
  decodingHdr: DecodingResult | null;
  /** decodingInfo for the same stream without HDR fields, for comparison. */
  decodingSdr: DecodingResult | null;
  display: { dynamicRangeHigh: boolean; videoDynamicRangeHigh: boolean; gamutRec2020: boolean; gamutP3: boolean };
  /** The stream's video, whichever codec it is. */
  hevcOk: boolean;
  audioOk: boolean;
  hdrOk: boolean;
}

async function decodingInfo(config: MediaDecodingConfiguration): Promise<DecodingResult | null> {
  if (!navigator.mediaCapabilities?.decodingInfo) return null;
  try {
    const r = await navigator.mediaCapabilities.decodingInfo(config);
    return { supported: r.supported, smooth: r.smooth, powerEfficient: r.powerEfficient };
  } catch (e) {
    return { supported: false, smooth: false, powerEfficient: false, error: String(e) };
  }
}

const mq = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;

/** Needs only the stream header, so a viewer can run it without the MKV. */
export async function checkSupport(h: Pick<StreamHeader, 'videoCodec' | 'audioCodec' | 'width' | 'height' | 'frameRate' | 'bitrate'>): Promise<SupportReport> {
  const videoType = videoMimeType(h);
  const audioType = audioMimeType(h);
  const hev1Type = `video/mp4; codecs="${h.videoCodec.replace(/^hvc1/, 'hev1')}"`;
  const MS = typeof MediaSource !== 'undefined' ? MediaSource : undefined;
  const its = (t: string) => !!MS?.isTypeSupported(t);
  const isTypeSupported = { [videoType]: its(videoType), [hev1Type]: its(hev1Type), [audioType]: its(audioType) };

  const base: VideoConfiguration = {
    contentType: videoType,
    width: h.width,
    height: h.height,
    bitrate: h.bitrate,
    framerate: h.frameRate,
  };
  const decodingHdr = await decodingInfo({
    type: 'media-source',
    video: { ...base, colorGamut: 'rec2020', transferFunction: 'pq', hdrMetadataType: 'smpteSt2086' },
  });
  const decodingSdr = await decodingInfo({ type: 'media-source', video: base });

  const hevcOk = isTypeSupported[videoType] && (decodingSdr?.supported ?? true);
  return {
    videoType,
    audioType,
    isTypeSupported,
    decodingHdr,
    decodingSdr,
    display: {
      dynamicRangeHigh: mq('(dynamic-range: high)'),
      videoDynamicRangeHigh: mq('(video-dynamic-range: high)'),
      gamutRec2020: mq('(color-gamut: rec2020)'),
      gamutP3: mq('(color-gamut: p3)'),
    },
    hevcOk,
    audioOk: isTypeSupported[audioType],
    hdrOk: hevcOk && (decodingHdr?.supported ?? true),
  };
}
