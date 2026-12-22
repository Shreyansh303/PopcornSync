// Files the page needs again and again, fetched from the site once and then kept in memory. A movie
// night must not depend on the website still being there, or still having this version's files.

export interface KeptWorld {
  fetch(url: string): Promise<Response>;
  /** An address inside this page for the bytes. */
  address(blob: Blob): string;
}

const browser: KeptWorld = { fetch: (url) => fetch(url), address: (blob) => URL.createObjectURL(blob) };

export class KeptFiles {
  private readonly files = new Map<string, Promise<string>>();
  private readonly world: KeptWorld;

  constructor(world: KeptWorld = browser) {
    this.world = world;
  }

  /** The kept file's address inside the page. A download that failed is tried again at the next call. */
  get(url: string, type: string): Promise<string> {
    const had = this.files.get(url);
    if (had) return had;
    const got = this.download(url, type);
    this.files.set(url, got);
    got.catch(() => this.files.delete(url));
    return got;
  }

  private async download(url: string, type: string): Promise<string> {
    const res = await this.world.fetch(url);
    if (!res.ok) throw new Error(`A part of the player could not be loaded (${res.status}).`);
    return this.world.address(new Blob([await res.arrayBuffer()], { type }));
  }
}
