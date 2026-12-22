// A service worker for one thing: a tab closed in the middle of the movie cannot wait until its windows are
// deleted, and what it leaves (up to 1 GB) would stay until the site is opened again. Chrome keeps this
// alive a little longer than the tab. It has no 'fetch' handler: pages load exactly as without it.
// Quitting Chrome ends it too; then the sweep at the next app load does it, as before.
import { ViewerCache } from './cache.ts';
import { sessionOf } from './goodbye.ts';

interface Waiting extends Event {
  waitUntil(p: Promise<unknown>): void;
}
const sw = globalThis as unknown as { skipWaiting(): Promise<void>; addEventListener(type: string, fn: (e: Waiting & { data?: unknown }) => void): void };

sw.addEventListener('install', (e) => e.waitUntil(sw.skipWaiting()));
sw.addEventListener('message', (e) => {
  const session = sessionOf(e.data);
  if (session) e.waitUntil(ViewerCache.sweepAfter(session).catch(() => undefined));
});
