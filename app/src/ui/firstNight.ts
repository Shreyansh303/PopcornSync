// Whether the two have watched anything here yet. Until then the lobby says that headphones help.
const KEY = 'popcornsync.watched';

export function firstNight(): boolean {
  try {
    return localStorage.getItem(KEY) === null;
  } catch {
    return true;
  }
}

export function watched(): void {
  try {
    localStorage.setItem(KEY, '1');
  } catch {
    // Blocked: it is said again next time.
  }
}
