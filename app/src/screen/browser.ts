// The browser's part of sharing a screen: Chrome's window to choose it, and a connection for the picture
// and its sound. The numbers behind the choices here were measured (docs in app/README.md, "Sharing a screen").
import type { NightRoom } from '../ui/night/share.ts';
import { localStore } from '../voice/browser.ts';
import { MAX_EARLY } from '../net/lanes.ts';
import type { Surface } from './messages.ts';
import { SpeedGuard } from './guard.ts';
import { boxOf, byLossOnly, inStereo, maxBps, scaleFor, startFast, type Quality } from './quality.ts';
import { ScreenSession, type Capture, type Reading, type ScreenConn } from './session.ts';

export const canShare = (): boolean => typeof navigator !== 'undefined' && typeof navigator.mediaDevices?.getDisplayMedia === 'function';

const wanted = (q: Quality): MediaTrackConstraints => {
  const box = boxOf(q);
  return { width: { max: box.width }, height: { max: box.height }, frameRate: { ideal: q.fps, max: q.fps } };
};

/** Movement first for 60 pictures a second, small letters first for 30. */
const hint = (q: Quality) => (q.fps === 60 ? 'motion' : 'detail');

interface BrowserCapture extends Capture {
  stream: MediaStream;
}

async function capture(q: Quality): Promise<Capture> {
  const stream = await navigator.mediaDevices.getDisplayMedia({
    video: wanted(q),
    // As it is: no echo or noise treatment made for voices. Without the sound of this page, so that the
    // friend does not hear their own voice back when the entire screen is shared.
    audio: { echoCancellation: false, noiseSuppression: false, autoGainControl: false, channelCount: 2, restrictOwnAudio: true } as MediaTrackConstraints,
    systemAudio: 'include',
    selfBrowserSurface: 'exclude',
    surfaceSwitching: 'include',
    monitorTypeSurfaces: 'include',
  } as DisplayMediaStreamOptions);
  const video = stream.getVideoTracks()[0]!;
  video.contentHint = hint(q);
  return {
    stream,
    sound: stream.getAudioTracks().length > 0,
    surface: ((video.getSettings() as { displaySurface?: Surface }).displaySurface) ?? null,
    apply: async (next: Quality) => {
      video.contentHint = hint(next);
      await video.applyConstraints(wanted(next));
    },
    onEnded: (fn: () => void) => video.addEventListener('ended', fn),
    stop: () => stream.getTracks().forEach((t) => t.stop()),
  } satisfies BrowserCapture;
}

/** H.264 first: every laptop has it in its graphics chip. The rest for when that does not work out. */
function preferred(): RTCRtpCodec[] {
  const all = RTCRtpSender.getCapabilities?.('video')?.codecs ?? [];
  const is = (name: string, setting = /(?:)/) => all.filter((c) => c.mimeType.toLowerCase() === `video/${name}` && setting.test(c.sdpFmtpLine ?? ''));
  const h264 = is('h264', /packetization-mode=1/);
  const high = h264.filter((c) => /profile-level-id=64/i.test(c.sdpFmtpLine ?? ''));
  const picked = [...high, ...h264.filter((c) => !high.includes(c)).slice(0, 2), ...is('vp9', /profile-id=0/), ...is('vp8')];
  return picked.length ? [...picked, ...is('rtx')] : [];
}

