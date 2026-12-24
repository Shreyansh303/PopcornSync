// A lane (lanes.ts) on a real RTCPeerConnection: one data channel, and the addresses go one by one.
import { MAX_EARLY, type LaneConn } from './lanes.ts';

/** `like`: the first connection's configuration, so a lane finds its way through the same servers. */
export function openLane(like: RTCConfiguration): LaneConn {
  const pc = new RTCPeerConnection({ iceServers: like.iceServers, iceTransportPolicy: like.iceTransportPolicy });
  const channel = pc.createDataChannel('popcornsync-lane', { negotiated: true, ordered: true, id: 1 });
  // The other side's addresses may come while its offer or answer is still being taken in.
  let ready = false;
  const early: string[] = [];
  const add = (c: string) => {
    let init: RTCIceCandidateInit;
    try {
      init = JSON.parse(c) as RTCIceCandidateInit;
    } catch {
      return;
    }
    // One address that is no use here does not matter: the others are tried.
    pc.addIceCandidate(init).catch(() => {});
  };
  const taken = () => {
    ready = true;
    for (const c of early.splice(0)) add(c);
  };
  return {
    channel,
    offer: async () => {
      await pc.setLocalDescription(await pc.createOffer());
      return pc.localDescription!.sdp;
    },
    answer: async (sdp) => {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      taken();
      await pc.setLocalDescription(await pc.createAnswer());
      return pc.localDescription!.sdp;
    },
    accept: async (sdp) => {
      await pc.setRemoteDescription({ type: 'answer', sdp });
      taken();
    },
    onCandidate: (fn) => {
      pc.addEventListener('icecandidate', (e) => {
        if (e.candidate?.candidate) fn(JSON.stringify(e.candidate.toJSON()));
      });
    },
    addCandidate: (c) => {
      if (ready) add(c);
      else if (early.length < MAX_EARLY) early.push(c);
    },
    onFailed: (fn) => {
      pc.addEventListener('connectionstatechange', () => {
        if (pc.connectionState === 'failed' || pc.connectionState === 'closed') fn();
      });
    },
    close: () => pc.close(),
  };
}
