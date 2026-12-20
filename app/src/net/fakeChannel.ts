// In-memory stand-in for RTCDataChannel, for unit tests. A FakeWire is one link between two peers
// (think: one RTCPeerConnection), full duplex: in each direction every channel made on it shares the
// bandwidth, and messages go out first in, first out across all of its channels (the worst case for a
// small control message queued behind bulk data). Each message takes size / bandwidth to leave the sender, then arrives
// latencyMs later. bufferedAmount counts bytes sent but not yet transmitted, and bufferedamountlow
// fires when it falls to bufferedAmountLowThreshold or below, as in the browser.
//
//   const wire = new FakeWire({ bandwidthBytesPerSec: 10e6, latencyMs: 20, clock });
//   const [a, b] = wire.channelPair('bulk');   // a.send(...) arrives at b as a 'message' event
//   wire.disconnect();                          // every channel on the wire closes on both sides
//   wire.cutOneSide(0);                         // only side 0 notices; side 1's channels stay open, nothing arrives

import { realClock, type ChannelLike, type ChannelState, type Clock } from './channel.ts';

export interface FakeWireOptions {
  /** Bytes per second for all channels together. Default: unlimited. */
  bandwidthBytesPerSec?: number;
  /** One-way delay in ms. Default 0. */
  latencyMs?: number;
  clock?: Clock;
}

export interface FakePairOptions {
  /** When each end opens, in ms after creation (default 0 for both). A message that reaches an end that is not open yet is dropped, like a pre-negotiated channel the other side has not created. */
  openDelayMs?: [number, number];
}

/** Largest message the fake accepts (Chrome's SCTP limit is 256 KiB). */
export const FAKE_MAX_MESSAGE_BYTES = 256 * 1024;

interface InFlight {
  from: FakeChannel;
  data: string | ArrayBuffer;
  size: number;
  endAt: number;
}

const encoder = new TextEncoder();

/** One direction of a wire: messages leave first in, first out at the wire's bandwidth. */
class Lane {
  private readonly queue: InFlight[] = [];
  private freeAt = 0;
  private timer: unknown = null;
  private timerDue = Infinity;
  private readonly wire: FakeWire;

  constructor(wire: FakeWire) {
    this.wire = wire;
  }

  enqueue(from: FakeChannel, data: string | ArrayBuffer, size: number, bandwidth: number): void {
    const now = this.wire.clock.now();
    const start = Math.max(now, this.freeAt);
    const endAt = start + (Number.isFinite(bandwidth) ? (size / bandwidth) * 1000 : 0);
    this.freeAt = endAt;
    this.queue.push({ from, data, size, endAt });
    this.arm();
  }

  clear(): void {
    this.queue.length = 0;
    if (this.timer !== null) this.wire.clock.clearTimeout(this.timer);
    this.timer = null;
    this.timerDue = Infinity;
  }

  private arm(): void {
    const head = this.queue[0];
    if (!head) return;
    const clock = this.wire.clock;
    if (this.timer !== null && this.timerDue <= head.endAt) return;
    if (this.timer !== null) clock.clearTimeout(this.timer);
    const delay = Math.max(0, Math.ceil(head.endAt - clock.now()));
    this.timerDue = head.endAt;
    this.timer = clock.setTimeout(() => this.onTimer(), delay);
  }

  private onTimer(): void {
    this.timer = null;
    this.timerDue = Infinity;
    const clock = this.wire.clock;
    const now = clock.now();
    while (this.queue.length && this.queue[0].endAt <= now + 1e-9) {
      const item = this.queue.shift()!;
      this.wire.transmittedBytes += item.size;
      const to = item.from.peer;
      clock.setTimeout(() => {
        if (!this.wire.deadPath) to?._deliver(item.data);
      }, this.wire.latencyMs);
      item.from._drained(item.size);
    }
    this.arm();
  }
}

export class FakeWire {
  private bandwidth: number;
  readonly latencyMs: number;
  readonly clock: Clock;
  /** One lane per direction (full duplex): index 0 carries a -> b, index 1 carries b -> a. */
  private readonly lanes: [Lane, Lane];
  private readonly channels: FakeChannel[] = [];
  private nextId = 0;
  /** Bytes fully transmitted, for tests. */
  transmittedBytes = 0;
  disconnected = false;
  /** Nothing arrives any more, in either direction (see cutOneSide). */
  deadPath = false;

  constructor(opts: FakeWireOptions = {}) {
    this.bandwidth = opts.bandwidthBytesPerSec ?? Infinity;
    this.latencyMs = opts.latencyMs ?? 0;
    this.clock = opts.clock ?? realClock;
    this.lanes = [new Lane(this), new Lane(this)];
  }

