// Browser side of the spike: joins a trystero (Nostr) room, opens two pre-negotiated data channels on
// the RTCPeerConnection trystero exposes, and runs the rate test. Everything worth keeping goes into
// the in-memory log (events, per-second samples, test summaries). The passphrase is passed to
// trystero and nowhere else.

import { getRelaySockets, joinRoom } from 'trystero';
import type { Room, RoomError } from 'trystero';
import { SecondAggregator, toMbps, type Bucket } from './aggregate.ts';
import { connectionWords, describePair, selectedPair, type PairInfo, type StatsLike } from './candidates.ts';
import { buildLogFile, EventLog, MAX_SAMPLES, type LogEvent, type LogFile, type LogValue, type TestEntry } from './log.ts';
import { DEFAULT_PACER, Pacer, type PacerConfig } from './pacer.ts';
import {
  BULK_CHANNEL_ID,
  CONTROL_CHANNEL_ID,
  MESSAGE_BYTES,
  PROTOCOL_VERSION,
  parseControl,
  readBulkHeader,
  writeBulkHeader,
  type ControlMessage,
  type Visibility,
} from './protocol.ts';
import { overlaps, PauseDetector, peerPause, type Pause } from './pauses.ts';
import { SeqTracker, StallDetector } from './receive.ts';
import { chooseRelays } from './relays.ts';
import { formatSummary, summarize, type Role, type Sample, type StopReason, type TestSummary } from './summary.ts';

export const APP_ID = 'popcornsync-spike-connection-v1';
const HELLO_INTERVAL_MS = 500;
const HELLO_SLOW_MS = 30000;
const HELLO_SLOW_INTERVAL_MS = 2000;
const START_ACK_TIMEOUT_MS = 10000;
const END_DRAIN_TIMEOUT_MS = 10000;
const RTT_STALE_MS = 3000;
const PEER_SILENT_MS = 3000;
const MAX_ORDER_EVENTS = 50;
const TICK_INTERVAL_MS = 25;

export type Phase = 'idle' | 'waiting' | 'linking' | 'connected' | 'peer-left' | 'leaving';

export interface TestSettings {
  targetMbps: number | null;
  durationS: number;
}

interface PeerLink {
  peerId: string;
  pc: RTCPeerConnection;
  control: RTCDataChannel;
  bulk: RTCDataChannel;
  linked: boolean;
  linkStartedAt: number;
  helloTimer: ReturnType<typeof setInterval> | null;
  peerUa: string | null;
  peerVis: Visibility | null;
  lastControlAt: number;
  pingN: number;
  rttMs: number | null;
  rttAt: number;
  pair: PairInfo | null;
  statsBusy: boolean;
  detachListeners: () => void;
}

interface SenderTest {
  kind: 'sender';
  id: number;
  settings: TestSettings;
  state: 'starting' | 'running';
  requestedAt: number;
  pacer: Pacer | null;
  buf: ArrayBuffer;
  view: DataView;
  startPerf: number | null;
  startWall: number | null;
  sentMsgs: number;
  sentBytes: number;
  ackedMsgs: number;
  ackedBytes: number;
  timer: ReturnType<typeof setTimeout> | null;
  timerDue: number;
}

interface ReceiverTest {
  kind: 'receiver';
  id: number;
  settings: TestSettings;
  seq: SeqTracker;
  stalls: StallDetector;
  firstPerf: number | null;
  startWall: number | null;
  recvBytes: number;
  orderEvents: number;
  end: { sentMsgs: number; reason: StopReason } | null;
  endTimer: ReturnType<typeof setTimeout> | null;
  ticker: ReturnType<typeof setInterval> | null;
}

type ActiveTest = SenderTest | ReceiverTest;

export interface View {
  phase: Phase;
  room: string | null;
  selfId: string | null;
  peerId: string | null;
  relays: { open: number; total: number };
  rttMs: number | null;
  iceRttMs: number | null;
  pair: PairInfo | null;
  pairText: string;
  connection: string;
  bufferedAmount: number;
  current: { sendMbps: number; recvMbps: number } | null;
  selfVis: Visibility;
  peerVis: Visibility | null;
  test: null | {
    id: number;
    role: Role;
    state: string;
    targetMbps: number | null;
    durationS: number;
    elapsedS: number;
    avgMbps: number | null;
    messages: number;
    ackedMsgs: number | null;
    stalls: number | null;
    gaps: number | null;
  };
  testsDone: number;
  lastSummary: string | null;
  recentEvents: LogEvent[];
}

const nowPerf = () => performance.now();
const visibility = (): Visibility => (document.visibilityState === 'hidden' ? 'hidden' : 'visible');
const randomU32 = () => crypto.getRandomValues(new Uint32Array(1))[0] || 1;
const pacedMbps = (target: number | null) => (target === null ? null : Math.round(target * DEFAULT_PACER.headroom * 100) / 100);
const errText = (e: unknown) => (e instanceof Error ? `${e.name}: ${e.message}` : String(e));

