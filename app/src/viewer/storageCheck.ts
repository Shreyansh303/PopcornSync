// What this app keeps in the browser's storage, for the "nothing left behind" check (T9) and the dev UI.
import { CHAT_DB_PREFIX } from '../chat/store.ts';
import { type DirLike, listTree, movieRoots } from './opfs.ts';

export interface StorageReport {
  /** Every path in this origin's OPFS (the app is the only user of it). */
  opfs: string[] | null;
  /** IndexedDB databases of this origin (chat history only; never movie data). */
  indexedDB: string[] | null;
  /** Cache Storage caches of this origin (the app uses none). */
  cacheStorage: string[] | null;
  localStorage: string[];
  /** Per-tab identity (the client id and the seat, see net/tabs.ts); no movie data. Cleared when the tab closes. */
  sessionStorage: string[];
  /** Movie data left: OPFS entries, IndexedDB databases and caches. 0 means nothing is left behind. */
  movieDataEntries: number;
}

const keys = (s: Storage | undefined): string[] => {
  if (!s) return [];
  const out: string[] = [];
  try {
    for (let i = 0; i < s.length; i++) out.push(s.key(i)!);
  } catch {
    // blocked storage
  }
  return out.sort();
};

export async function listAppStorage(root?: DirLike | null): Promise<StorageReport> {
  const dirs = root === null ? [] : root ? [root] : await movieRoots();
  const g = globalThis as { indexedDB?: IDBFactory; caches?: CacheStorage; localStorage?: Storage; sessionStorage?: Storage };
  const opfs = dirs.length ? await Promise.all(dirs.map((d) => listTree(d))).then((l) => l.flat(), () => null) : null;
  let indexedDB: string[] | null = null;
  try {
    indexedDB = g.indexedDB?.databases ? (await g.indexedDB.databases()).map((d) => d.name ?? '(unnamed)') : null;
  } catch {
    indexedDB = null;
  }
  let cacheStorage: string[] | null = null;
  try {
    cacheStorage = g.caches ? await g.caches.keys() : null;
  } catch {
    cacheStorage = null;
  }
  const report: StorageReport = {
    opfs,
    indexedDB,
    cacheStorage,
    localStorage: keys(g.localStorage),
    sessionStorage: keys(g.sessionStorage),
    movieDataEntries: 0,
  };
  report.movieDataEntries = (opfs?.length ?? 0) + (indexedDB?.filter((n) => !n.startsWith(CHAT_DB_PREFIX)).length ?? 0) + (cacheStorage?.length ?? 0);
  return report;
}
