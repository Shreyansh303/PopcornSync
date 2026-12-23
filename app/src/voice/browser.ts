// The browser side of voice: the real microphone devices, permission watch, a key store, the output
// (<audio> element) and level meters. Everything else in voice/ runs on these interfaces, so Node tests
// use the fakes in fakeMedia.ts.
import type { ReceiverLike, TrackLike } from '../net/media.ts';
import type { KeyStore, MediaDevicesLike, PermissionWatch } from './mic.ts';
import type { LevelMeter, Levels, VoiceOutput } from './session.ts';

export function browserMediaDevices(): MediaDevicesLike | null {
  const md = typeof navigator === 'undefined' ? undefined : navigator.mediaDevices;
  return md && typeof md.getUserMedia === 'function' ? (md as unknown as MediaDevicesLike) : null;
}

/** Whether the system's own sound can go into echo cancellation without a further permission: not on a Mac. */
export function systemEchoWorks(nav: { platform?: string; userAgentData?: { platform?: string } } = typeof navigator === 'undefined' ? {} : navigator): boolean {
  return !/^mac/i.test(nav.userAgentData?.platform ?? nav.platform ?? '');
}

export const browserPermission: PermissionWatch = async () => {
  if (typeof navigator === 'undefined' || !navigator.permissions?.query) return null;
  try {
    return await navigator.permissions.query({ name: 'microphone' as PermissionName });
  } catch {
    return null;
  }
};

const keysOf = (storage: () => Storage): KeyStore => ({
  get: (k) => {
    try {
      return storage().getItem(k);
    } catch {
      return null;
    }
  },
  set: (k, v) => {
    try {
      if (v === null) storage().removeItem(k);
      else storage().setItem(k, v);
    } catch {
      // storage off: nothing is remembered
    }
  },
});
export const localStore = keysOf(() => localStorage);
/** This tab's: through a reload, not longer. */
export const tabKeys = keysOf(() => sessionStorage);

/** The other person's voice through its own <audio> element: its volume, never the movie's. */
export class AudioElementOutput implements VoiceOutput {
  readonly el: HTMLAudioElement;
  readonly canPickSink: boolean;
  /** The one pending "play on the next click" listener, if autoplay was refused. */
  private retry: (() => void) | null = null;

  constructor() {
    this.el = new Audio();
    this.el.autoplay = true;
    this.canPickSink = typeof (this.el as HTMLAudioElement & { setSinkId?: unknown }).setSinkId === 'function';
  }

  play(track: TrackLike | null): void {
    if (!track) {
      this.dropRetry();
      this.el.srcObject = null;
      return;
    }
    this.el.srcObject = new MediaStream([track as MediaStreamTrack]);
    void this.el.play().catch(() => {
      // Autoplay refused (no click on the page yet): the next click plays it. One listener at most.
      if (this.retry) return;
      this.retry = () => {
        this.retry = null;
        void this.el.play().catch(() => {});
      };
      document.addEventListener('click', this.retry, { once: true });
    });
  }

  setVolume(v: number): void {
    this.el.volume = v;
  }

  setMuted(m: boolean): void {
    this.el.muted = m;
  }

  async setSink(deviceId: string | null): Promise<boolean> {
    if (!this.canPickSink) return false;
    try {
      await (this.el as HTMLAudioElement & { setSinkId(id: string): Promise<void> }).setSinkId(deviceId ?? '');
      return true;
    } catch {
      return false;
    }
  }

  private dropRetry(): void {
    if (this.retry) document.removeEventListener('click', this.retry);
    this.retry = null;
  }

  dispose(): void {
    this.dropRetry();
    this.el.pause();
    this.el.srcObject = null;
  }
}

/** Levels: an AnalyserNode on the microphone, and the receiver's own per-packet level for the other side. */
export class BrowserLevels implements Levels {
  private ctx: AudioContext | null = null;

  local(track: TrackLike): LevelMeter | null {
    if (typeof AudioContext === 'undefined') return null;
    try {
      this.ctx ??= new AudioContext();
      if (this.ctx.state === 'suspended') void this.ctx.resume();
      const ctx = this.ctx;
      const src = ctx.createMediaStreamSource(new MediaStream([track as MediaStreamTrack]));
      const an = ctx.createAnalyser();
      an.fftSize = 1024;
      src.connect(an); // not to the destination: nothing is played
      const buf = new Float32Array(an.fftSize);
      return {
        level: () => {
          an.getFloatTimeDomainData(buf);
          let sum = 0;
          for (const x of buf) sum += x * x;
          return Math.sqrt(sum / buf.length);
        },
        dispose: () => {
          src.disconnect();
          an.disconnect();
        },
      };
    } catch {
      return null;
    }
  }

  remote(receiver: ReceiverLike): number | null {
    const sources = receiver.getSynchronizationSources?.();
    if (!sources) return null;
    let best = 0;
    const now = performance.now();
    for (const s of sources) {
      // The timestamp's origin differs between browsers; whichever clock it matches, it must be recent.
      const age = Math.min(Math.abs(now - s.timestamp), Math.abs(performance.timeOrigin + now - s.timestamp), Math.abs(Date.now() - s.timestamp));
      if (age <= 1000 && typeof s.audioLevel === 'number') best = Math.max(best, s.audioLevel);
    }
    return best;
  }

  close(): void {
    void this.ctx?.close();
    this.ctx = null;
  }
}