export class Session {
  readonly log = new EventLog();
  readonly samples: Sample[] = [];
  readonly tests: TestEntry[] = [];
  readonly pairs: Record<string, PairInfo> = {};

  private room: Room | null = null;
  private roomName: string | null = null;
  private passphraseSet = false;
  private selfId: string | null = null;
  private phase: Phase = 'idle';
  private link: PeerLink | null = null;
  private test: ActiveTest | null = null;
  private tick: ReturnType<typeof setInterval> | null = null;
  private relays = { open: 0, total: 0 };
  private agg: SecondAggregator;
  private samplingTestId: number | null = null;
  private hiddenInBucket = visibility() === 'hidden';
  private listeners = new Set<() => void>();
  private view: View;
  private downloaded = true;
  private readonly pauses: Pause[] = [];
  private readonly pauseDetector = new PauseDetector(Date.now(), nowPerf());
  private relayUrls: string[] = [];

  readonly pacerDefaults = DEFAULT_PACER;

  constructor() {
    this.agg = new SecondAggregator(nowPerf(), (b) => this.onBucket(b));
    this.log.push('page-loaded', { visibility: visibility(), userAgent: navigator.userAgent });
    document.addEventListener('visibilitychange', () => {
      const vis = visibility();
      if (vis === 'hidden') this.hiddenInBucket = true;
      this.log.push('visibility', { state: vis });
      if (this.link?.linked) this.sendControl({ t: 'vis', vis });
      this.notify();
    });
    // Page Lifecycle: a frozen tab stops all work, which would show up as a stall.
    document.addEventListener('freeze', () => this.log.push('page-freeze'));
    document.addEventListener('resume', () => this.log.push('page-resume'));
    window.addEventListener('beforeunload', (e) => {
      if (this.test || (this.tests.length > 0 && !this.downloaded)) e.preventDefault();
    });
    this.view = this.buildView();
  }

  // ---- UI plumbing -------------------------------------------------------------------------------

  subscribe = (fn: () => void): (() => void) => {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  };

  getView = (): View => this.view;

  private notify(): void {
    this.view = this.buildView();
    for (const fn of this.listeners) fn();
  }

  private event(type: string, data?: { [k: string]: LogValue }): void {
    this.log.push(type, data);
    this.downloaded = false;
    this.notify();
  }

  // ---- room ------------------------------------------------------------------------------------

  join(roomName: string, passphrase: string): void {
    if (this.room) return;
    const name = roomName.trim();
    if (!name || !passphrase) return;
    let room: Room;
    try {
      const relays = chooseRelays(location.search);
      this.relayUrls = relays.urls;
      if (relays.ignored.length) this.event('relays-ignored', { ignored: relays.ignored });
      this.event('relay-list', { source: relays.source, urls: relays.urls });
      room = joinRoom({ appId: APP_ID, password: passphrase, identity: 'none', relayConfig: { urls: relays.urls } }, name);
    } catch (e) {
      this.event('error', { where: 'joinRoom', message: errText(e) });
      return;
    }
    this.room = room;
    this.roomName = name;
    this.passphraseSet = passphrase.length > 0;
    this.phase = 'waiting';
    room.onPeerJoin(({ peerId }) => this.onPeerJoin(peerId));
    room.onPeerLeave(({ peerId }) => this.onPeerLeave(peerId));
    room.onError((err: RoomError) => {
      const data: { [k: string]: LogValue } = { code: err.code, message: err.message };
      if ('peerId' in err && typeof err.peerId === 'string') data.peerId = err.peerId;
      this.event('room-error', data);
    });
    room.getSelf().then(
      (self) => {
        this.selfId = self.peerId;
        this.event('self', { peerId: self.peerId });
      },
      (e: unknown) => this.event('error', { where: 'getSelf', message: errText(e) }),
    );
    this.event('joined', { room: name, appId: APP_ID });
    this.tick ??= setInterval(() => this.onTick(), 1000);
    this.pollRelays(true);
  }

  async leave(): Promise<void> {
    const room = this.room;
    if (!room) return;
    this.phase = 'leaving';
    this.stopActiveTest('stopped-here');
    this.detachPeer('left the room');
    this.notify();
    try {
      await room.leave();
    } catch (e) {
      this.event('error', { where: 'leave', message: errText(e) });
    }
    this.room = null;
    this.phase = 'idle';
    if (this.tick) clearInterval(this.tick);
    this.tick = null;
    this.agg.rebase(nowPerf());
    this.event('left');
  }

  private pollRelays(force = false): void {
    const sockets = Object.entries(getRelaySockets());
    const open = sockets.filter(([, ws]) => ws.readyState === WebSocket.OPEN).length;
    if (force || open !== this.relays.open || sockets.length !== this.relays.total) {
      this.relays = { open, total: sockets.length };
      this.event('relays', { open, total: sockets.length, urls: sockets.map(([url]) => url) });
    }
  }

