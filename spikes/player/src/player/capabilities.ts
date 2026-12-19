// What the browser says it can decode, for the exact streams the pipeline produces.
import type { MoviePlan } from './pipeline.ts';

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

export async function checkSupport(plan: MoviePlan): Promise<SupportReport> {
  const videoType = `video/mp4; codecs="${plan.videoCodec}"`;
  const audioType = `audio/mp4; codecs="${plan.audioCodec}"`;
  const hev1Type = `video/mp4; codecs="${plan.videoCodec.replace(/^hvc1/, 'hev1')}"`;
  const MS = typeof MediaSource !== 'undefined' ? MediaSource : undefined;
  const its = (t: string) => !!MS?.isTypeSupported(t);
  const isTypeSupported = { [videoType]: its(videoType), [hev1Type]: its(hev1Type), [audioType]: its(audioType) };

  const v = plan.video.video!;
  const bitrate = Math.round((plan.info.segmentEnd * 8) / Math.max(1, plan.durationSec));
  const base: VideoConfiguration = {
    contentType: videoType,
    width: v.width,
    height: v.height,
    bitrate,
    framerate: 1000 / plan.frameDurationMs,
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
