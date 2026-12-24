// In-memory signaling for Room tests: a hub that every fake "trystero room" joins. Members of the same
// room name with the same passphrase see each other join and get a FakeWire between them; the channels
// on it are created when each side calls openChannels (messages before that are lost, as with real
// pre-negotiated channels). Members with another passphrase get a decrypt-failed error instead.
//
//   const hub = new FakeSignalingHub({ clock, bandwidthBytesPerSec: 20e6, latencyMs: 10 });
//   const room = joinRoom('r', 'secret', 'Ann', { role: 'host', signaling: hub.factory, clock });
//   hub.failNextConnects = 1;   // the next pairing fails with peer-connect-failed
//   hub.cutAll();               // every wire disconnects (signaling stays up)
//   hub.cutOneSide(sig);        // only sig's side notices; the other's link stays open and silent
//   hub.vanish(sig);            // sig's page is gone with no goodbye (a crash or a closed laptop)
//   hub.cutRelays();            // the network is gone: every wire and every relay connection drops
//   hub.restoreRelays();        // it is back: each relay connection returns after relayBackoffMs, or at
//                               // once when woken (wakeRelays), as with trystero's growing socket retry

import { realClock, randomId, type Clock } from './channel.ts';
import type { StatsLike } from './candidates.ts';
import type { Certificates } from './door.ts';
import { FakeWire, type FakeChannel } from './fakeChannel.ts';
import type { MediaConnection } from './media.ts';
import type { PeerChannels, Signaling, SignalingConfig, SignalingError, SignalingFactory } from './signaling.ts';

export interface FakeHubOptions {
  clock?: Clock;
  bandwidthBytesPerSec?: number;
  latencyMs?: number;
  /** Delay between joining and seeing the others, in ms. */
  discoveryMs?: number;
  /**
   * After cutRelays() and restoreRelays(): how long a relay connection that failed during the outage
   * takes to come back by itself (trystero's socket retry doubles on every failure, up to a minute).
   * wakeRelays() brings it back at once. Default 0.
   */
  relayBackoffMs?: number;
  /**
   * Makes the media side of each pairing's connection (voice tests pass voice/fakeMedia.ts's
   * FakeMediaPair): `a` for the member that joined later, `b` for the other. close() runs when the
   * pairing ends (cut, leave or vanish). Without it the channels have no media.
   */
  mediaPair?: () => { a: MediaConnection; b: MediaConnection; close(): void };
  /** What the door sees of a connection (door.ts); a test of someone in the middle changes it. */
  certificates?: (own: string, theirs: string) => Certificates;
}

interface Pairing {
  wire: FakeWire;
  a: FakeSignaling;
  b: FakeSignaling;
  ends: Map<FakeSignaling, { control: FakeChannel; bulk: FakeChannel }>;
  /** Connection state as each side sees it. */
  states: Map<FakeSignaling, string>;
  listeners: Map<FakeSignaling, Set<(s: string) => void>>;
  media?: { a: MediaConnection; b: MediaConnection; close(): void };
}

export class FakeSignalingHub {
  readonly clock: Clock;
  private readonly members = new Set<FakeSignaling>();
  private readonly pairings: Pairing[] = [];
  /** The next N pairings fail with peer-connect-failed on both sides (and never join). */
  failNextConnects = 0;
  /**
   * The next N pairings hang: no join and no error, as a trystero handshake that never starts its
   * connection (trystero gives up 23 s later). Neither side can pair with the other until one rejoins.
   */
  hangNextConnects = 0;
  /** Every SignalingConfig seen, without the passphrase. */
  readonly configs: Omit<SignalingConfig, 'passphrase'>[] = [];
  readonly opts: FakeHubOptions;
  /** False between cutRelays() and restoreRelays(). */
  relaysUp = true;
  /** Members whose relay connection is down: nobody can find them, and they find nobody. */
  private readonly offline = new Set<FakeSignaling>();
  /** wakeRelays() calls, all members. */
  wakes = 0;

  constructor(opts: FakeHubOptions = {}) {
    this.opts = opts;
    this.clock = opts.clock ?? realClock;
  }

  readonly factory: SignalingFactory = (cfg) => {
    const { passphrase: _secret, ...rest } = cfg;
    this.configs.push(rest);
    const m = new FakeSignaling(this, cfg);
    this.clock.setTimeout(() => this.admit(m), this.opts.discoveryMs ?? 10);
    return m;
  };

  get memberCount(): number {
    return this.members.size;
  }