  private onPeerJoin(peerId: string): void {
    this.event('peer-joined', { peerId });
    if (this.link) {
      const silentMs = nowPerf() - this.link.lastControlAt;
      if (this.link.linked && silentMs < PEER_SILENT_MS) {
        this.event('extra-peer-ignored', { peerId, current: this.link.peerId });
        return;
      }
      this.detachPeer(`replaced by ${peerId}`);
    }
    this.attachPeer(peerId);
  }

  private onPeerLeave(peerId: string): void {
    this.event('peer-left', { peerId });
    if (this.link?.peerId === peerId) this.detachPeer('peer left');
  }

  // ---- peer link and channels -------------------------------------------------------------------

  private attachPeer(peerId: string): void {
    const pc = this.room?.getPeers()[peerId]?.connection ?? null;
    if (!pc) {
      this.event('error', { where: 'attachPeer', peerId, message: 'trystero exposed no RTCPeerConnection for this peer' });
      return;
    }
    let control: RTCDataChannel;
    let bulk: RTCDataChannel;
    try {
      // Pre-negotiated (negotiated: true, fixed ids): both sides create the same channels, no extra signaling.
      control = pc.createDataChannel('popcornsync-control', { negotiated: true, id: CONTROL_CHANNEL_ID, ordered: true });
      bulk = pc.createDataChannel('popcornsync-bulk', { negotiated: true, id: BULK_CHANNEL_ID, ordered: true });
    } catch (e) {
      this.event('error', { where: 'createDataChannel', peerId, message: errText(e) });
      return;
    }
    control.binaryType = 'arraybuffer';
    bulk.binaryType = 'arraybuffer';
    bulk.bufferedAmountLowThreshold = DEFAULT_PACER.lowWaterBytes;

    const onIce = () => this.event('ice-state', { iceConnectionState: pc.iceConnectionState });
    const onConn = () => this.event('connection-state', { connectionState: pc.connectionState });
    const onCtlOpen = () => {
      this.event('channel-open', { channel: 'control', id: control.id ?? null });
      this.startHello();
    };
    const onBulkOpen = () => this.event('channel-open', { channel: 'bulk', id: bulk.id ?? null });
    const onClose = (name: string) => () => {
      this.event('channel-close', { channel: name });
      if (this.link?.control === control) this.detachPeer(`${name} channel closed`);
    };
    const onCtlClose = onClose('control');
    const onBulkClose = onClose('bulk');
    const onErr = (name: string) => (e: Event) => {
      const err = (e as RTCErrorEvent).error;
      this.event('channel-error', { channel: name, message: err ? `${err.errorDetail}: ${err.message}` : 'unknown' });
    };
    const onCtlErr = onErr('control');
    const onBulkErr = onErr('bulk');
    const onCtlMsg = (e: MessageEvent) => this.onControl(e.data);
    const onBulkMsg = (e: MessageEvent) => this.onBulk(e.data);
    const onLow = () => this.pump();

    pc.addEventListener('iceconnectionstatechange', onIce);
    pc.addEventListener('connectionstatechange', onConn);
    control.addEventListener('open', onCtlOpen);
    control.addEventListener('close', onCtlClose);
    control.addEventListener('error', onCtlErr);
    control.addEventListener('message', onCtlMsg);
    bulk.addEventListener('open', onBulkOpen);
    bulk.addEventListener('close', onBulkClose);
    bulk.addEventListener('error', onBulkErr);
    bulk.addEventListener('message', onBulkMsg);
    bulk.addEventListener('bufferedamountlow', onLow);

    this.link = {
      peerId,
      pc,
      control,
      bulk,
      linked: false,
      linkStartedAt: nowPerf(),
      helloTimer: null,
      peerUa: null,
      peerVis: null,
      lastControlAt: nowPerf(),
      pingN: 0,
      rttMs: null,
      rttAt: 0,
      pair: null,
      statsBusy: false,
      detachListeners: () => {
        pc.removeEventListener('iceconnectionstatechange', onIce);
        pc.removeEventListener('connectionstatechange', onConn);
        control.removeEventListener('open', onCtlOpen);
        control.removeEventListener('close', onCtlClose);
        control.removeEventListener('error', onCtlErr);
        control.removeEventListener('message', onCtlMsg);
        bulk.removeEventListener('open', onBulkOpen);
        bulk.removeEventListener('close', onBulkClose);
        bulk.removeEventListener('error', onBulkErr);
        bulk.removeEventListener('message', onBulkMsg);
        bulk.removeEventListener('bufferedamountlow', onLow);
      },
    };
    this.phase = 'linking';
    this.event('peer-attached', {
      peerId,
      iceConnectionState: pc.iceConnectionState,
      connectionState: pc.connectionState,
      sctpMaxMessageSize: pc.sctp?.maxMessageSize ?? null,
    });
    this.agg.rebase(nowPerf());
    this.pollStats();
  }

