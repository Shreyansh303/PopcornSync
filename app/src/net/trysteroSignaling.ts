// Signaling over trystero's Nostr strategy: the room passphrase is trystero's password, so the offers
// and answers on the public relays are encrypted. ICE uses trystero's default public STUN servers
// (Google, Cloudflare); no TURN. Once trystero reports a peer, the control and bulk channels are created
// pre-negotiated (fixed ids, no extra signaling) on the RTCPeerConnection it exposes; trystero's own
// channel is left alone. The connection's media side (voice) is exposed as `media`: adding a track
// fires negotiationneeded, and trystero carries the new offer and answer over its own data channel
// (offers with media lines only, so our channels are untouched). wakeRelays() uses trystero's relay connectivity switch (module-wide: every
// relay socket of the page).

import { getRelaySockets, joinRoom, setRelayConnectivity } from 'trystero';
import type { RoomError } from 'trystero';
import type { StatsLike } from './candidates.ts';
import { openLane } from './laneConn.ts';
import { mediaOf } from './media.ts';
import { patientConnection } from './patientConnection.ts';
import { BULK_CHANNEL_ID, CONTROL_CHANNEL_ID } from './protocol.ts';
import type { PeerChannels, Signaling, SignalingConfig, SignalingError } from './signaling.ts';

/** The secrets of the descriptions that came. A relay sends those of the last minute again to whoever joins again. */
const cameBefore = new Set<string>();

/** Not one a relay sent again: whoever wrote that may be gone. */
export function isNew(sdp: string): boolean {
  const key = /^a=ice-pwd:(\S+)/m.exec(sdp)?.[1] ?? sdp;
  if (cameBefore.has(key)) return false;
  if (cameBefore.size >= 500) cameBefore.clear();
  cameBefore.add(key);
  return true;
}

export function createTrysteroSignaling(cfg: SignalingConfig): Signaling {
  let stepAt: number | null = null;
  const heardHandlers: (() => void)[] = [];
  const Connection = patientConnection(RTCPeerConnection, (came) => {
    stepAt = performance.now();
    if (came && isNew(came.sdp ?? '')) for (const fn of heardHandlers) fn();
  });
  const room = joinRoom({ appId: cfg.appId, password: cfg.passphrase, identity: 'none', relayConfig: { urls: cfg.relayUrls }, rtcPolyfill: Connection }, cfg.roomName);
  const errorHandlers: ((e: SignalingError) => void)[] = [];
  room.onError((err: RoomError) => {
    const e: SignalingError = { code: err.code, message: err.message };
    if ('peerId' in err && typeof err.peerId === 'string') e.peerId = err.peerId;
    for (const fn of errorHandlers) fn(e);
  });

  return {
    onPeerJoin: (fn) => {
      room.onPeerJoin(({ peerId }) => fn(peerId));
    },
    onPeerLeave: (fn) => {
      room.onPeerLeave(({ peerId }) => fn(peerId));
    },
    onError: (fn) => {
      errorHandlers.push(fn);
    },
    openChannels: (peerId) => {
      const pc = room.getPeers()[peerId]?.connection ?? null;
      return pc ? openOn(pc, cfg.controlPriority) : null;
    },
    relayStatus: () => {
      const sockets = Object.values(getRelaySockets());
      return { open: sockets.filter((ws) => ws.readyState === WebSocket.OPEN).length, total: sockets.length };
    },
    // trystero's reconnectRelaySockets (run on 'online'): every relay socket waiting to retry tries now,
    // with its retry delay reset. 'online' then straight back to 'auto' (its normal mode).
    wakeRelays: () => {
      setRelayConnectivity('online');
      setRelayConnectivity('auto');
    },
    handshakeAgeMs: () => (stepAt === null ? null : performance.now() - stepAt),
    onHeard: (fn) => {
      heardHandlers.push(fn);
    },
    leave: () => room.leave(),
  };
}

/** All the certificates a description allows, so that none can be slipped in beside the real one. */
export function fingerprints(sdp: string): string {
  const all = [...sdp.matchAll(/^a=fingerprint:(\S+) (\S+)/gm)].map((m) => `${m[1]} ${m[2]}`.toLowerCase());
  return [...new Set(all)].sort().join(',');
}

function openOn(pc: RTCPeerConnection, wantPriority: boolean): PeerChannels {
  const base = { negotiated: true, ordered: true } as const;
  let control: RTCDataChannel;
  if (wantPriority) {
    // RTCDataChannelInit.priority is in the WebRTC priority spec; browsers without it ignore the field.
    try {
      control = pc.createDataChannel('popcornsync-control', { ...base, id: CONTROL_CHANNEL_ID, priority: 'high' } as RTCDataChannelInit);
    } catch {
      control = pc.createDataChannel('popcornsync-control', { ...base, id: CONTROL_CHANNEL_ID });
    }
  } else control = pc.createDataChannel('popcornsync-control', { ...base, id: CONTROL_CHANNEL_ID });
  const bulk = pc.createDataChannel('popcornsync-bulk', { ...base, id: BULK_CHANNEL_ID });
  const reported = (control as RTCDataChannel & { priority?: unknown }).priority;
  return {
    control,
    bulk,
    getStats: async () => [...(await pc.getStats()).values()] as StatsLike[],
    connectionState: () => pc.connectionState,
    onConnectionState: (fn) => {
      const h = () => fn(pc.connectionState);
      pc.addEventListener('connectionstatechange', h);
      return () => pc.removeEventListener('connectionstatechange', h);
    },
    controlPriority: typeof reported === 'string' ? reported : null,
    media: mediaOf(pc),
    openLane: () => openLane(pc.getConfiguration()),
    configuration: () => pc.getConfiguration(),
    certificates: () => {
      const [own, theirs] = [pc.localDescription, pc.remoteDescription].map((d) => fingerprints(d?.sdp ?? ''));
      return own && theirs ? { own, theirs } : null;
    },
  };
}