  private admit(m: FakeSignaling): void {
    if (m.left) return;
    if (!this.relaysUp) {
      m.relayOpen = false;
      this.offline.add(m);
      return;
    }
    m.relayOpen = true;
    for (const other of this.members) {
      if (other.cfg.roomName !== m.cfg.roomName || other.cfg.appId !== m.cfg.appId) continue;
      if (!other.samePassphrase(m)) {
        m.emitError({ code: 'decrypt-failed', message: 'failed to decrypt offer', peerId: other.id });
        other.emitError({ code: 'decrypt-failed', message: 'failed to decrypt offer', peerId: m.id });
        continue;
      }
      if (this.hangNextConnects > 0) {
        this.hangNextConnects--;
        continue;
      }
      if (this.failNextConnects > 0) {
        this.failNextConnects--;
        m.emitError({ code: 'peer-connect-failed', message: 'could not connect', peerId: other.id });
        other.emitError({ code: 'peer-connect-failed', message: 'could not connect', peerId: m.id });
        continue;
      }
      const wire = new FakeWire({ bandwidthBytesPerSec: this.opts.bandwidthBytesPerSec, latencyMs: this.opts.latencyMs, clock: this.clock });
      const p: Pairing = { wire, a: m, b: other, ends: new Map(), states: new Map([[m, 'connected'], [other, 'connected']]), listeners: new Map([[m, new Set()], [other, new Set()]]) };
      this.pairings.push(p);
      m.emitJoin(other.id);
      other.emitJoin(m.id);
    }
    this.members.add(m);
  }

  _pairing(m: FakeSignaling, peerId: string): Pairing | undefined {
    return this.pairings.find((p) => (p.a === m && p.b.id === peerId) || (p.b === m && p.a.id === peerId));
  }

  _openChannels(m: FakeSignaling, peerId: string): PeerChannels | null {
    const p = this._pairing(m, peerId);
    if (!p || p.states.get(m) !== 'connected') return null;
    if (p.ends.size === 0) {
      const [ca, cb] = p.wire.channelPair('control');
      const [ba, bb] = p.wire.channelPair('bulk');
      p.ends.set(p.a, { control: ca, bulk: ba });
      p.ends.set(p.b, { control: cb, bulk: bb });
    }
    const mine = p.ends.get(m)!;
    if (this.opts.mediaPair) p.media ??= this.opts.mediaPair();
    const media = p.media ? (p.a === m ? p.media.a : p.media.b) : undefined;
    return {
      ...(media ? { media } : {}),
      control: mine.control,
      bulk: mine.bulk,
      getStats: async () => fakeStats(),
      connectionState: () => p.states.get(m) ?? 'closed',
      onConnectionState: (fn) => {
        const set = p.listeners.get(m)!;
        set.add(fn);
        return () => set.delete(fn);
      },
      controlPriority: null,
      certificates: () => this.opts.certificates?.(m.id, peerId) ?? { own: `cert of ${m.id}`, theirs: `cert of ${peerId}` },
    };
  }

  _leave(m: FakeSignaling): void {
    this.offline.delete(m);
    if (!this.members.has(m)) return; // vanished or offline: nobody hears this leave
    this.members.delete(m);
    for (const p of [...this.pairings]) {
      if (p.a !== m && p.b !== m) continue;
      const other = p.a === m ? p.b : p.a;
      this.dropPairing(p);
      other.emitLeave(m.id);
    }
  }

  private setState(p: Pairing, side: FakeSignaling, state: string): void {
    p.states.set(side, state);
    for (const fn of p.listeners.get(side) ?? []) fn(state);
  }

  private unpair(p: Pairing): void {
    const i = this.pairings.indexOf(p);
    if (i >= 0) this.pairings.splice(i, 1);
    p.media?.close();
  }

  private dropPairing(p: Pairing): void {
    this.unpair(p);
    p.wire.disconnect();
    this.setState(p, p.a, 'closed');
    this.setState(p, p.b, 'closed');
  }

  /** Network cut: every wire disconnects and the connections fail, but nobody leaves signaling. */
  cutAll(): void {
    for (const p of [...this.pairings]) {
      this.unpair(p);
      p.wire.disconnect();
      this.setState(p, p.a, 'failed');
      this.setState(p, p.b, 'failed');
    }
  }

  /**
   * A cut only `side` notices: its connections fail and its channels close. The other side's channels
   * stay open but nothing arrives any more, and a later leave by `side` never reaches it (the path is gone).
   */
  cutOneSide(side: Signaling): void {
    for (const p of [...this.pairings]) {
      if (p.a !== side && p.b !== side) continue;
      this.unpair(p);
      p.wire.cutOneSide(p.a === side ? 0 : 1);
      this.setState(p, side as FakeSignaling, 'failed');
    }
  }