  private startHello(): void {
    const link = this.link;
    if (!link || link.helloTimer) return;
    // Keeps trying until the other side answers or the link is dropped: every 500 ms for 30 s, then
    // every 2 s (with one log line), so a slow peer still links up without a rejoin.
    let slow = false;
    const send = () => {
      if (this.link !== link || link.linked) {
        if (link.helloTimer) clearInterval(link.helloTimer);
        link.helloTimer = null;
        return;
      }
      if (!slow && nowPerf() - link.linkStartedAt > HELLO_SLOW_MS) {
        slow = true;
        if (link.helloTimer) clearInterval(link.helloTimer);
        link.helloTimer = setInterval(send, HELLO_SLOW_INTERVAL_MS);
        this.event('hello-slow', { message: 'no hello from the other side for 30 s; still retrying every 2 s' });
      }
      this.sendControl({ t: 'hello', v: PROTOCOL_VERSION, ua: navigator.userAgent });
    };
    link.helloTimer = setInterval(send, HELLO_INTERVAL_MS);
    send();
  }

  private markLinked(ua: string): void {
    const link = this.link;
    if (!link || link.linked) return;
    link.linked = true;
    link.peerUa = ua;
    if (link.helloTimer) clearInterval(link.helloTimer);
    link.helloTimer = null;
    this.phase = 'connected';
    this.event('peer-connected', { peerId: link.peerId, peerUserAgent: ua, ms: Math.round(nowPerf() - link.linkStartedAt) });
  }

  private detachPeer(why: string): void {
    const link = this.link;
    if (!link) return;
    this.stopActiveTest('peer-left');
    this.link = null;
    if (link.helloTimer) clearInterval(link.helloTimer);
    link.detachListeners();
    for (const ch of [link.control, link.bulk]) {
      if (ch.readyState === 'open' || ch.readyState === 'connecting') ch.close();
    }
    this.agg.rebase(nowPerf());
    if (this.room && this.phase !== 'leaving') this.phase = 'peer-left';
    this.event('peer-detached', { peerId: link.peerId, why });
    // A peer that joined while this one was still linked is attached now.
    if (this.room && this.phase !== 'leaving') {
      const other = Object.entries(this.room.getPeers()).find(([id, p]) => id !== link.peerId && p.connection);
      if (other) this.attachPeer(other[0]);
    }
  }

  private sendControl(msg: ControlMessage): boolean {
    const ch = this.link?.control;
    if (!ch || ch.readyState !== 'open') return false;
    try {
      ch.send(JSON.stringify(msg));
      return true;
    } catch (e) {
      this.event('error', { where: 'control.send', type: msg.t, message: errText(e) });
      return false;
    }
  }

  // ---- control messages -------------------------------------------------------------------------

  /** Runs on every tick and message: notices that this device slept or the page was paused. */
  private checkPause(): void {
    const pause = this.pauseDetector.check(Date.now(), nowPerf());
    if (!pause) return;
    this.pauses.push(pause);
    if (this.pauses.length > 1000) this.pauses.splice(0, 100);
    this.event('device-slept-or-paused', {
      side: 'this',
      wallMs: Math.round(pause.wallMs),
      perfMs: Math.round(pause.perfMs),
      since: new Date(pause.atWall).toISOString(),
    });
    this.sendControl({ t: 'paused', wallMs: Math.round(pause.wallMs), perfMs: Math.round(pause.perfMs) });
  }

  private onControl(data: unknown): void {
    this.checkPause();
    const link = this.link;
    if (!link) return;
    const msg = parseControl(data);
    if (!msg) {
      this.event('control-ignored', { reason: 'malformed' });
      return;
    }
    link.lastControlAt = nowPerf();
    switch (msg.t) {
      case 'paused': {
        const p = peerPause(Date.now(), nowPerf(), msg.wallMs, msg.perfMs);
        this.pauses.push(p);
        this.event('device-slept-or-paused', { side: 'other', wallMs: msg.wallMs, perfMs: msg.perfMs });
        break;
      }
      case 'hello':
        this.sendControl({ t: 'hello-ack', v: PROTOCOL_VERSION, ua: navigator.userAgent });
        this.markLinked(msg.ua);
        break;
      case 'hello-ack':
        this.markLinked(msg.ua);
        break;
      case 'ping':
        link.peerVis = msg.vis;
        this.sendControl({ t: 'pong', n: msg.n, ts: msg.ts, vis: visibility() });
        break;
      case 'pong':
        link.peerVis = msg.vis;
        link.rttMs = Math.round((nowPerf() - msg.ts) * 10) / 10;
        link.rttAt = nowPerf();
        break;
      case 'vis':
        link.peerVis = msg.vis;
        this.event('peer-visibility', { state: msg.vis });
        break;
      case 'start':
        this.onStartRequest(msg);
        break;
      case 'start-ack':
        this.onStartAck(msg.id);
        break;
      case 'start-nack':
        if (this.test?.kind === 'sender' && this.test.id === msg.id) {
          this.clearSenderTimer(this.test);
          this.test = null;
          this.event('test-refused', { id: msg.id, reason: msg.reason });
        }
        break;
      case 'tick':
        break; // only a wake-up for pump() below
      case 'ack':
        if (this.test?.kind === 'sender' && this.test.id === msg.id) {
          this.test.ackedMsgs = msg.msgs;
          this.test.ackedBytes = msg.bytes;
        }
        break;
      case 'end':
        this.onEnd(msg.id, msg.sentMsgs, msg.reason === 'completed' ? 'completed' : 'stopped-by-peer');
        break;
      case 'stop':
        if (this.test?.kind === 'sender' && this.test.id === msg.id) this.finishSender(this.test, 'stopped-by-peer');
        break;
      case 'summary':
        this.onPeerSummary(msg.id, msg.summary);
        break;
    }
    // Every control message is also a wake-up for the paced sender (acks arrive once per bulk message).
    if (this.test?.kind === 'sender') this.pump();
  }

