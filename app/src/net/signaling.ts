// What Room needs from the signaling layer, so the trystero room can be swapped for an in-memory fake
// in tests. One Signaling object is one connection attempt (one trystero room join); Room makes a fresh
// one to retry.

import type { ChannelLike } from './channel.ts';
import type { StatsLike } from './candidates.ts';
import type { Certificates } from './door.ts';
import type { LaneConn } from './lanes.ts';
import type { MediaConnection } from './media.ts';

export interface PeerChannels {
  control: ChannelLike;
  bulk: ChannelLike;
  /** getStats() of the underlying RTCPeerConnection. */
  getStats(): Promise<StatsLike[]>;
  /** RTCPeerConnection.connectionState. */
  connectionState(): string;
  onConnectionState(fn: (state: string) => void): () => void;
  /** The control channel's priority as the browser reports it, or null if it does not support priorities. */
  controlPriority: string | null;
  /** The connection's media side (voice). Left out by fakes that have none. */
  media?: MediaConnection;
  /** Another connection to the same person, for the movie only (lanes.ts). Left out by fakes that have none. */
  openLane?(): LaneConn;
  /** The certificates both sides of this connection showed (door.ts). */
  certificates?(): Certificates | null;
  /** How this connection was told to find its way, for one more beside it (a shared screen). */
  configuration?(): RTCConfiguration;
}

export interface SignalingError {
  code: string;
  message: string;
  peerId?: string;
}

export interface Signaling {
  onPeerJoin(fn: (peerId: string) => void): void;
  onPeerLeave(fn: (peerId: string) => void): void;
  onError(fn: (e: SignalingError) => void): void;
  /** Creates the pre-negotiated control and bulk channels on this peer's connection; null if there is none. */
  openChannels(peerId: string): PeerChannels | null;
  /** Signaling relays connected / total. */
  relayStatus(): { open: number; total: number };
  /**
   * Try every relay connection that is down again now, instead of after its own retry delay (which
   * grows to a minute while the network is gone). Optional.
   */
  wakeRelays?(): void;
  /** Milliseconds since a handshake with anyone last got a step further; null when there was none. Optional. */
  handshakeAgeMs?(): number | null;
  /** Someone's part of a handshake came, and not one a relay sent again: they are there, whether or not a link comes of it. Optional. */
  onHeard?(fn: () => void): void;
  leave(): Promise<void>;
}

export interface SignalingConfig {
  appId: string;
  roomName: string;
  /** Encrypts signaling. Only ever handed to the signaling layer. */
  passphrase: string;
  relayUrls: string[];
  /** Ask for priority "high" on the control channel. */
  controlPriority: boolean;
}

export type SignalingFactory = (cfg: SignalingConfig) => Signaling;
