// The page's side of cleaner.ts.
import cleanerURL from './cleaner.ts?worker&url';
import { goodbye } from './goodbye.ts';

let registration: ServiceWorkerRegistration | null = null;

/** When a movie is about to be stored here. Without it (blocked, not there) the next app load cleans up, as ever. */
export async function prepareCleaner(): Promise<void> {
  try {
    registration = (await navigator.serviceWorker?.register(cleanerURL, { type: 'module' })) ?? null;
  } catch {
    registration = null;
  }
}

/** The page is going away (pagehide): the cleaner deletes this session's windows once it is gone. */
export function sayGoodbye(session: string): void {
  const worker = registration?.active ?? registration?.waiting ?? registration?.installing;
  worker?.postMessage(goodbye(session));
}
