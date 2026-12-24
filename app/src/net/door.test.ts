import { describe, expect, it } from 'vitest';
import { Door, type Certificates, type Visitor } from './door.ts';
import { FakeClock } from './fakeClock.ts';
import { FakeSignalingHub } from './fakeSignaling.ts';
import { fromBase64Url, isLaptop, laptopKey, newPair, openLaptopKey, toBase64Url, verifyLaptop, type LaptopKey } from './laptop.ts';
import { encodeControl, parseControl, type DoorMsg, type Role, type WithoutV } from './protocol.ts';
import type { ChannelLike } from './channel.ts';
import { Link } from './link.ts';
import { joinRoom } from './room.ts';
import { fingerprints } from './trysteroSignaling.ts';

const own = async (): Promise<LaptopKey> => laptopKey(await newPair(), true);
/** Signing and checking run outside the fake clock. */
const breathe = () => new Promise((r) => setTimeout(r, 1));

function world(hubOpts: ConstructorParameters<typeof FakeSignalingHub>[0] = {}) {
  const clock = new FakeClock();
  const hub = new FakeSignalingHub({ clock, latencyMs: 5, ...hubOpts });
  const join = (name: string, role: Role, key: LaptopKey | null, known: string[] = [], clientId?: string) => {
    const room = joinRoom('r', 'pass phrase pass', name, {
      role, signaling: hub.factory, clock, relayUrls: ['wss://relay.example'], clientId, tabs: null,
      ...(key ? { door: { key: Promise.resolve(key), known } } : {}),
    });
    const heard: unknown[] = [];
    const learned: string[] = [];
    room.events.on('peer-connected', (p) => heard.push(p.name));
    room.events.on('laptop-known', (l) => learned.push(l.laptop));
    return { room, heard, learned };
  };
  const run = async (ms: number) => {
    for (let t = 0; t < ms; t += 25) {
      clock.advance(25);
      if (t < 600) await breathe(); // the time to sign and check
      else await clock.run(0.001);
    }
  };
  return { clock, hub, join, run };
}

describe('laptop key', () => {
  it('signs, and is known by a hash of its public key', async () => {
    const [a, b] = await Promise.all([own(), own()]);
    const data = new Uint8Array([1, 2, 3]);
    const sig = await a.sign(data);
    expect(isLaptop(a.id)).toBe(true);
    expect(await verifyLaptop(a.publicKey, sig, data)).toBe(a.id);
    expect(await verifyLaptop(b.publicKey, sig, data)).toBeNull();
    expect(await verifyLaptop(a.publicKey, sig, new Uint8Array([1, 2, 4]))).toBeNull();
    expect(await verifyLaptop(new Uint8Array(65), sig, data)).toBeNull();
    expect([...fromBase64Url(toBase64Url(a.publicKey))]).toEqual([...a.publicKey]);
  });

  it('cannot be read out, and without storage there still is one', async () => {
    const pair = await newPair();
    expect(pair.privateKey.extractable).toBe(false);
    await expect(crypto.subtle.exportKey('pkcs8', pair.privateKey)).rejects.toThrow();
    expect((await openLaptopKey()).kept).toBe(false); // Node has no IndexedDB
  });

  it('takes every certificate of a description, each once', () => {
    expect(fingerprints('v=0\r\na=fingerprint:sha-256 AB:CD\r\nm=x\r\na=fingerprint:sha-256 AB:CD\r\na=fingerprint:sha-1 01\r\n')).toBe('sha-1 01,sha-256 ab:cd');
    expect(fingerprints('')).toBe('');
  });
});

/** Two doors with a wire between; `between` may change or drop what goes from one to the other. */
async function doors(between: (from: 'a' | 'b', m: WithoutV<DoorMsg>) => WithoutV<DoorMsg> | null = (_f, m) => m, certs: { a: Certificates; b: Certificates } = { a: { own: 'A', theirs: 'B' }, b: { own: 'B', theirs: 'A' } }) {
  const keys = { a: await own(), b: await own() };
  const seen: { a?: Visitor; b?: Visitor } = {};
  const failed: { a?: string; b?: string } = {};
  const make = (who: 'a' | 'b'): Door => new Door({
    key: Promise.resolve(keys[who]), certificates: certs[who], room: 'r',
    self: { client: (who + '0').repeat(8), name: who === 'a' ? 'Ann' : 'Bo', role: who === 'a' ? 'host' : 'viewer' },
    send: (m) => {
      const out = between(who, m);
      const r = out && parseControl(encodeControl(out));
      if (r && r.kind === 'core' && r.msg.t === 'door') both[who === 'a' ? 'b' : 'a'].onMessage(r.msg);
    },
    onVisitor: (v) => (seen[who] = v),
    onAnswer: () => undefined,
    onFailed: (reason) => (failed[who] = reason),
  });
  const both = {} as { a: Door; b: Door };
  both.a = make('a');
  both.b = make('b');
  both.a.knock();
  for (let i = 0; i < 20; i++) await breathe();
  return { keys, seen, failed, both };
}

