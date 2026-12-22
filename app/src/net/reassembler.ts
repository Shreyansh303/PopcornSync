// Receiver side of the bulk channel: frames in, whole windows out.
//
// Only frames for requests this side made in this session are kept: a frame with another session id
// (an old link) or an unknown request id (cancelled, failed or never asked for) is counted and dropped.
// A window's buffer is allocated once, from the first frame's total length, which the protocol caps at
// 64 MiB; on top of that, the sum of all windows being assembled is capped. Frames come over several
// connections side by side (lanes.ts), so in any order, and one may come twice (a lane that stalled). The
// window-done message comes on the control channel, so it can arrive before or after the last frame; the
// window is delivered once both are in and the length and SHA-256 match.

import { realClock, type Clock } from './channel.ts';
import { CHUNK_PAYLOAD_BYTES, decodeFrame, sha256Hex, type WindowDoneMsg } from './protocol.ts';
import { RateMeter } from './rate.ts';

export interface ReassemblerLimits {
  /** Most requests outstanding at once. */
  maxOutstanding: number;
  /** Most bytes allocated for windows being assembled, all together. */
  maxAssemblingBytes: number;
}

export const DEFAULT_REASSEMBLER_LIMITS: ReassemblerLimits = {
  maxOutstanding: 64,
  maxAssemblingBytes: 256 * 1024 * 1024,
};

export interface WindowReceived {
  id: number;
  index: number;
  bytes: Uint8Array<ArrayBuffer>;
  /** From the request to delivery. */
  ms: number;
  /** Longest time between two frames of this window (a stall shows up here). */
  maxGapMs: number;
}

export interface WindowFailed {
  id: number;
  index: number;
  /** 'cancelled', 'link-lost', 'hash-mismatch', 'length-mismatch', 'limit', 'peer-error: <code>', ... */
  reason: string;
}

export interface DropCounts {
  malformed: number;
  staleSession: number;
  unknownRequest: number;
}

interface Pending {
  id: number;
  index: number;
  requestedAt: number;
  buf: Uint8Array<ArrayBuffer> | null;
  total: number;
  chunkCount: number;
  /** The chunks that are in, and how many. */
  have: Uint8Array | null;
  got: number;
  done: WindowDoneMsg | null;
  verifying: boolean;
  lastFrameAt: number;
  maxGapMs: number;
}

export interface ReassemblerOptions {
  /** This side's session id; frames must carry it. */
  session: number;
  clock?: Clock;
  limits?: Partial<ReassemblerLimits>;
  onWindow: (w: WindowReceived) => void;
  onFailed: (f: WindowFailed) => void;
  /** Called for each dropped frame with the reason (rate-limit your logging). */
  onDrop?: (reason: string) => void;
}

export class Reassembler {
  private readonly pending = new Map<number, Pending>();
  private readonly limits: ReassemblerLimits;
  private readonly clock: Clock;
  private assemblingBytes = 0;
  private readonly meter = new RateMeter(2000);
  readonly drops: DropCounts = { malformed: 0, staleSession: 0, unknownRequest: 0 };
  windowsReceived = 0;
  private closed = false;

  private readonly opts: ReassemblerOptions;

  constructor(opts: ReassemblerOptions) {
    this.opts = opts;
    this.limits = { ...DEFAULT_REASSEMBLER_LIMITS, ...opts.limits };
    this.clock = opts.clock ?? realClock;
  }

  get session(): number {
    return this.opts.session;
  }

  canExpect(): boolean {
    return !this.closed && this.pending.size < this.limits.maxOutstanding;
  }

  /** How many more requests can be outstanding. */
  free(): number {
    return this.closed ? 0 : Math.max(0, this.limits.maxOutstanding - this.pending.size);
  }

  /** Registers a request this side is about to send. */
  expect(id: number, index: number): boolean {
    if (!this.canExpect() || this.pending.has(id)) return false;
    this.pending.set(id, { id, index, requestedAt: this.clock.now(), buf: null, total: 0, chunkCount: 0, have: null, got: 0, done: null, verifying: false, lastFrameAt: 0, maxGapMs: 0 });
    return true;
  }

  has(id: number): boolean {
    return this.pending.has(id);
  }

  /** Milliseconds since a piece of this request's window last came in; null when none has. */
  sincePiece(id: number): number | null {
    const p = this.pending.get(id);
    return p && p.got > 0 ? this.clock.now() - p.lastFrameAt : null;
  }

  outstanding(): { id: number; index: number }[] {
    return [...this.pending.values()].map((p) => ({ id: p.id, index: p.index }));
  }

