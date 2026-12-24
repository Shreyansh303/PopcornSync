// This laptop's own key pair, by which rooms know it again. The private key cannot be read, not even by this page: the browser
// only signs with it. One per browser profile, kept in IndexedDB (localStorage cannot hold it).

export interface LaptopKey {
  /** A hash of the public key: 22 characters, 128 bits. */
  id: string;
  publicKey: Uint8Array<ArrayBuffer>;
  sign(data: Uint8Array<ArrayBuffer>): Promise<Uint8Array<ArrayBuffer>>;
  /** It is still there on the next visit. */
  kept: boolean;
}

const CURVE = { name: 'ECDSA', namedCurve: 'P-256' } as const;
const SIGN = { name: 'ECDSA', hash: 'SHA-256' } as const;
export const LAPTOP_DB = 'popcornsync-laptop';
const STORE = 'keys';

export const isLaptop = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_-]{22}$/.test(s);

export function toBase64Url(bytes: Uint8Array): string {
  return btoa(String.fromCharCode(...bytes)).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function fromBase64Url(s: string): Uint8Array<ArrayBuffer> {
  return Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0));
}

async function idOf(publicKey: Uint8Array<ArrayBuffer>): Promise<string> {
  return toBase64Url(new Uint8Array(await crypto.subtle.digest('SHA-256', publicKey)).subarray(0, 16));
}

/** The id of the laptop that signed this, or null. */
export async function verifyLaptop(publicKey: Uint8Array<ArrayBuffer>, sig: Uint8Array<ArrayBuffer>, data: Uint8Array<ArrayBuffer>): Promise<string | null> {
  try {
    const key = await crypto.subtle.importKey('raw', publicKey, CURVE, false, ['verify']);
    return (await crypto.subtle.verify(SIGN, key, sig, data)) ? await idOf(publicKey) : null;
  } catch {
    return null; // not a key
  }
}

export async function laptopKey(pair: CryptoKeyPair, kept: boolean): Promise<LaptopKey> {
  const publicKey = new Uint8Array(await crypto.subtle.exportKey('raw', pair.publicKey));
  return {
    id: await idOf(publicKey),
    publicKey,
    sign: async (data) => new Uint8Array(await crypto.subtle.sign(SIGN, pair.privateKey, data)),
    kept,
  };
}

/** false: the private key cannot be taken out. */
export const newPair = (): Promise<CryptoKeyPair> => crypto.subtle.generateKey(CURVE, false, ['sign', 'verify']);

const done = <T>(r: IDBRequest<T>): Promise<T> =>
  new Promise((resolve, reject) => {
    r.onsuccess = () => resolve(r.result);
    r.onerror = () => reject(r.error);
  });

const isPair = (x: unknown): x is CryptoKeyPair => {
  const p = x as Partial<CryptoKeyPair> | undefined;
  return p?.privateKey instanceof CryptoKey && p.publicKey instanceof CryptoKey;
};

/** This browser's key, made on the first visit. Without storage: one for as long as the page is open. */
export async function openLaptopKey(): Promise<LaptopKey> {
  let db: IDBDatabase | null = null;
  try {
    const opening = indexedDB.open(LAPTOP_DB, 1);
    opening.onupgradeneeded = () => opening.result.createObjectStore(STORE);
    db = await done(opening);
    const saved: unknown = await done(db.transaction(STORE).objectStore(STORE).get('own'));
    if (isPair(saved)) return await laptopKey(saved, true);
    const made = await newPair();
    // Another tab may have made one meanwhile: the first one stays.
    const store = db.transaction(STORE, 'readwrite').objectStore(STORE);
    const first: unknown = await done(store.get('own'));
    if (isPair(first)) return await laptopKey(first, true);
    await done(store.put(made, 'own'));
    return await laptopKey(made, true);
  } catch {
    return laptopKey(await newPair(), false);
  } finally {
    db?.close();
  }
}