describe('door', () => {
  it('shows each side the other laptop, and both the same number', async () => {
    const { keys, seen, both } = await doors();
    expect(seen.a).toMatchObject({ laptop: keys.b.id, name: 'Bo', role: 'viewer' });
    expect(seen.b).toMatchObject({ laptop: keys.a.id, name: 'Ann', role: 'host' });
    expect(seen.a!.number).toMatch(/^[1-9]\d\d$/);
    expect(seen.a!.number).toBe(seen.b!.number);
    both.a.answer('yes');
    await breathe();
    expect([both.a.passed, both.b.passed]).toEqual([false, false]);
    both.b.answer('yes');
    await breathe();
    expect([both.a.passed, both.b.passed]).toEqual([true, true]);
  });

  it('does not take a signature made for another connection', async () => {
    // Someone in the middle hands everything on: each side is really linked to them.
    const { seen, failed } = await doors(undefined, { a: { own: 'A', theirs: 'M1' }, b: { own: 'B', theirs: 'M2' } });
    expect(seen).toEqual({});
    expect(failed).toEqual({ a: 'the signature does not fit', b: 'the signature does not fit' });
  });

  it('does not take a name, a key or a number changed after the commit', async () => {
    for (const change of [{ name: 'Robert' }, { nonce: 'A'.repeat(22) }, { key: 'B'.repeat(87) }, { role: 'host' as const }]) {
      const { seen, failed } = await doors((from, m) => (from === 'b' && m.k === 'open' ? { ...m, ...change } : m));
      expect(seen.a).toBeUndefined();
      expect(failed.a).toBe('shows something else than announced');
    }
  });

  it('does not take its own words sent back', async () => {
    const key = await own();
    let failed = '';
    let seen = false;
    const door: Door = new Door({
      key: Promise.resolve(key), certificates: { own: 'A', theirs: 'A' }, room: 'r', self: { client: 'a'.repeat(16), name: 'Ann', role: 'host' },
      send: (m) => door.onMessage({ v: 1, ...m } as DoorMsg), onVisitor: () => (seen = true), onAnswer: () => undefined, onFailed: (r) => (failed = r),
    });
    door.knock();
    for (let i = 0; i < 10; i++) await breathe();
    expect(seen).toBe(false);
    expect(failed).not.toBe('');
  });
});

/** A channel by hand: what is sent is kept, and it opens when told to. */
class HandChannel extends EventTarget {
  readyState: 'connecting' | 'open' | 'closed' = 'connecting';
  bufferedAmount = 0;
  bufferedAmountLowThreshold = 0;
  binaryType = 'arraybuffer';
  sent: string[] = [];
  send(d: string) {
    if (this.readyState !== 'open') throw new Error('InvalidStateError');
    this.sent.push(d);
  }
  close() {
    this.readyState = 'closed';
  }
  hear(d: string) {
    this.dispatchEvent(new MessageEvent('message', { data: d }));
  }
}

it('answers a knock that comes before the channel says it is open', async () => {
  const control = new HandChannel();
  const link = new Link({
    control: control as unknown as ChannelLike, bulk: new HandChannel() as unknown as ChannelLike, clock: new FakeClock(),
    self: { client: 'b'.repeat(16), name: 'Bo', role: 'viewer' }, door: { key: own(), certificates: { own: 'B', theirs: 'A' }, room: 'r' },
  });
  control.hear(encodeControl({ t: 'door', k: 'commit', commit: 'a'.repeat(64) }));
  for (let i = 0; i < 5; i++) await breathe();
  control.readyState = 'open';
  control.dispatchEvent(new Event('open'));
  for (let i = 0; i < 5; i++) await breathe();
  expect(control.sent.map((d) => (JSON.parse(d) as { k?: string }).k)).toEqual(['commit', 'open']);
  link.close('done');
});

