// Who is on the other side, before anything else is said (link.ts runs this ahead of hello). A room's link
// can get into other hands, and a name can be anything, so a laptop is known by its key pair (laptop.ts):
//
//   commit   each side fixes what it is going to show: a hash of its public key, name and a random number
//   open     once it has the other's commit, it shows them, with a signature
//
// The signature covers both commits and the certificates of this very connection. Someone in the middle,
// linked to each of the two and passing their messages on, has other certificates: the signature does not fit.
//
// Someone in the middle with a key of their own is a laptop like any other, only with a borrowed name. That is what
// the number is for: both sides work it out from everything shown, and the commits keep anyone from choosing
// theirs to match after seeing the other's. The two people compare it by phone, or in person.
//
// Then each side says 'yes', 'no', or 'wait' (someone is being asked). Hello follows once both said yes.

import { fromBase64Url, toBase64Url, type LaptopKey, verifyLaptop } from './laptop.ts';
import { sha256Hex, type DoorMsg, type Role, type WithoutV } from './protocol.ts';

export interface Visitor {
  /** The laptop's id: a hash of its public key, which it proved to have. */
  laptop: string;
  client: string;
  name: string;
  role: Role;
  /** Three figures, the same on both sides. */
  number: string;
}

/** The certificates of this connection, as each side knows them. */
export interface Certificates {
  own: string;
  theirs: string;
}

export interface DoorOptions {
  key: Promise<LaptopKey>;
  /** Null when the connection does not say (never with a real one): nobody gets in then. */
  certificates: Certificates | null;
  room: string;
  self: { client: string; name: string; role: Role };
  send(msg: WithoutV<DoorMsg>): void;
  /** They have proved who they are. Answer with answer(). */
  onVisitor(visitor: Visitor): void;
  /** What they say about this side, once they are known here. */
  onAnswer(answer: 'yes' | 'no' | 'wait'): void;
  onFailed(reason: string): void;
}

type Shown = Omit<Extract<DoorMsg, { k: 'open' }>, 'v' | 't' | 'k' | 'sig'>;

const text = new TextEncoder();
const hashOf = (what: string, x: unknown) => sha256Hex(text.encode(`popcornsync-door-${what}\0${JSON.stringify(x)}`));
const canonical = (s: Shown) => [s.key, s.nonce, s.client, s.name, s.role];
const commitTo = (s: Shown) => hashOf('commit', canonical(s));
const signed = (room: string, signer: string, other: string, signerCert: string, otherCert: string) =>
  text.encode(`popcornsync-door-sign\0${JSON.stringify([room, signer, other, signerCert, otherCert])}`);

/** 100 to 999: always three figures, so that nobody wonders about a zero in front. */
async function numberOf(room: string, a: Shown, b: Shown): Promise<string> {
  const both = [canonical(a), canonical(b)].map((x) => JSON.stringify(x)).sort();
  const hash = await hashOf('number', [room, ...both]);
  return String(100 + (parseInt(hash.slice(0, 12), 16) % 900));
}

export class Door {
  visitor: Visitor | null = null;
  /** This side said yes; they did. */
  private mine = false;
  private theirs = false;
  private own: Promise<{ key: LaptopKey; shown: Shown; commit: string }>;
  private theirCommit: string | null = null;
  private opened = false;
  private closed = false;
  /** Messages are taken one after the other: checking one takes a moment. */
  private queue: Promise<void> = Promise.resolve();
  private readonly o: DoorOptions;

  constructor(o: DoorOptions) {
    this.o = o;
    this.own = o.key.then(async (key) => {
      const nonce = toBase64Url(crypto.getRandomValues(new Uint8Array(16)));
      const shown: Shown = { key: toBase64Url(key.publicKey), nonce, client: o.self.client, name: o.self.name, role: o.self.role };
      return { key, shown, commit: await commitTo(shown) };
    });
    this.own.catch(() => this.fail('no key'));
  }

  get passed(): boolean {
    return this.mine && this.theirs;
  }

  close(): void {
    this.closed = true;
  }

  /** Until they answer: messages sent before the other side has its channel are lost. */
  knock(): void {
    if (this.theirCommit === null) this.sayCommit();
  }

  private sayCommit(): void {
    void this.own.then(({ commit }) => !this.closed && this.o.send({ t: 'door', k: 'commit', commit }), () => undefined);
  }

  answer(answer: 'yes' | 'no' | 'wait'): void {
    if (this.closed || !this.visitor) return;
    if (answer === 'yes') this.mine = true;
    this.o.send({ t: 'door', k: answer });
  }

  onMessage(msg: DoorMsg): void {
    this.queue = this.queue.then(() => this.take(msg)).catch(() => this.fail('could not be checked'));
  }

  /** Runs once everything heard so far has been checked. */
  after(fn: () => void): void {
    this.queue = this.queue.then(() => (this.closed ? undefined : fn()));
  }

  private async take(msg: DoorMsg): Promise<void> {
    if (this.closed) return;
    if (msg.k === 'commit') return this.onCommit(msg.commit);
    if (msg.k === 'open') return this.onOpen(msg);
    if (!this.visitor) return this.fail('answered before showing who they are');
    if (msg.k === 'yes') this.theirs = true;
    this.o.onAnswer(msg.k);
  }

  private async onCommit(commit: string): Promise<void> {
    if (this.theirCommit !== null) return; // said again, before they heard from here; only the first counts
    this.theirCommit = commit;
    const { key, shown, commit: own } = await this.own;
    const c = this.o.certificates;
    if (!c) return this.fail('the connection shows no certificate');
    const sig = toBase64Url(await key.sign(signed(this.o.room, own, commit, c.own, c.theirs)));
    if (this.closed) return;
    this.o.send({ t: 'door', k: 'commit', commit: own });
    this.o.send({ t: 'door', k: 'open', ...shown, sig });
  }

  private async onOpen(msg: Extract<DoorMsg, { k: 'open' }>): Promise<void> {
    if (this.opened) return;
    this.opened = true;
    const { sig, ...rest } = msg;
    const shown: Shown = { key: rest.key, nonce: rest.nonce, client: rest.client, name: rest.name, role: rest.role };
    const { shown: ownShown, commit: own } = await this.own;
    const c = this.o.certificates;
    const commit = this.theirCommit;
    if (!c || commit === null || commit === own || (await commitTo(shown)) !== commit) return this.fail('shows something else than announced');
    // Their own certificate is what this side sees as theirs.
    const laptop = await verifyLaptop(fromBase64Url(shown.key), fromBase64Url(sig), signed(this.o.room, commit, own, c.theirs, c.own));
    if (!laptop) return this.fail('the signature does not fit');
    const number = await numberOf(this.o.room, ownShown, shown);
    if (this.closed) return;
    this.visitor = { laptop, client: shown.client, name: shown.name, role: shown.role, number };
    this.o.onVisitor(this.visitor);
  }

  private fail(reason: string): void {
    if (this.closed) return;
    this.closed = true;
    this.o.onFailed(reason);
  }
}
