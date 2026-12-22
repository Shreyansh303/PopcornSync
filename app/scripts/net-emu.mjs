// A pretend internet line between two Chrome pages on one computer, for link-check.mjs: UDP forwarders on
// 127.0.0.1 that every WebRTC packet passes through, with a speed, a delay, a queue, lost packets and
// Wi-Fi hiccups in each direction. It runs in a process of its own (it spins while packets wait: Node's
// timers are too coarse on Windows).
//
//   const line = await startLine({ mbps: 100, rttMs: 30, lossPct: 0.1 });
//   await line.attach(contextOrPage, 'a');  // before the page loads; and the other side as 'b'
//   line.set({ mbps: 20 });                 // changes it while it runs
//   await line.stats();                     // { a: { packets, lost, dropped, bytes }, b: ... }
//   line.close();
//
// Launch Chrome with EMU_CHROME_ARGS: only the 127.0.0.1 candidates are kept, so there is no way around
// the line. Chrome lists that address only to a page that may use a microphone (its fake one).
import { fork } from 'node:child_process';
import dgram from 'node:dgram';
import { fileURLToPath } from 'node:url';

export const EMU_CHROME_ARGS = ['--allow-loopback-in-peer-connection', '--disable-features=WebRtcHideLocalIpsWithMdns,CalculateNativeWinOcclusion,UseEcoQoSForBackgroundProcess',
  '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows', '--disable-renderer-backgrounding', '--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'];

/** Lines worth trying. `5g` is a phone's hotspot: fast, uneven, and it loses a packet in 500. */
export const LINES = {
  lan: { mbps: 400, rttMs: 2, lossPct: 0 },
  clean: { mbps: 100, rttMs: 30, lossPct: 0 },
  far: { mbps: 100, rttMs: 120, lossPct: 0 },
  'loss 0.05%': { mbps: 100, rttMs: 30, lossPct: 0.05 },
  'loss 0.3%': { mbps: 100, rttMs: 30, lossPct: 0.3 },
  'loss 1%': { mbps: 100, rttMs: 30, lossPct: 1 },
  'far, loss 0.1%': { mbps: 100, rttMs: 100, lossPct: 0.1 },
  wifi: { mbps: 100, rttMs: 20, lossPct: 0.05, hiccupEveryMs: 1000, hiccupMs: 70 },
  '5g': { mbps: 120, rttMs: 50, lossPct: 0.2, jitterMs: 30, queueMs: 200 },
  hotspot: { mbps: 150, rttMs: 40, lossPct: 0.03, jitterMs: 15, queueMs: 200 },
  '40 Mbps': { mbps: 40, rttMs: 30, lossPct: 0.05 },
};

export async function startLine(options) {
  const child = fork(fileURLToPath(import.meta.url), ['--line'], { stdio: ['ignore', 'inherit', 'inherit', 'ipc'] });
  let next = 0;
  const waiting = new Map();
  child.on('message', (m) => {
    waiting.get(m.id)?.(m.value);
    waiting.delete(m.id);
  });
  const ask = (msg) => new Promise((resolve) => {
    waiting.set(++next, resolve);
    child.send({ ...msg, id: next });
  });
  await ask({ k: 'set', options });
  return {
    set: (o) => ask({ k: 'set', options: o }),
    stats: () => ask({ k: 'stats' }),
    close: () => child.kill(),
    /** Every address the other side offers to this page becomes a forwarder of the line. */
    async attach(target, side) {
      await target.exposeFunction('__linePort', (port) => ask({ k: 'port', port, from: side }));
      await target.addInitScript(() => {
        const rewrite = async (line) => {
          const f = line.replace(/^a=/, '').split(' ');
          // candidate:<foundation> <component> udp <priority> <address> <port> typ host ...
          if (f[2]?.toLowerCase() !== 'udp' || f[4] !== '127.0.0.1' || f[7] !== 'host') return null;
          f[5] = String(await window.__linePort(Number(f[5])));
          return (line.startsWith('a=') ? 'a=' : '') + f.join(' ');
        };
        const P = RTCPeerConnection.prototype;
        const setRemote = P.setRemoteDescription;
        P.setRemoteDescription = async function (d) {
          const lines = [];
          for (const line of (d.sdp ?? '').split('\r\n')) {
            const out = line.startsWith('a=candidate:') ? await rewrite(line) : line;
            if (out !== null) lines.push(out);
          }
          return setRemote.call(this, { type: d.type, sdp: lines.join('\r\n') });
        };
        const add = P.addIceCandidate;
        P.addIceCandidate = async function (c) {
          if (!c?.candidate) return add.call(this, c);
          const line = await rewrite(c.candidate);
          if (line === null) return undefined;
          return add.call(this, { candidate: line, sdpMid: c.sdpMid, sdpMLineIndex: c.sdpMLineIndex, usernameFragment: c.usernameFragment });
        };
      });
    },
  };
}