  /** Two connected ends of one channel: the first sends on lane a -> b, the second on b -> a. */
  channelPair(label = `ch${this.nextId}`, opts: FakePairOptions = {}): [FakeChannel, FakeChannel] {
    const id = this.nextId++;
    const a = new FakeChannel(this, label, id, 0);
    const b = new FakeChannel(this, label, id, 1);
    a.peer = b;
    b.peer = a;
    this.channels.push(a, b);
    const [da, db] = opts.openDelayMs ?? [0, 0];
    this.clock.setTimeout(() => a._open(), da);
    this.clock.setTimeout(() => b._open(), db);
    return [a, b];
  }

  /** Applies to messages sent from now on. */
  setBandwidth(bytesPerSec: number): void {
    this.bandwidth = bytesPerSec;
  }

  /** Forced disconnect: drops everything in flight and closes every channel on both sides. */
  disconnect(): void {
    if (this.disconnected) return;
    this.disconnected = true;
    for (const lane of this.lanes) lane.clear();
    for (const ch of this.channels) ch._closeNow();
  }

  /**
   * A cut only one end notices (as when a network change kills the path): side's channels close; the
   * other side's stay open and can still send, but nothing arrives either way.
   */
  cutOneSide(side: 0 | 1): void {
    if (this.deadPath || this.disconnected) return;
    this.deadPath = true;
    for (const lane of this.lanes) lane.clear();
    for (const ch of this.channels) if (ch.side === side) ch._closeNow();
  }

  _enqueue(from: FakeChannel, data: string | ArrayBuffer, size: number): void {
    this.lanes[from.side].enqueue(from, data, size, this.bandwidth);
  }
}

export class FakeChannel extends EventTarget implements ChannelLike {
  readyState: ChannelState = 'connecting';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType = 'blob';
  readonly label: string;
  readonly id: number;
  /** The other end. */
  peer: FakeChannel | null = null;
  /** Highest bufferedAmount ever seen, and totals, for tests. */
  maxBufferedAmount = 0;
  sentMessages = 0;
  sentBytes = 0;
  receivedMessages = 0;
  /** Messages that reached this end before it was open (dropped). */
  droppedBeforeOpen = 0;
  private readonly wire: FakeWire;
  /** Which lane this end sends on. */
  readonly side: 0 | 1;

  constructor(wire: FakeWire, label: string, id: number, side: 0 | 1) {
    super();
    this.wire = wire;
    this.label = label;
    this.id = id;
    this.side = side;
  }

  send(data: string | ArrayBuffer | ArrayBufferView<ArrayBuffer>): void {
    if (this.readyState !== 'open') throw new DOMException("RTCDataChannel.readyState is not 'open'", 'InvalidStateError');
    let copy: string | ArrayBuffer;
    let size: number;
    if (typeof data === 'string') {
      copy = data;
      size = encoder.encode(data).byteLength;
    } else if (data instanceof ArrayBuffer) {
      copy = data.slice(0);
      size = copy.byteLength;
    } else {
      copy = data.buffer.slice(data.byteOffset, data.byteOffset + data.byteLength);
      size = copy.byteLength;
    }
    if (size > FAKE_MAX_MESSAGE_BYTES) throw new TypeError('message too large');
    this.bufferedAmount += size;
    this.maxBufferedAmount = Math.max(this.maxBufferedAmount, this.bufferedAmount);
    this.sentMessages++;
    this.sentBytes += size;
    this.wire._enqueue(this, copy, size);
  }

  close(): void {
    if (this.readyState === 'closed' || this.readyState === 'closing') return;
    // Closing one end closes the channel on both sides, unless the path is dead (the other side never hears of it).
    this.readyState = 'closing';
    const peer = this.wire.deadPath ? null : this.peer;
    this.wire.clock.setTimeout(() => {
      this._closeNow();
      peer?._closeNow();
    }, 0);
  }

  _open(): void {
    if (this.readyState !== 'connecting') return;
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }

  _deliver(data: string | ArrayBuffer): void {
    if (this.readyState !== 'open') {
      if (this.readyState === 'connecting') this.droppedBeforeOpen++;
      return;
    }
    this.receivedMessages++;
    this.dispatchEvent(new MessageEvent('message', { data }));
  }

  _drained(size: number): void {
    if (this.readyState === 'closed') return;
    const before = this.bufferedAmount;
    this.bufferedAmount = Math.max(0, before - size);
    if (before > this.bufferedAmountLowThreshold && this.bufferedAmount <= this.bufferedAmountLowThreshold) {
      this.dispatchEvent(new Event('bufferedamountlow'));
    }
  }

  _closeNow(): void {
    if (this.readyState === 'closed') return;
    this.readyState = 'closed';
    this.bufferedAmount = 0;
    this.dispatchEvent(new Event('close'));
  }
}

/** A control and a bulk channel pair on one shared wire, the shape a Link needs. */
export function createFakeLink(opts: FakeWireOptions & FakePairOptions = {}) {
  const wire = new FakeWire(opts);
  const [controlA, controlB] = wire.channelPair('control', opts);
  const [bulkA, bulkB] = wire.channelPair('bulk', opts);
  return { wire, a: { control: controlA, bulk: bulkA }, b: { control: controlB, bulk: bulkB } };
}
