// The microphone: asks for it with echo cancellation, noise suppression and auto gain on, and keeps a
// live track through the states the design names (D12, microcopy "Voice"):
//
//   idle -> asking -> on
//                  -> blocked    (the browser or the person said no: steps to fix, Try again; it tries
//                                 again by itself when the permission turns to granted)
//                  -> no-device  (no microphone: tried again when a device is plugged in)
//                  -> busy       (another app holds it, or the hardware failed: Try again)
//                  -> error
//   on -> lost   (the track ended: unplugged. A new track is asked for at once, then on every device
//                 change; a remembered device that is gone falls back to the default one)
//
// Switching device gets the new track first, hands it out ('track'), then stops the old one, so the
// call never drops. The choice is remembered (store). Mute is not here: the session sets
// track.enabled, which needs no renegotiation.
import { Emitter, errText } from '../net/channel.ts';
import type { TrackLike } from '../net/media.ts';
import type { MicState } from './messages.ts';

export interface DeviceInfo {
  deviceId: string;
  kind: string;
  label: string;
}

export interface MicTrack extends TrackLike {
  getSettings?(): Record<string, unknown>;
  getCapabilities?(): Record<string, unknown>;
}

/** The slice of navigator.mediaDevices used. */
export interface MediaDevicesLike {
  getUserMedia(c: { audio: Record<string, unknown> }): Promise<{ getAudioTracks(): MicTrack[] }>;
  enumerateDevices(): Promise<DeviceInfo[]>;
  addEventListener(type: 'devicechange', fn: () => void): void;
  removeEventListener(type: 'devicechange', fn: () => void): void;
}

/** navigator.permissions.query({ name: 'microphone' }), if there is one. */
export type PermissionWatch = () => Promise<{ state: string; addEventListener(type: 'change', fn: () => void): void; removeEventListener(type: 'change', fn: () => void): void } | null>;

export interface KeyStore {
  get(key: string): string | null;
  set(key: string, value: string | null): void;
}

export const MIC_KEY = 'popcornsync.voice.mic';

export interface MicEvents {
  state: MicState;
  /** The track to send changed (a new one, or null: none). */
  track: MicTrack | null;
  devices: DeviceInfo[];
}

/** A track that ends by itself within this of its start did not work, rather than being unplugged. */
export const QUICK_END_MS = 5000;
/** So many of those in a row, and it stops asking by itself: Try again. */
export const MAX_QUICK_ENDS = 3;

/**
 * What getUserMedia asks for. Echo cancellation 'all' asks the canceller to remove everything the
 * browser and the system play (Chrome 159 offers it: capabilities [true, false, 'remote-only', 'all']);
 * true: what Chrome plays, the movie included. It has to be asked for here: applyConstraints on a live
 * track does not change it. A browser that only knows true/false reads the string as true.
 *
 * Not on macOS: there 'all' needs the "System Audio Recording" permission for Chrome. Without it
 * getUserMedia still succeeds, and the track then ends within moments (macOS 15 on) or has no echo
 * cancellation at all (macOS 14), with nothing to tell (https://issues.chromium.org/issues/479234114).
 */
export function micConstraints(deviceId: string | null, systemEcho = true): Record<string, unknown> {
  const c: Record<string, unknown> = { echoCancellation: systemEcho ? 'all' : true, noiseSuppression: true, autoGainControl: true, channelCount: 1 };
  if (deviceId) c.deviceId = { exact: deviceId };
  return c;
}

const isBlocked = (e: unknown) => e instanceof Error && (e.name === 'NotAllowedError' || e.name === 'SecurityError' || e.name === 'PermissionDeniedError');
const isMissing = (e: unknown) => e instanceof Error && (e.name === 'NotFoundError' || e.name === 'OverconstrainedError' || e.name === 'DevicesNotFoundError');
const isBusy = (e: unknown) => e instanceof Error && (e.name === 'NotReadableError' || e.name === 'AbortError' || e.name === 'TrackStartError');