  /** Drops the request; later frames for it are discarded. */
  fail(id: number, reason: string): boolean {
    const p = this.pending.get(id);
    if (!p) return false;
    this.release(p);
    this.opts.onFailed({ id: p.id, index: p.index, reason });
    return true;
  }

  failAll(reason: string): void {
    for (const id of [...this.pending.keys()]) this.fail(id, reason);
  }

  /** Ends this session: everything outstanding fails with `reason`, and nothing more is accepted. */
  close(reason: string): void {
    if (this.closed) return;
    this.failAll(reason);
    this.closed = true;
  }

  receiveBps(): number {
    return this.meter.rate(this.clock.now());
  }

  assembling(): number {
    return this.assemblingBytes;
  }

  private release(p: Pending): void {
    this.pending.delete(p.id);
    if (p.buf) this.assemblingBytes -= p.total;
    p.buf = null;
  }

  private drop(kind: keyof DropCounts, reason: string): string {
    this.drops[kind]++;
    this.opts.onDrop?.(reason);
    return reason;
  }

  /** One bulk channel message. Returns null when the frame was used, else why it was dropped. */
  onFrame(data: unknown): string | null {
    if (this.closed) return 'closed';
    const size = data instanceof ArrayBuffer ? data.byteLength : 0;
    this.meter.add(this.clock.now(), size);
    const r = decodeFrame(data);
    if (!r.ok) return this.drop('malformed', `malformed frame: ${r.reason}`);
    const h = r.header;
    if (h.session !== this.opts.session) return this.drop('staleSession', 'frame from another session');
    const p = this.pending.get(h.requestId);
    if (!p) return this.drop('unknownRequest', 'frame for an unknown or cancelled request');
    if (p.verifying) return this.drop('unknownRequest', 'frame after the window was complete');
    if (h.windowIndex !== p.index) {
      this.fail(p.id, 'wrong window index');
      return 'wrong window index';
    }
    if (!p.buf) {
      if (p.done && p.done.bytes !== h.totalLength) {
        this.fail(p.id, 'length-mismatch');
        return 'length-mismatch';
      }
      if (this.assemblingBytes + h.totalLength > this.limits.maxAssemblingBytes) {
        this.fail(p.id, 'limit');
        return 'limit';
      }
      p.buf = new Uint8Array(h.totalLength);
      p.total = h.totalLength;
      p.chunkCount = h.chunkCount;
      p.have = new Uint8Array(h.chunkCount);
      this.assemblingBytes += h.totalLength;
    } else if (h.totalLength !== p.total) {
      this.fail(p.id, 'length-mismatch');
      return 'length-mismatch';
    }
    if (p.have![h.chunkIndex]) return 'a frame that is here already';
    p.have![h.chunkIndex] = 1;
    p.buf.set(r.payload, h.chunkIndex * CHUNK_PAYLOAD_BYTES);
    const now = this.clock.now();
    if (p.got > 0) p.maxGapMs = Math.max(p.maxGapMs, now - p.lastFrameAt);
    p.lastFrameAt = now;
    p.got++;
    this.maybeFinish(p);
    return null;
  }

  /** The window-done control message. Returns false when it was for no known request. */
  onDone(msg: WindowDoneMsg): boolean {
    if (this.closed) return false;
    const p = this.pending.get(msg.id);
    if (!p || p.verifying) return false;
    if (msg.index !== p.index) {
      this.fail(p.id, 'wrong window index');
      return true;
    }
    if (p.buf && msg.bytes !== p.total) {
      this.fail(p.id, 'length-mismatch');
      return true;
    }
    p.done = msg;
    this.maybeFinish(p);
    return true;
  }

  private maybeFinish(p: Pending): void {
    if (!p.buf || !p.done || p.got < p.chunkCount) return;
    p.verifying = true;
    const buf = p.buf;
    const expected = p.done.sha256;
    sha256Hex(buf).then(
      (hash) => {
        if (this.pending.get(p.id) !== p) return; // cancelled or session closed meanwhile
        this.release(p);
        if (hash !== expected) {
          this.opts.onFailed({ id: p.id, index: p.index, reason: 'hash-mismatch' });
          return;
        }
        this.windowsReceived++;
        this.opts.onWindow({ id: p.id, index: p.index, bytes: buf, ms: Math.round(this.clock.now() - p.requestedAt), maxGapMs: Math.round(p.maxGapMs) });
      },
      () => {
        if (this.pending.get(p.id) === p) this.fail(p.id, 'hash-failed');
      },
    );
  }
}
