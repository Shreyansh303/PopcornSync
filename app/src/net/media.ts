// The media side of a peer connection: the slice of RTCPeerConnection the voice layer uses. The real
// one is a thin adapter over trystero's connection (trysteroSignaling.ts); voice/fakeMedia.ts is the
// in-memory double for tests. Adding a track renegotiates through trystero (its own data channel
// carries the offer and answer once connected); it never touches the control and bulk channels.

import type { StatsLike } from './candidates.ts';

/** The slice of MediaStreamTrack used. */
export interface TrackLike {
  readonly kind: string;
  readonly id: string;
  enabled: boolean;
  readonly readyState: string;
  stop(): void;
  addEventListener(type: 'ended', fn: () => void): void;
  removeEventListener(type: 'ended', fn: () => void): void;
}

export interface EncodingLike {
  priority?: string;
  networkPriority?: string;
  maxBitrate?: number;
}

export interface SenderParamsLike {
  encodings: EncodingLike[];
}

/** The slice of RTCRtpSender used. */
export interface SenderLike {
  readonly track: TrackLike | null;
  replaceTrack(track: TrackLike | null): Promise<void>;
  getParameters(): SenderParamsLike;
  setParameters(params: SenderParamsLike): Promise<void>;
}

/** The slice of RTCRtpReceiver used. */
export interface ReceiverLike {
  readonly track: TrackLike;
  /** The latest audio level per source (0..1, linear), updated with every packet played out. */
  getSynchronizationSources?(): { source: number; timestamp: number; audioLevel?: number }[];
}

export interface MediaConnection {
  /** Starts sending a track to the other side (renegotiates). */
  addTrack(track: TrackLike): SenderLike;
  getSenders(): SenderLike[];
  getReceivers(): ReceiverLike[];
  /** A remote track arrived (RTCPeerConnection 'track'). Returns the unsubscribe. */
  onTrack(fn: (receiver: ReceiverLike) => void): () => void;
  getStats(): Promise<StatsLike[]>;
  connectionState(): string;
}

/** Adapter over a real RTCPeerConnection. */
export function mediaOf(pc: RTCPeerConnection): MediaConnection {
  return {
    // No stream: trystero's own media manager then ignores the remote track (it only takes tracks with a stream).
    addTrack: (track) => pc.addTrack(track as MediaStreamTrack) as unknown as SenderLike,
    getSenders: () => pc.getSenders() as unknown as SenderLike[],
    getReceivers: () => pc.getReceivers() as unknown as ReceiverLike[],
    onTrack: (fn) => {
      const h = (e: RTCTrackEvent) => fn(e.receiver as unknown as ReceiverLike);
      pc.addEventListener('track', h);
      return () => pc.removeEventListener('track', h);
    },
    getStats: async () => [...(await pc.getStats()).values()] as StatsLike[],
    connectionState: () => pc.connectionState,
  };
}