export class Microphone {
  readonly events = new Emitter<MicEvents>();
  state: MicState = 'idle';
  track: MicTrack | null = null;
  /** The last error, for the dev readout. */
  error: string | null = null;
  /** The chosen microphone is not there: the default one is in use instead (the choice stays remembered). */
  fallback = false;
  devices: DeviceInfo[] = [];
  /** Echo cancellation modes the track offers (Chrome: true, false, 'remote-only', 'all'), and the one it got. */
  echoModes: string[] = [];
  echoMode: string | null = null;
  private chosen: string | null;
  /** Whether to ask for echo cancellation 'all' (see micConstraints). */
  private systemEcho: boolean;
  private startedAt = 0;
  private quickEnds = 0;
  private busy: Promise<void> | null = null;
  private stopped = false;
  private permission: Awaited<ReturnType<PermissionWatch>> = null;
  private readonly md: MediaDevicesLike;
  private readonly store: KeyStore | null;
  private readonly watchPermission: PermissionWatch | null;
  private readonly now: () => number;

  constructor(md: MediaDevicesLike, opts: { store?: KeyStore | null; permission?: PermissionWatch | null; systemEcho?: boolean; now?: () => number } = {}) {
    this.systemEcho = opts.systemEcho ?? true;
    this.now = opts.now ?? (() => performance.now());
    this.md = md;
    this.store = opts.store ?? null;
    this.watchPermission = opts.permission ?? null;
    this.chosen = this.store?.get(MIC_KEY) ?? null;
    md.addEventListener('devicechange', this.onDeviceChange);
  }

  /** The device asked for (remembered), or null for the default. */
  get chosenDevice(): string | null {
    return this.chosen;
  }

  /** Asks for the microphone (call from a click: the browser's prompt follows). */
  start(): Promise<void> {
    this.quickEnds = 0;
    return this.acquire('ask');
  }

  /** Try again (blocked, busy, no device, error). */
  retry(): Promise<void> {
    this.quickEnds = 0;
    return this.acquire('ask');
  }

  /** Switches to another microphone without dropping the call; remembers it. null: the default. */
  async choose(deviceId: string | null): Promise<void> {
    this.chosen = deviceId;
    this.store?.set(MIC_KEY, deviceId);
    await this.acquire('switch');
  }

  async listDevices(): Promise<DeviceInfo[]> {
    try {
      this.devices = (await this.md.enumerateDevices()).filter((d) => d.kind === 'audioinput' || d.kind === 'audiooutput').map((d) => ({ deviceId: d.deviceId, kind: d.kind, label: d.label }));
    } catch {
      this.devices = [];
    }
    this.events.emit('devices', this.devices);
    return this.devices;
  }

  stop(): void {
    this.stopped = true;
    this.md.removeEventListener('devicechange', this.onDeviceChange);
    this.permission?.removeEventListener('change', this.onPermission);
    this.permission = null;
    this.dropTrack();
    this.setState('idle');
  }

  /** ask: the person asked (or a retry); switch: another device; recover: after the track ended. */
  private acquire(mode: 'ask' | 'switch' | 'recover'): Promise<void> {
    // One at a time; a request during another runs after it.
    const run = async () => {
      if (this.stopped) return;
      if (mode !== 'switch' && this.state === 'on' && this.track?.readyState === 'live') return;
      if (this.state !== 'on' && this.state !== 'lost') this.setState('asking');
      let track: MicTrack | null = null;
      let fallback = false;
      try {
        track = await this.getTrack(this.chosen);
      } catch (e) {
        if (isMissing(e) && this.chosen) {
          // The remembered microphone is gone: use the default one (the choice stays remembered).
          try {
            track = await this.getTrack(null);
            fallback = true;
          } catch (e2) {
            this.fail(e2, mode);
            return;
          }
        } else {
          this.fail(e, mode);
          return;
        }
      }
      if (this.stopped) {
        track.stop();
        return;
      }
      this.readEchoMode(track);
      const old = this.track;
      this.track = track;
      this.startedAt = this.now();
      track.addEventListener('ended', this.onEnded);
      this.error = null;
      this.fallback = fallback;
      this.setState('on');
      this.events.emit('track', track);
      if (old && old !== track) {
        old.removeEventListener('ended', this.onEnded);
        old.stop();
      }
      void this.listDevices();
    };
    const p = (this.busy ?? Promise.resolve()).then(run, run);
    this.busy = p;
    void p.finally(() => {
      if (this.busy === p) this.busy = null;
    });
    if (!this.permission && this.watchPermission) void this.watch();
    return p;
  }