  // ---- test: sender -----------------------------------------------------------------------------

  canStart(): boolean {
    return Boolean(this.link?.linked) && this.test === null;
  }

  startSending(settings: TestSettings): void {
    if (!this.canStart()) return;
    const buf = new ArrayBuffer(MESSAGE_BYTES);
    const test: SenderTest = {
      kind: 'sender',
      id: randomU32(),
      settings,
      state: 'starting',
      requestedAt: nowPerf(),
      pacer: null,
      buf,
      view: new DataView(buf),
      startPerf: null,
      startWall: null,
      sentMsgs: 0,
      sentBytes: 0,
      ackedMsgs: 0,
      ackedBytes: 0,
      timer: null,
      timerDue: 0,
    };
    this.test = test;
    this.sendControl({ t: 'start', id: test.id, targetMbps: settings.targetMbps, durationS: settings.durationS, msgBytes: MESSAGE_BYTES });
    this.event('test-requested', { id: test.id, role: 'sender', targetMbps: settings.targetMbps, durationS: settings.durationS });
  }

  private onStartAck(id: number): void {
    const test = this.test;
    if (test?.kind !== 'sender' || test.id !== id || test.state !== 'starting') return;
    const cfg: PacerConfig = { ...DEFAULT_PACER, targetMbps: test.settings.targetMbps };
    test.pacer = new Pacer(cfg, nowPerf());
    test.state = 'running';
    this.event('test-start', {
      id,
      role: 'sender',
      targetMbps: test.settings.targetMbps,
      pacedMbps: pacedMbps(test.settings.targetMbps),
      durationS: test.settings.durationS,
    });
    this.pump();
  }

  private clearSenderTimer(test: SenderTest): void {
    if (test.timer) clearTimeout(test.timer);
    test.timer = null;
  }

  /** Sends whatever the pacer allows. Runs on bufferedamountlow, control messages, the credit timer and the 1 s tick. */
  private pump(): void {
    const test = this.test;
    const link = this.link;
    if (test?.kind !== 'sender' || test.state !== 'running' || !test.pacer || !link) return;
    const bulk = link.bulk;
    if (bulk.readyState !== 'open') return;
    const now = nowPerf();
    const durMs = test.settings.durationS * 1000;
    if (test.startPerf !== null && now - test.startPerf >= durMs) {
      this.finishSender(test, 'completed');
      return;
    }
    const d = test.pacer.decide(now, bulk.bufferedAmount);
    let sent = 0;
    for (; sent < d.count; sent++) {
      if (test.startPerf === null) {
        this.agg.rebase(now);
        this.samplingTestId = test.id;
        test.startPerf = now;
        test.startWall = Date.now();
      }
      writeBulkHeader(test.view, test.id, test.sentMsgs);
      try {
        bulk.send(test.buf);
      } catch (e) {
        test.pacer.commit(sent);
        this.event('error', { where: 'bulk.send', message: errText(e), bufferedAmount: bulk.bufferedAmount });
        this.finishSender(test, 'error');
        return;
      }
      test.sentMsgs++;
      test.sentBytes += MESSAGE_BYTES;
      this.agg.addSent(now, MESSAGE_BYTES);
    }
    test.pacer.commit(sent);
    if (d.blockedBy === 'credit' && d.waitMs !== null) {
      const remaining = test.startPerf === null ? durMs : durMs - (now - test.startPerf);
      const wait = Math.max(1, Math.min(d.waitMs, remaining));
      const due = now + wait;
      // One pending timer at most; keep the earlier one.
      if (!test.timer || due < test.timerDue) {
        this.clearSenderTimer(test);
        test.timerDue = due;
        test.timer = setTimeout(() => {
          test.timer = null;
          this.pump();
        }, wait);
      }
    }
  }

  private finishSender(test: SenderTest, reason: StopReason): void {
    if (this.test !== test) return;
    this.clearSenderTimer(test);
    this.test = null;
    const now = nowPerf();
    if (test.startPerf !== null) {
      this.agg.rebase(now);
      this.samplingTestId = null;
    }
    // Tell the receiver how much was sent, so it can wait for data still in flight and count missing messages.
    if (reason !== 'peer-left') {
      this.sendControl({
        t: 'end',
        id: test.id,
        sentMsgs: test.sentMsgs,
        sentBytes: test.sentBytes,
        reason: reason === 'completed' ? 'completed' : 'stopped',
      });
    }
    this.recordSummary(test.id, 'sender', test.settings, test.startWall, test.startPerf, reason, null, null);
  }

