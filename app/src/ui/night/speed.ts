// The connection test: the viewer asks the host for the movie's first windows for about ten seconds
// and takes the rate they arrive at. It goes through the same paced, bounded send queue as playback
// (voice keeps its priority there), and what it asks for is what the host's player has just produced.
import type { Room } from '../../net/room.ts';
import { RemoteProvider } from '../../viewer/remoteProvider.ts';

export const TEST_MS = 10_000;
/** Enough to tell a fast link; asking for more would only keep the host producing. */
const MAX_BYTES = 200e6;
/** The link ramps up, and its rate meter looks back two seconds: earlier samples are left out. */
const SETTLE_MS = 3000;

/** Bytes per second from the host, or null when it could not be measured (or was aborted). */
export async function measureSpeed(room: Room, signal: AbortSignal): Promise<number | null> {
  const remote = new RemoteProvider(room, { maxOutstanding: 2 });
  const stop = new AbortController();
  const abort = () => stop.abort();
  signal.addEventListener('abort', abort);
  const samples: number[] = [];
  let bytes = 0;
  let next = 0;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let sampler: ReturnType<typeof setInterval> | undefined;
  const closed = new Promise<void>((done) => stop.signal.addEventListener('abort', () => done()));
  try {
    const header = await Promise.race([remote.header(), closed.then(() => null)]);
    if (!header || signal.aborted) return null;
    const t0 = performance.now();
    timer = setTimeout(abort, TEST_MS);
    sampler = setInterval(() => {
      const bps = room.stats().link?.recvBps;
      if (performance.now() - t0 >= SETTLE_MS && bps) samples.push(bps);
    }, 500);
    let last = t0;
    const worker = async () => {
      while (!stop.signal.aborted && next < header.header.windows.length && bytes < MAX_BYTES) {
        const f = await remote.fetch(next++, { signal: stop.signal });
        bytes += f.bytes.length;
        last = performance.now();
      }
    };
    await Promise.all([worker(), worker()]).catch(() => {});
    if (signal.aborted) return null;
    if (samples.length) return samples.reduce((a, b) => a + b, 0) / samples.length;
    return bytes > 0 ? (bytes * 1000) / Math.max(50, last - t0) : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
    clearInterval(sampler);
    signal.removeEventListener('abort', abort);
    remote.close();
  }
}