// ---- the line's own process ----------------------------------------------------------------------

function run() {
  const o = { mbps: 100, rttMs: 30, lossPct: 0, queueMs: 100, jitterMs: 0, hiccupEveryMs: 0, hiccupMs: 0 };
  const now = () => performance.now();
  /** One direction. */
  const lane = () => ({ q: [], freeAt: 0, stallUntil: 0, nextHiccup: 0, extra: 0, extraTo: 0, extraAt: 0, last: 0, n: { packets: 0, lost: 0, dropped: 0, bytes: 0, maxQueueMs: 0 } });
  const lanes = { a: lane(), b: lane() };
  let spinning = false;

  const push = (side, bytes, send) => {
    const l = lanes[side];
    const t = now();
    l.n.packets++;
    if (Math.random() * 100 < o.lossPct) {
      l.n.lost++;
      return;
    }
    // Wi-Fi: every so often nothing leaves for a while, then all of it at once.
    if (o.hiccupEveryMs && t >= l.nextHiccup) {
      if (l.nextHiccup) l.stallUntil = t + o.hiccupMs * (0.5 + Math.random());
      l.nextHiccup = t + o.hiccupEveryMs * (0.5 + Math.random());
    }
    const start = Math.max(t, l.freeAt);
    if (start - t > o.queueMs) {
      l.n.dropped++;
      return;
    }
    l.n.maxQueueMs = Math.max(l.n.maxQueueMs, start - t);
    l.freeAt = start + ((bytes.length + 28) * 8) / (o.mbps * 1000);
    l.n.bytes += bytes.length;
    // Jitter: the delay drifts to a new place ten times a second. Packets stay in order.
    if (t >= l.extraAt) {
      l.extra = l.extraTo;
      l.extraTo = Math.random() * o.jitterMs;
      l.extraAt = t + 100;
    }
    const extra = l.extraTo + ((l.extra - l.extraTo) * (l.extraAt - t)) / 100;
    l.last = Math.max(l.last, Math.max(l.freeAt, l.stallUntil) + o.rttMs / 2 + extra);
    l.q.push({ at: l.last, bytes, send });
    if (!spinning) {
      spinning = true;
      setImmediate(spin);
    }
  };
  const spin = () => {
    const t = now();
    let left = 0;
    for (const l of Object.values(lanes)) {
      let i = 0;
      while (i < l.q.length && l.q[i].at <= t) l.q[i++].send();
      if (i) l.q.splice(0, i);
      left += l.q.length;
    }
    spinning = left > 0;
    if (spinning) setImmediate(spin);
  };

  const socket = () => {
    const s = dgram.createSocket('udp4');
    s.on('error', () => {});
    return new Promise((resolve) => s.bind(0, '127.0.0.1', () => {
      try {
        s.setRecvBufferSize(8 << 20);
        s.setSendBufferSize(8 << 20);
      } catch {
        // The system's own size, then.
      }
      resolve(s);
    }));
  };
  const other = { a: 'b', b: 'a' };
  /** A forwarder to `port` for what `from` sends; each sender behind it gets a socket of its own for the way back. */
  const forward = async (port, from) => {
    const front = await socket();
    const flows = new Map();
    front.on('message', async (bytes, r) => {
      let flow = flows.get(r.port);
      if (!flow) {
        flow = socket();
        flows.set(r.port, flow);
        const s = await flow;
        s.on('message', (back) => push(other[from], back, () => front.send(back, r.port, '127.0.0.1')));
      }
      const s = await flow;
      push(from, bytes, () => s.send(bytes, port, '127.0.0.1'));
    });
    return front.address().port;
  };
  const ports = new Map();
  process.on('message', async (m) => {
    let value = null;
    if (m.k === 'set') Object.assign(o, m.options);
    else if (m.k === 'stats') value = { a: lanes.a.n, b: lanes.b.n };
    else if (m.k === 'port') {
      const key = `${m.from}${m.port}`;
      if (!ports.has(key)) ports.set(key, forward(m.port, m.from));
      value = await ports.get(key);
    }
    process.send({ id: m.id, value });
  });
  process.on('disconnect', () => process.exit(0));
}

if (process.argv[2] === '--line' && process.send) run();