  // ---- test: receiver ---------------------------------------------------------------------------

  private onStartRequest(msg: Extract<ControlMessage, { t: 'start' }>): void {
    if (this.test) {
      this.sendControl({ t: 'start-nack', id: msg.id, reason: 'busy with another test' });
      return;
    }
    if (msg.msgBytes !== MESSAGE_BYTES) {
      this.sendControl({ t: 'start-nack', id: msg.id, reason: `message size ${msg.msgBytes} not supported` });
      return;
    }
    this.test = {
      kind: 'receiver',
      id: msg.id,
      settings: { targetMbps: msg.targetMbps, durationS: msg.durationS },
      seq: new SeqTracker(),
      stalls: new StallDetector(1000),
      firstPerf: null,
      startWall: null,
      recvBytes: 0,
      orderEvents: 0,
      end: null,
      endTimer: null,
      ticker: null,
    };
    // A paced sender in a hidden tab gets its timers cut to about one a second; this side's ticks
    // arrive as network events instead, which are not throttled (see pacer.ts).
    if (msg.targetMbps !== null) {
      const id = msg.id;
      this.test.ticker = setInterval(() => this.sendControl({ t: 'tick', id }), TICK_INTERVAL_MS);
    }
    this.sendControl({ t: 'start-ack', id: msg.id });
    this.event('test-start', { id: msg.id, role: 'receiver', targetMbps: msg.targetMbps, durationS: msg.durationS });
  }

  private onBulk(data: unknown): void {
    this.checkPause();
    if (!(data instanceof ArrayBuffer)) return;
    const test = this.test;
    const header = readBulkHeader(data);
    if (test?.kind !== 'receiver' || !header || header.testId !== test.id) return;
    const now = nowPerf();
    if (test.firstPerf === null) {
      this.agg.rebase(now);
      this.samplingTestId = test.id;
      test.firstPerf = now;
      test.startWall = Date.now();
      this.event('first-data', { id: test.id });
    }
    this.agg.addRecv(now, data.byteLength);
    test.recvBytes += data.byteLength;
    const order = test.seq.push(header.seq);
    if (order !== 'ok' && test.orderEvents < MAX_ORDER_EVENTS) {
      test.orderEvents++;
      this.event(order === 'gap' ? 'seq-gap' : 'seq-out-of-order', { id: test.id, seq: header.seq });
    }
    const stall = test.stalls.onData(now);
    if (stall) this.event('stall', { id: test.id, ms: Math.round(stall.ms), visibility: visibility(), peerVisibility: this.link?.peerVis ?? null });
    const msgs = test.seq.receivedCount;
    if (test.settings.targetMbps !== null) this.sendControl({ t: 'ack', id: test.id, msgs, bytes: test.recvBytes });
    if (test.end && msgs >= test.end.sentMsgs) this.finishReceiver(test, test.end.reason);
  }

  private onEnd(id: number, sentMsgs: number, reason: StopReason): void {
    const test = this.test;
    if (test?.kind !== 'receiver' || test.id !== id) return;
    test.seq.setExpected(sentMsgs);
    test.end = { sentMsgs, reason };
    if (test.ticker) clearInterval(test.ticker);
    test.ticker = null;
    this.event('test-end-received', { id, sentMsgs, received: test.seq.receivedCount });
    if (test.seq.receivedCount >= sentMsgs) {
      this.finishReceiver(test, reason);
      return;
    }
    test.endTimer = setTimeout(() => this.finishReceiver(test, reason), END_DRAIN_TIMEOUT_MS);
  }

  private finishReceiver(test: ReceiverTest, reason: StopReason): void {
    if (this.test !== test) return;
    if (test.endTimer) clearTimeout(test.endTimer);
    if (test.ticker) clearInterval(test.ticker);
    this.test = null;
    const now = nowPerf();
    if (reason === 'peer-left' || reason === 'error') test.stalls.closeTrailing(now);
    if (test.firstPerf !== null) {
      this.agg.rebase(now);
      this.samplingTestId = null;
    }
    const summary = this.recordSummary(test.id, 'receiver', test.settings, test.startWall, test.firstPerf, reason, test.stalls, test.seq);
    this.sendControl({ t: 'summary', id: test.id, summary });
  }

  // ---- test: common -----------------------------------------------------------------------------

  stopTest(): void {
    const test = this.test;
    if (!test) return;
    if (test.kind === 'sender') {
      if (test.state === 'starting') {
        this.clearSenderTimer(test);
        this.test = null;
        this.event('test-cancelled', { id: test.id });
        return;
      }
      this.finishSender(test, 'stopped-here');
    } else {
      this.sendControl({ t: 'stop', id: test.id });
      this.finishReceiver(test, 'stopped-here');
    }
  }

