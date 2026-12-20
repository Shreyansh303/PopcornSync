// Test double for one browser with several tabs: Web Locks shared by its tabs, sessionStorage per tab
// (a duplicated tab gets a copy, a reload keeps it), and a BroadcastChannel bus for the no-locks case.
//
//   const browser = new FakeBrowser(clock);
//   const tab = browser.openTab();                 // tab.tabs goes into RoomOptions.tabs
//   const again = browser.reload(tab);             // the old page goes (its locks are released), same storage
//   const copy = browser.duplicate(tab);           // a second live tab with a copy of the storage

import { realClock, type Clock } from './channel.ts';
import { BrowserTabs, type BroadcastLike, type LockManagerLike, type StorageLike, type Tabs } from './tabs.ts';

function abortError(): Error {
  return new DOMException('The lock request was aborted', 'AbortError');
}

interface Held {
  owner: object;
  token: object;
  stolen: (e: Error) => void;
}

export class FakeLocks {
  private readonly held = new Map<string, Held>();
  private readonly waiting = new Map<string, { owner: object; grant: () => void }[]>();

  manager(owner: object): LockManagerLike {
    return { request: (name, options, callback) => this.request(owner, name, options, callback) };
  }

  /** The names currently held. */
  heldNames(): string[] {
    return [...this.held.keys()];
  }

  /** A page went away: its locks are released and its waits dropped. */
  closeOwner(owner: object): void {
    for (const [name, h] of [...this.held]) {
      if (h.owner !== owner) continue;
      this.held.delete(name);
      this.next(name);
    }
    for (const [name, q] of this.waiting) this.waiting.set(name, q.filter((w) => w.owner !== owner));
  }

  private next(name: string): void {
    const w = this.waiting.get(name)?.shift();
    if (w) w.grant();
  }

  private request(
    owner: object,
    name: string,
    options: { ifAvailable?: boolean; steal?: boolean; signal?: AbortSignal },
    callback: (lock: unknown) => unknown,
  ): Promise<unknown> {
    return new Promise((resolve, reject) => {
      let settled = false;
      const settle = (fn: () => void) => {
        if (!settled) {
          settled = true;
          fn();
        }
      };
      const grant = () => {
        const token = {};
        this.held.set(name, { owner, token, stolen: (e) => settle(() => reject(e)) });
        const finish = () => {
          if (this.held.get(name)?.token !== token) return;
          this.held.delete(name);
          this.next(name);
        };
        let result: unknown;
        try {
          result = callback({ name });
        } catch (e) {
          finish();
          settle(() => reject(e));
          return;
        }
        Promise.resolve(result).then(
          (v) => {
            finish();
            settle(() => resolve(v));
          },
          (e: unknown) => {
            finish();
            settle(() => reject(e));
          },
        );
      };
      if (options.steal) {
        const h = this.held.get(name);
        if (h) {
          this.held.delete(name);
          h.stolen(abortError());
        }
        grant();
        return;
      }
      if (!this.held.has(name) && !this.waiting.get(name)?.length) {
        grant();
        return;
      }
      if (options.ifAvailable) {
        Promise.resolve(callback(null)).then(resolve, reject);
        return;
      }
      const w = { owner, grant };
      const q = this.waiting.get(name) ?? [];
      q.push(w);
      this.waiting.set(name, q);
      options.signal?.addEventListener('abort', () => {
        const list = this.waiting.get(name);
        if (list) this.waiting.set(name, list.filter((x) => x !== w));
        settle(() => reject(abortError()));
      });
    });
  }
}

export class FakeStorage implements StorageLike {
  readonly map: Map<string, string>;
  constructor(from?: Map<string, string>) {
    this.map = new Map(from);
  }
  getItem(key: string): string | null {
    return this.map.get(key) ?? null;
  }
  setItem(key: string, value: string): void {
    this.map.set(key, value);
  }
  removeItem(key: string): void {
    this.map.delete(key);
  }
}

/** BroadcastChannel between the tabs of one browser: delivered to every other open endpoint, asynchronously. */
export class FakeBroadcastBus {
  private readonly ends = new Set<{ fns: ((e: MessageEvent) => void)[] }>();
  endpoint(): BroadcastLike & { close(): void } {
    const end = { fns: [] as ((e: MessageEvent) => void)[] };
    this.ends.add(end);
    return {
      postMessage: (msg) => {
        for (const other of this.ends) {
          if (other === end) continue;
          queueMicrotask(() => {
            if (this.ends.has(other)) for (const fn of other.fns) fn({ data: msg } as MessageEvent);
          });
        }
      },
      addEventListener: (_type, fn) => end.fns.push(fn),
      close: () => this.ends.delete(end),
    };
  }
}

export interface FakeTab {
  tabs: Tabs;
  storage: FakeStorage;
  /** The page goes away (closed, or before a reload): its locks are released. */
  close(): void;
}

export class FakeBrowser {
  readonly locks = new FakeLocks();
  readonly bus = new FakeBroadcastBus();
  private readonly clock: Clock;
  private readonly withLocks: boolean;

  /** withLocks false: a browser without Web Locks (the BroadcastChannel fallback). */
  constructor(clock: Clock = realClock, withLocks = true) {
    this.clock = clock;
    this.withLocks = withLocks;
  }

  openTab(storage = new FakeStorage()): FakeTab {
    const owner = {};
    const end = this.withLocks ? null : this.bus.endpoint();
    const tabs = new BrowserTabs({ storage, locks: this.withLocks ? this.locks.manager(owner) : null, broadcast: end, clock: this.clock });
    return {
      tabs,
      storage,
      close: () => {
        this.locks.closeOwner(owner);
        end?.close();
      },
    };
  }

  /** The same tab after a reload: the old page is gone, sessionStorage stays. */
  reload(tab: FakeTab): FakeTab {
    tab.close();
    return this.openTab(tab.storage);
  }

  /** "Duplicate tab": a second live tab with a copy of this one's sessionStorage. */
  duplicate(tab: FakeTab): FakeTab {
    return this.openTab(new FakeStorage(tab.storage.map));
  }
}