  private async getTrack(deviceId: string | null): Promise<MicTrack> {
    const stream = await this.md.getUserMedia({ audio: micConstraints(deviceId, this.systemEcho) });
    const [track, ...rest] = stream.getAudioTracks();
    for (const t of rest) t.stop();
    if (!track) throw Object.assign(new Error('no audio track'), { name: 'NotFoundError' });
    return track;
  }

  /** Which echo cancellation modes the track offers, and the one it got (for the readout and checks). */
  private readEchoMode(track: MicTrack): void {
    try {
      const caps = track.getCapabilities?.().echoCancellation;
      this.echoModes = Array.isArray(caps) ? caps.map(String) : [];
      const ec = track.getSettings?.().echoCancellation;
      this.echoMode = ec === undefined ? null : String(ec);
    } catch (e) {
      this.echoMode = `error: ${errText(e)}`;
    }
  }

  private fail(e: unknown, mode: 'ask' | 'switch' | 'recover'): void {
    this.error = errText(e);
    // A failed switch keeps the working microphone.
    if (mode === 'switch' && this.state === 'on' && this.track?.readyState === 'live') return;
    this.dropTrack();
    // Still unplugged after a loss: stay 'lost' (tried again on the next device change).
    if (mode === 'recover' && isMissing(e)) this.setState('lost');
    else this.setState(isBlocked(e) ? 'blocked' : isMissing(e) ? 'no-device' : isBusy(e) ? 'busy' : 'error');
  }

  private dropTrack(): void {
    const t = this.track;
    if (!t) return;
    this.track = null;
    t.removeEventListener('ended', this.onEnded);
    t.stop();
    this.events.emit('track', null);
  }

  private setState(s: MicState): void {
    if (this.state === s) return;
    this.state = s;
    this.events.emit('state', s);
  }

  private readonly onEnded = () => {
    if (this.stopped) return;
    const t = this.track;
    if (t) t.removeEventListener('ended', this.onEnded);
    this.track = null;
    this.events.emit('track', null);
    // Ended right after it started: asking again at once, the same way, could go on for ever, and each
    // round opens the audio device again.
    const quick = this.now() - this.startedAt < QUICK_END_MS;
    if (quick && this.systemEcho) this.systemEcho = false;
    else this.quickEnds = quick ? this.quickEnds + 1 : 0;
    if (this.quickEnds >= MAX_QUICK_ENDS) return this.fail(new Error('it keeps stopping'), 'ask');
    this.setState('lost');
    void this.acquire('recover');
  };

  private readonly onDeviceChange = () => {
    if (this.stopped) return;
    void this.listDevices().then((list) => {
      // The chosen microphone is back while the default one stands in: switch back to it.
      if (this.state === 'on' && this.fallback && list.some((d) => d.kind === 'audioinput' && d.deviceId === this.chosen)) void this.acquire('switch');
    });
    if (this.state === 'lost') void this.acquire('recover');
    else if (this.state === 'no-device') void this.acquire('ask');
  };

  private readonly onPermission = () => {
    if (this.permission?.state === 'granted' && (this.state === 'blocked' || this.state === 'asking')) void this.acquire('ask');
  };

  private async watch(): Promise<void> {
    try {
      const status = await this.watchPermission!();
      if (!status || this.stopped || this.permission) return;
      this.permission = status;
      status.addEventListener('change', this.onPermission);
    } catch {
      // No Permissions API for the microphone: Try again is the way back.
    }
  }
}
