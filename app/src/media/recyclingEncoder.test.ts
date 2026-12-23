// Lifecycle of the audio encoder with fake engines: recycling, crash and hang recovery, the final
// error, and stopping mid-encode or mid-load without leaving an engine alive.
import { describe, expect, it } from 'vitest';
import type { AudioJob } from './pipeline.ts';
import { EncoderFailedError, type EncoderEngine, EncoderStoppedError, RecyclingEncoder, type RecyclingOptions } from './recyclingEncoder.ts';

type Step = 'ok' | 'crash' | 'hang';

class FakeEngine implements EncoderEngine {
  terminated = false;
  private readonly farm: Farm;
  private readonly hangs: ((e: Error) => void)[] = [];
  constructor(farm: Farm) {
    this.farm = farm;
  }
  load(): Promise<void> {
    return this.farm.loadHangs ? this.hang<void>() : Promise.resolve();
  }
  encode({ input }: AudioJob): Promise<Uint8Array> {
    const step = this.farm.steps.shift() ?? 'ok';
    if (step === 'crash') return Promise.reject(new Error('memory access out of bounds'));
    if (step === 'hang') return this.hang<Uint8Array>();
    return Promise.resolve(new Uint8Array([input.length]));
  }
  terminate(): void {
    if (this.terminated) return;
    this.terminated = true;
    this.farm.maxLiveSeen = Math.max(this.farm.maxLiveSeen, this.farm.live + 1);
    for (const reject of this.hangs) reject(new Error('called FFmpeg.terminate()'));
  }
  private hang<T>(): Promise<T> {
    return new Promise<T>((_, reject) => this.hangs.push(reject));
  }
}

/** Creates engines and keeps count of the ones still alive. */
class Farm {
  readonly engines: FakeEngine[] = [];
  steps: Step[];
  loadHangs = false;
  maxLiveSeen = 0;
  constructor(steps: Step[] = []) {
    this.steps = steps;
  }
  get live(): number {
    return this.engines.filter((e) => !e.terminated).length;
  }
  readonly create = (): EncoderEngine => {
    const e = new FakeEngine(this);
    this.engines.push(e);
    this.maxLiveSeen = Math.max(this.maxLiveSeen, this.live);
    return e;
  };
}

const opts = (o: Partial<RecyclingOptions> = {}): RecyclingOptions => ({ recycleEvery: 60, encodeTimeoutMs: 5000, loadTimeoutMs: 5000, ...o });
const input = (): AudioJob => ({ input: new Uint8Array(4), rate: 48000, skip: 0, samples: 1024 });
const tick = (ms = 10) => new Promise((r) => setTimeout(r, ms));

describe('RecyclingEncoder', () => {
  it('replaces the engine with a fresh one every recycleEvery encodes, one alive at a time', async () => {
    const farm = new Farm();
    const enc = new RecyclingEncoder(farm.create, opts({ recycleEvery: 3 }));
    for (let i = 0; i < 7; i++) await enc.encode(input());
    expect(farm.engines).toHaveLength(3); // encodes 1-3, 4-6, 7
    expect(enc.recycles).toBe(2);
    expect(farm.engines.slice(0, 2).every((e) => e.terminated)).toBe(true);
    expect(farm.live).toBe(1);
    expect(farm.maxLiveSeen).toBe(1);
    expect(enc.loadTimes).toHaveLength(3);
    expect(enc.failures).toBe(0);
  });

  it('retries a crashed encode once on a fresh engine', async () => {
    const farm = new Farm(['crash', 'ok']);
    const enc = new RecyclingEncoder(farm.create, opts());
    await expect(enc.encode(input())).resolves.toEqual(new Uint8Array([4]));
    expect(enc.failures).toBe(1);
    expect(farm.engines).toHaveLength(2);
    expect(farm.engines[0].terminated).toBe(true);
    expect(farm.live).toBe(1);
  });

  it('treats a hung encode as failed: terminates the engine and retries on a fresh one', async () => {
    const farm = new Farm(['hang', 'ok']);
    const enc = new RecyclingEncoder(farm.create, opts({ encodeTimeoutMs: 30 }));
    await expect(enc.encode(input())).resolves.toEqual(new Uint8Array([4]));
    expect(enc.timeouts).toBe(1);
    expect(enc.failures).toBe(1);
    expect(farm.engines[0].terminated).toBe(true);
    expect(farm.live).toBe(1);
  });

  it('gives up with a clear error after two failures in a row, leaving no engine alive', async () => {
    const farm = new Farm(['hang', 'crash']);
    const enc = new RecyclingEncoder(farm.create, opts({ encodeTimeoutMs: 30 }));
    const err = await enc.encode(input()).catch((e: unknown) => e);
    expect(err).toBeInstanceOf(EncoderFailedError);
    expect((err as Error).message).toMatch(/failed twice in a row: An audio encode did not finish within 30 ms; then: memory access out of bounds/);
    expect(farm.live).toBe(0);
    // the next encode starts cleanly on a new engine
    await expect(enc.encode(input())).resolves.toBeDefined();
    expect(farm.live).toBe(1);
  });

  it('stopping during an encode rejects it without starting another engine', async () => {
    const farm = new Farm(['hang']);
    const enc = new RecyclingEncoder(farm.create, opts());
    const pending = enc.encode(input());
    await tick();
    enc.terminate();
    await expect(pending).rejects.toBeInstanceOf(EncoderStoppedError);
    await tick(50);
    expect(farm.engines).toHaveLength(1);
    expect(farm.live).toBe(0);
    expect(enc.failures).toBe(0);
    await expect(enc.encode(input())).rejects.toBeInstanceOf(EncoderStoppedError);
    expect(farm.engines).toHaveLength(1);
  });

  it('stopping during a load terminates the loading engine', async () => {
    const farm = new Farm();
    farm.loadHangs = true;
    const enc = new RecyclingEncoder(farm.create, opts());
    const loading = enc.load();
    await tick();
    enc.terminate();
    await expect(loading).rejects.toBeInstanceOf(EncoderStoppedError);
    expect(farm.engines).toHaveLength(1);
    expect(farm.live).toBe(0);
  });

  it('times out a load that never finishes', async () => {
    const farm = new Farm();
    farm.loadHangs = true;
    const enc = new RecyclingEncoder(farm.create, opts({ loadTimeoutMs: 30 }));
    await expect(enc.load()).rejects.toThrow(/Loading the audio encoder did not finish within 30 ms/);
    expect(farm.live).toBe(0);
  });
});