describe('room with a door', () => {
  it('asks once for a new laptop, and says nothing before the yes', async () => {
    const w = world();
    const [ka, kb] = await Promise.all([own(), own()]);
    const ann = w.join('Ann', 'host', ka);
    const bo = w.join('Bo', 'viewer', kb);
    await w.run(1500);
    const asked = ann.room.door!;
    expect(asked).toMatchObject({ side: 'in', name: 'Bo', laptop: kb.id });
    expect(bo.room.door).toMatchObject({ side: 'out', name: 'Ann', number: asked.number });
    // Nobody gives up or rejoins while Ann is away from the laptop.
    await w.run(90_000);
    expect(ann.room.door).toEqual(asked);
    expect([ann.room.linked, bo.room.linked, ann.room.stats().peer, ann.room.stats().attempt]).toEqual([false, false, null, 1]);
    expect(ann.room.send({ t: 'chat' })).toBe(false);
    ann.room.answerDoor(asked.laptop, true);
    await w.run(500);
    expect([ann.room.linked, bo.room.linked, ann.room.door, bo.room.door]).toEqual([true, true, null, null]);
    expect([ann.learned, bo.learned]).toEqual([[kb.id], [ka.id]]);

    // The next evening nobody is asked, in either order.
    await Promise.all([ann.room.leave(), bo.room.leave(), w.run(1500)]);
    const bo2 = w.join('Bo', 'viewer', kb, bo.learned);
    await w.run(200);
    const ann2 = w.join('Ann', 'host', ka, ann.learned);
    await w.run(1500);
    expect([ann2.heard, bo2.heard, ann2.learned, bo2.learned]).toEqual([['Bo'], ['Ann'], [], []]);
  }, 30_000);

  it('after a no the door is shut on their side, and this side waits on', async () => {
    const w = world();
    const [ka, kb] = await Promise.all([own(), own()]);
    const ann = w.join('Ann', 'host', ka);
    for (let i = 0; i < 4; i++) {
      const bo = w.join('Bo', 'viewer', kb);
      await w.run(1500);
      // The fourth time it is said for Ann.
      if (i < 3) ann.room.answerDoor(kb.id, false);
      else expect(ann.room.door).toBeNull();
      await w.run(1500);
      expect(bo.room.phase).toBe('shut');
      expect(bo.room.door).toMatchObject({ side: 'shut', name: 'Ann' });
      expect([ann.room.phase, ann.room.door, ann.heard]).toEqual(['waiting', null, []]);
    }
  }, 30_000);

  it('a laptop that takes the name and the client id of someone who is there gets nowhere', async () => {
    const w = world();
    const [ka, kb, kc] = await Promise.all([own(), own(), own()]);
    const ann = w.join('Ann', 'host', ka, [kb.id]);
    const bo = w.join('Bo', 'viewer', kb, [ka.id], 'b0'.repeat(8));
    await w.run(1500);
    expect(ann.room.linked).toBe(true);
    const cy = w.join('Bo', 'viewer', kc, [ka.id], 'b0'.repeat(8));
    await w.run(12_000);
    expect(cy.room.linked).toBe(false);
    expect([ann.room.linked, bo.room.linked, ann.heard, bo.heard]).toEqual([true, true, ['Bo'], ['Ann']]);
  }, 30_000);

  it('and is asked about when they are gone, without taking the seat', async () => {
    const w = world();
    const [ka, kb, kc] = await Promise.all([own(), own(), own()]);
    const ann = w.join('Ann', 'host', ka, [kb.id]);
    const bo = w.join('Bo', 'viewer', kb, [ka.id], 'b0'.repeat(8));
    await w.run(1500);
    w.hub.vanish((bo.room as unknown as { signaling: Parameters<typeof w.hub.vanish>[0] }).signaling);
    void bo.room.leave();
    await w.run(8000);
    const cy = w.join('Bo', 'viewer', kc, [ka.id], 'b0'.repeat(8));
    await w.run(3000);
    expect(ann.room.door).toMatchObject({ side: 'in', laptop: kc.id, name: 'Bo' });
    // Bo is back before Ann has said anything.
    const back = w.join('Bo', 'viewer', kb, [ka.id]);
    await w.run(20_000);
    expect([ann.room.link?.peer?.laptop, back.room.linked, cy.room.linked, ann.room.door]).toEqual([kb.id, true, false, null]);
  }, 30_000);

  it('a stranger cannot pose as the one who made the room to someone whose link says who that is', async () => {
    const w = world();
    const [ka, kb, kc] = await Promise.all([own(), own(), own()]);
    const cy = w.join('Ann', 'host', kc);
    const bo = w.join('Bo', 'viewer', kb, [ka.id]);
    await w.run(1500);
    cy.room.answerDoor(kb.id, true);
    await w.run(1500);
    expect(bo.room.door).toMatchObject({ side: 'in', laptop: kc.id });
    expect([bo.room.linked, bo.heard]).toEqual([false, []]);
    // Their no does not shut Bo's own door.
    bo.room.answerDoor(kc.id, false);
    await w.run(1500);
    expect(bo.room.phase).toBe('waiting');
  }, 30_000);

  it('someone in the middle who hands everything on links nobody', async () => {
    const w = world({ certificates: (mine) => ({ own: mine, theirs: 'the middle' }) });
    const [ka, kb] = await Promise.all([own(), own()]);
    const ann = w.join('Ann', 'host', ka, [kb.id]);
    const bo = w.join('Bo', 'viewer', kb, [ka.id]);
    await w.run(5000);
    expect([ann.room.linked, bo.room.linked, ann.room.door]).toEqual([false, false, null]);
  }, 30_000);

  it('a page from before there was a door stays out, and is told apart', async () => {
    const w = world();
    const ann = w.join('Ann', 'host', await own());
    const errors: string[] = [];
    ann.room.events.on('error', (e) => errors.push(e.code));
    const old = w.join('Bo', 'viewer', null);
    await w.run(3000);
    expect([ann.room.linked, old.room.linked, ann.room.door]).toEqual([false, false, null]);
    expect(errors).toEqual(['version-mismatch']);
  }, 30_000);
});