function connect(config: RTCConfiguration, from: Capture | null, first: Quality): ScreenConn {
  const pc = new RTCPeerConnection({ iceServers: config.iceServers, iceTransportPolicy: config.iceTransportPolicy });
  const stream = (from as BrowserCapture | null)?.stream ?? null;
  let quality = first;
  let sender: RTCRtpSender | null = null;
  if (stream) {
    const track = stream.getVideoTracks()[0]!;
    const video = pc.addTransceiver(track, { direction: 'sendonly', streams: [stream], sendEncodings: [{ maxBitrate: maxBps(first), maxFramerate: first.fps }] });
    sender = video.sender;
    const codecs = preferred();
    if (codecs.length) video.setCodecPreferences(codecs);
    const sound = stream.getAudioTracks()[0];
    if (sound) pc.addTransceiver(sound, { direction: 'sendonly', streams: [stream] });
  }

  const guard = new SpeedGuard();
  const tell = async () => {
    if (!sender?.track) return;
    const p = sender.getParameters() as RTCRtpSendParameters & { degradationPreference?: string };
    const encoding = p.encodings?.[0];
    if (!encoding) return;
    const { width = 0, height = 0 } = sender.track.getSettings();
    encoding.maxBitrate = Math.min(maxBps(quality), guard.cap);
    encoding.maxFramerate = quality.fps;
    encoding.scaleResolutionDownBy = scaleFor(quality, width, height);
    p.degradationPreference = quality.fps === 60 ? 'maintain-framerate' : 'maintain-resolution';
    await sender.setParameters(p);
  };

  // The other side reports about once a second how long the way is. The same report twice says nothing new.
  let seen: { at: number; report: number; bytes: number } | null = null;
  const look = async () => {
    if (!sender || pc.connectionState !== 'connected') return;
    const all = [...(await sender.getStats()).values()] as Record<string, unknown>[];
    const theirs = all.find((s) => s.type === 'remote-inbound-rtp');
    const mine = all.find((s) => s.type === 'outbound-rtp');
    if (typeof theirs?.roundTripTime !== 'number' || theirs.timestamp === seen?.report) return;
    const now = { at: Number(mine?.timestamp), report: Number(theirs.timestamp), bytes: Number(mine?.bytesSent) };
    const sent = seen ? ((now.bytes - seen.bytes) * 8000) / (now.at - seen.at) : 0;
    seen = now;
    if (guard.look(theirs.roundTripTime * 1000, sent, maxBps(quality))) await tell();
  };
  const watch = window.setInterval(() => void look().catch(() => {}), 1000);

  // The other side's addresses may come while its description is still being taken in.
  let ready = false;
  const early: string[] = [];
  const add = (c: string) => {
    try {
      pc.addIceCandidate(JSON.parse(c) as RTCIceCandidateInit).catch(() => {});
    } catch {
      // not an address: the others are tried
    }
  };
  const taken = () => {
    ready = true;
    early.splice(0).forEach(add);
  };

  let last: { at: number; bytes: number; frames: number; work: number } | null = null;
  return {
    offer: async () => {
      await pc.setLocalDescription(await pc.createOffer());
      return pc.localDescription!.sdp;
    },
    accept: async (sdp, q) => {
      quality = q;
      await pc.setRemoteDescription({ type: 'answer', sdp: byLossOnly(startFast(sdp, q)) });
      taken();
      await tell();
    },
    setQuality: async (q) => {
      quality = q;
      await tell();
    },
    answer: async (sdp) => {
      await pc.setRemoteDescription({ type: 'offer', sdp });
      taken();
      const answer = await pc.createAnswer();
      await pc.setLocalDescription({ type: 'answer', sdp: inStereo(answer.sdp ?? '') });
      return pc.localDescription!.sdp;
    },
    onStream: (fn) => {
      pc.addEventListener('track', (e) => {
        if (e.track.kind === 'video' && e.streams[0]) fn(e.streams[0]);
      });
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
    state: () => pc.connectionState,
    read: async (): Promise<Reading | null> => {
      const all = [...(await pc.getStats()).values()] as Record<string, unknown>[];
      const r = all.find((s) => (s.type === 'outbound-rtp' || s.type === 'inbound-rtp') && s.kind === 'video');
      if (!r) return null;
      const num = (k: string) => (typeof r[k] === 'number' ? (r[k] as number) : 0);
      const out = r.type === 'outbound-rtp';
      const now = { at: num('timestamp'), bytes: num(out ? 'bytesSent' : 'bytesReceived'), frames: num(out ? 'framesEncoded' : 'framesDecoded'), work: num(out ? 'totalEncodeTime' : 'totalDecodeTime') };
      const was = last && now.bytes >= last.bytes ? last : null;
      // Asked twice in a moment (two readers): the difference would be noise.
      if (!was || now.at - was.at >= 500) last = now;
      const sec = was ? (now.at - was.at) / 1000 : 0;
      const frames = was ? now.frames - was.frames : 0;
      const codec = all.find((s) => s.type === 'codec' && s.id === r.codecId)?.mimeType;
      return {
        width: num('frameWidth'), height: num('frameHeight'), fps: Math.round(sec > 0 ? frames / sec : num('framesPerSecond')),
        bps: sec > 0 ? ((now.bytes - was!.bytes) * 8) / sec : 0,
        ...(out ? { limit: String(r.qualityLimitationReason ?? '') } : {}),
        ...(typeof codec === 'string' ? { codec: codec.replace('video/', '') } : {}),
        ...(typeof (r.powerEfficientEncoder ?? r.powerEfficientDecoder) === 'boolean' ? { hardware: (r.powerEfficientEncoder ?? r.powerEfficientDecoder) as boolean } : {}),
        ...(frames > 0 ? { workMs: Math.round(((now.work - was!.work) / frames) * 10_000) / 10 } : {}),
      };
    },
    close: () => {
      window.clearInterval(watch);
      pc.close();
    },
  };
}

/** config: the first connection's, so that the picture finds its way through the same servers. */
export function startBrowserScreen(room: NightRoom, wins: boolean, config: () => RTCConfiguration | null, changed: () => void): ScreenSession {
  return new ScreenSession(room, wins, { store: localStore, capture, connect: (from, q) => connect(config() ?? {}, from, q) }, changed);
}