  private stopActiveTest(reason: StopReason): void {
    const test = this.test;
    if (!test) return;
    if (test.kind === 'sender') {
      if (test.state === 'starting') {
        this.clearSenderTimer(test);
        this.test = null;
        this.event('test-cancelled', { id: test.id, reason });
      } else this.finishSender(test, reason);
    } else {
      if (reason === 'stopped-here') this.sendControl({ t: 'stop', id: test.id });
      this.finishReceiver(test, reason);
    }
  }

  private recordSummary(
    id: number,
    role: Role,
    settings: TestSettings,
    startWall: number | null,
    startPerf: number | null,
    reason: StopReason,
    stalls: StallDetector | null,
    seq: SeqTracker | null,
  ): TestSummary {
    const from = startPerf ?? nowPerf();
    const to = nowPerf();
    const summary = summarize({
      testId: id,
      role,
      targetMbps: settings.targetMbps,
      pacedMbps: pacedMbps(settings.targetMbps),
      pauses: this.pauses.filter((p) => overlaps(p.fromPerf, p.toPerf, from, to)),
      plannedS: settings.durationS,
      startedAt: startWall ?? Date.now(),
      stopReason: reason,
      samples: this.samples.filter((s) => s.testId === id),
      stalls: stalls?.report() ?? null,
      seq: seq?.report() ?? null,
      pairs: this.pairs,
      userAgent: navigator.userAgent,
      peerUserAgent: this.link?.peerUa ?? null,
    });
    this.tests.push({ summary, peerSummary: null });
    this.event('test-stop', {
      id,
      role,
      reason,
      verdict: summary.verdict,
      avgMbps: summary.avgMbps,
      worst10sMbps: summary.worst10sMbps,
      reasons: summary.reasons,
    });
    return summary;
  }

  private onPeerSummary(id: number, raw: unknown): void {
    const entry = this.tests.find((t) => t.summary.testId === id);
    const summary = asSummary(raw);
    if (!entry || !summary) {
      this.event('control-ignored', { reason: 'summary for an unknown test or malformed' });
      return;
    }
    entry.peerSummary = summary;
    this.event('peer-summary', { id, verdict: summary.verdict, avgMbps: summary.avgMbps, reasons: summary.reasons });
  }

  // ---- once a second ----------------------------------------------------------------------------

  private onTick(): void {
    this.checkPause();
    const now = nowPerf();
    this.agg.roll(now);
    if (this.phase === 'waiting' || this.phase === 'peer-left') this.pollRelays();
    const link = this.link;
    if (link?.linked) this.sendControl({ t: 'ping', n: ++link.pingN, ts: now, vis: visibility() });
    if (link) this.pollStats();
    const test = this.test;
    if (test?.kind === 'sender') {
      if (test.state === 'starting' && now - test.requestedAt > START_ACK_TIMEOUT_MS) {
        this.test = null;
        this.event('test-cancelled', { id: test.id, reason: 'the other side did not answer the start request' });
      } else this.pump();
    }
    this.notify();
  }

  private pollStats(): void {
    const link = this.link;
    if (!link || link.statsBusy) return;
    link.statsBusy = true;
    link.pc.getStats().then(
      (report) => {
        link.statsBusy = false;
        if (this.link !== link) return;
        const pair = selectedPair([...report.values()] as StatsLike[]);
        const prev = link.pair;
        link.pair = pair;
        if (pair) this.pairs[pair.id] = pair;
        if ((prev?.id ?? null) !== (pair?.id ?? null)) {
          this.event('candidate-pair', {
            id: pair?.id ?? null,
            previous: prev?.id ?? null,
            description: pair ? describePair(pair) : null,
            connection: connectionWords(pair),
          });
        }
      },
      (e: unknown) => {
        link.statsBusy = false;
        this.event('error', { where: 'getStats', message: errText(e) });
      },
    );
  }

  private onBucket(b: Bucket): void {
    const link = this.link;
    const now = nowPerf();
    const sample: Sample = {
      i: this.samples.length,
      at: Math.round(Date.now() - (now - b.start)),
      durMs: Math.round(b.durMs * 10) / 10,
      testId: this.samplingTestId,
      sentBytes: b.sentBytes,
      recvBytes: b.recvBytes,
      sendMbps: Math.round(toMbps(b.sentBytes, b.durMs) * 100) / 100,
      recvMbps: Math.round(toMbps(b.recvBytes, b.durMs) * 100) / 100,
      bufferedAmount: link?.bulk.bufferedAmount ?? 0,
      rttMs: link && now - link.rttAt < RTT_STALE_MS ? link.rttMs : null,
      iceRttMs: link?.pair?.currentRttMs ?? null,
      vis: this.hiddenInBucket ? 'hidden' : 'visible',
      peerVis: link?.peerVis ?? null,
      pairId: link?.pair?.id ?? null,
    };
    this.hiddenInBucket = visibility() === 'hidden';
    // Only keep seconds while a peer is attached (idle seconds in the lobby are not interesting).
    if (!link && sample.testId === null) return;
    if (this.samples.length >= MAX_SAMPLES) this.samples.splice(0, 3600);
    this.samples.push(sample);
  }

