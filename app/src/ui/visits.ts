// Counts visits with Vercel Web Analytics, on the live site only. Its script reports the page's whole address,
// and an invite's has the room's key after the "#": beforeSend leaves nothing of the address but the page.
// It has to be in the queue before the script runs, which works through the queue before it sends anything.

/** The only address with Vercel's script behind it; the copy on GitHub Pages counts nobody. */
export const LIVE_HOST = 'popcorn-sync.vercel.app';

interface VisitEvent { type: string; url: string }

/** The page alone: no "?" and no "#". Null, so that nothing is sent, when that can't be told. */
export function pageOnly(event: VisitEvent): VisitEvent | null {
  try {
    const { origin, pathname } = new URL(event.url);
    return { ...event, url: origin + pathname };
  } catch {
    return null;
  }
}

type Queued = [name: string, value: unknown];
interface VisitWindow { va?: (...args: Queued) => void; vaq?: Queued[] }

export function countVisit(page: Document = document): void {
  if (page.location.hostname !== LIVE_HOST) return;
  const win = page.defaultView as unknown as VisitWindow;
  win.va ??= (...args) => { (win.vaq ??= []).push(args); };
  win.va('beforeSend', pageOnly);
  win.va('pageview', {});
  const script = page.createElement('script');
  script.async = true;
  script.src = '/_vercel/insights/script.js';
  // One visit is one visit: by itself it would count "Make a room" and Back again.
  script.dataset.disableAutoTrack = '1';
  page.head.append(script);
}