  /** `side`'s page is gone without a goodbye: the others' links to it go silent, and they never see it leave. */
  vanish(side: Signaling): void {
    for (const p of [...this.pairings]) {
      if (p.a !== side && p.b !== side) continue;
      this.unpair(p);
      p.wire.cutOneSide(p.a === side ? 0 : 1);
    }
    this.members.delete(side as FakeSignaling);
    (side as FakeSignaling).left = true;
  }

  /** The network is gone: every wire fails and every relay connection drops (nobody leaves signaling). */
  cutRelays(): void {
    this.relaysUp = false;
    this.cutAll();
    for (const m of this.members) {
      m.relayOpen = false;
      this.offline.add(m);
    }
    this.members.clear();
  }

  /** The network is back. Each relay connection returns after relayBackoffMs (or when woken). */
  restoreRelays(): void {
    this.relaysUp = true;
    for (const m of this.offline) this.clock.setTimeout(() => this.reconnect(m), this.opts.relayBackoffMs ?? 0);
  }

  _wake(m: FakeSignaling): void {
    this.wakes++;
    if (this.relaysUp && this.offline.has(m)) this.clock.setTimeout(() => this.reconnect(m), 50);
  }

  /** m's relay connection is back: it announces itself again (and pairs with whoever is there). */
  private reconnect(m: FakeSignaling): void {
    if (m.left || !this.offline.has(m) || !this.relaysUp) return;
    this.offline.delete(m);
    this.admit(m);
  }

  /** The wires in use (for checking bufferedAmount and traffic). */
  wires(): FakeWire[] {
    return this.pairings.map((p) => p.wire);
  }
}

class FakeSignaling implements Signaling {
  readonly id = randomId(6);
  left = false;
  relayOpen = false;
  private joins: ((id: string) => void)[] = [];
  private leaves: ((id: string) => void)[] = [];
  private errors: ((e: SignalingError) => void)[] = [];

  private readonly hub: FakeSignalingHub;
  /** The config without the passphrase, which is kept in a private field (never serialized). */
  readonly cfg: Omit<SignalingConfig, 'passphrase'>;
  readonly #passphrase: string;

  constructor(hub: FakeSignalingHub, cfg: SignalingConfig) {
    this.hub = hub;
    const { passphrase, ...rest } = cfg;
    this.cfg = rest;
    this.#passphrase = passphrase;
  }

  samePassphrase(other: FakeSignaling): boolean {
    return this.#passphrase === other.#passphrase;
  }

  onPeerJoin(fn: (peerId: string) => void): void {
    this.joins.push(fn);
  }
  onPeerLeave(fn: (peerId: string) => void): void {
    this.leaves.push(fn);
  }
  onError(fn: (e: SignalingError) => void): void {
    this.errors.push(fn);
  }
  openChannels(peerId: string): PeerChannels | null {
    return this.left ? null : this.hub._openChannels(this, peerId);
  }
  relayStatus(): { open: number; total: number } {
    return { open: this.left || !this.relayOpen ? 0 : 1, total: 1 };
  }
  wakeRelays(): void {
    if (!this.left) this.hub._wake(this);
  }
  async leave(): Promise<void> {
    if (this.left) return;
    this.left = true;
    this.hub._leave(this);
  }

  emitJoin(peerId: string): void {
    this.hub.clock.setTimeout(() => {
      if (!this.left) for (const fn of this.joins) fn(peerId);
    }, 0);
  }
  emitLeave(peerId: string): void {
    this.hub.clock.setTimeout(() => {
      if (!this.left) for (const fn of this.leaves) fn(peerId);
    }, 0);
  }
  emitError(e: SignalingError): void {
    this.hub.clock.setTimeout(() => {
      if (!this.left) for (const fn of this.errors) fn(e);
    }, 0);
  }
}

function fakeStats(): StatsLike[] {
  return [
    { id: 'T1', type: 'transport', selectedCandidatePairId: 'CP1' },
    { id: 'CP1', type: 'candidate-pair', localCandidateId: 'L1', remoteCandidateId: 'R1', state: 'succeeded', nominated: true, currentRoundTripTime: 0.001 },
    { id: 'L1', type: 'local-candidate', candidateType: 'host', protocol: 'udp', address: '192.0.2.1' },
    { id: 'R1', type: 'remote-candidate', candidateType: 'host', protocol: 'udp', address: '192.0.2.2' },
  ];
}