  // ---- output -----------------------------------------------------------------------------------

  buildLog(): LogFile {
    this.agg.roll(nowPerf());
    this.downloaded = true;
    return buildLogFile({
      log: this.log,
      page: location.origin + location.pathname,
      userAgent: navigator.userAgent,
      room: this.roomName,
      passphraseSet: this.passphraseSet,
      selfId: this.selfId,
      settings: {
        appId: APP_ID,
        signaling: 'trystero Nostr strategy, signaling encrypted with the room passphrase',
        iceServers: 'trystero defaults (public STUN: Google, Cloudflare); no TURN',
        relays: this.relayUrls,
        controlChannel: { id: CONTROL_CHANNEL_ID, negotiated: true, ordered: true },
        bulkChannel: { id: BULK_CHANNEL_ID, negotiated: true, ordered: true },
        messageBytes: MESSAGE_BYTES,
        pacer: { ...DEFAULT_PACER },
        stallThresholdMs: 1000,
        stallFailMs: 2000,
      },
      tests: this.tests,
      pairs: this.pairs,
      samples: this.samples,
    });
  }

  summaryText(): string | null {
    const last = this.tests[this.tests.length - 1];
    if (!last) return null;
    const parts = [formatSummary(last.summary)];
    if (last.peerSummary) parts.push(formatSummary(last.peerSummary));
    else if (last.summary.role === 'sender') parts.push('(The receiver summary has not arrived; ask the other side for theirs.)');
    return parts.join('\n\n');
  }

  private buildView(): View {
    const link = this.link;
    const test = this.test;
    const last = [...this.samples].reverse().find((s) => s.durMs === 1000) ?? null;
    let testView: View['test'] = null;
    if (test) {
      const testSamples = this.samples.filter((s) => s.testId === test.id);
      const ms = testSamples.reduce((a, s) => a + s.durMs, 0);
      const bytes = testSamples.reduce((a, s) => a + (test.kind === 'sender' ? s.sentBytes : s.recvBytes), 0);
      const start = test.kind === 'sender' ? test.startPerf : test.firstPerf;
      testView = {
        id: test.id,
        role: test.kind,
        state: test.kind === 'sender' ? test.state : test.end ? 'draining' : 'running',
        targetMbps: test.settings.targetMbps,
        durationS: test.settings.durationS,
        elapsedS: start === null ? 0 : (nowPerf() - start) / 1000,
        avgMbps: ms > 0 ? Math.round(toMbps(bytes, ms) * 100) / 100 : null,
        messages: test.kind === 'sender' ? test.sentMsgs : test.seq.receivedCount,
        ackedMsgs: test.kind === 'sender' ? test.ackedMsgs : null,
        stalls: test.kind === 'receiver' ? test.stalls.report().count : null,
        gaps: test.kind === 'receiver' ? test.seq.report().gaps : null,
      };
    }
    return {
      phase: this.phase,
      room: this.roomName,
      selfId: this.selfId,
      peerId: link?.peerId ?? null,
      relays: this.relays,
      rttMs: link && nowPerf() - link.rttAt < RTT_STALE_MS ? link.rttMs : null,
      iceRttMs: link?.pair?.currentRttMs ?? null,
      pair: link?.pair ?? null,
      pairText: link?.pair ? describePair(link.pair) : '-',
      connection: link ? connectionWords(link.pair) : '-',
      bufferedAmount: link?.bulk.bufferedAmount ?? 0,
      current: last ? { sendMbps: last.sendMbps, recvMbps: last.recvMbps } : null,
      selfVis: visibility(),
      peerVis: link?.peerVis ?? null,
      test: testView,
      testsDone: this.tests.length,
      lastSummary: this.summaryText(),
      recentEvents: this.log.events.slice(-40).reverse(),
    };
  }
}

/** Light shape check for a summary that came from the other side. */
function asSummary(raw: unknown): TestSummary | null {
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Record<string, unknown>;
  const ok =
    typeof s.testId === 'number' &&
    (s.role === 'sender' || s.role === 'receiver') &&
    typeof s.verdict === 'string' &&
    typeof s.avgMbps === 'number' &&
    typeof s.worst10sMbps === 'number' &&
    typeof s.durationS === 'number' &&
    typeof s.plannedS === 'number' &&
    typeof s.startedAt === 'string' &&
    typeof s.stopReason === 'string' &&
    Array.isArray(s.reasons) &&
    s.connection !== null &&
    typeof s.connection === 'object' &&
    Array.isArray((s.connection as Record<string, unknown>).pairs) &&
    s.hidden !== null &&
    typeof s.hidden === 'object' &&
    typeof s.userAgent === 'string';
  return ok ? (raw as TestSummary) : null;
}
