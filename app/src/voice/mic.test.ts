import { describe, expect, it } from 'vitest';
import { realTick } from '../net/fakeClock.ts';
import { FakeMicDevices, FakePermission } from './fakeMedia.ts';
import type { MicState } from './messages.ts';
import { systemEchoWorks } from './browser.ts';
import { MAX_QUICK_ENDS, MIC_KEY, Microphone, micConstraints, QUICK_END_MS, type KeyStore } from './mic.ts';

const settle = async () => {
  for (let i = 0; i < 10; i++) await realTick();
};

function memStore(init: Record<string, string> = {}): KeyStore & { data: Record<string, string> } {
  const data = { ...init };
  return { data, get: (k) => data[k] ?? null, set: (k, v) => (v === null ? delete data[k] : (data[k] = v)) as unknown as void };
}

function mic(devices = new FakeMicDevices(), opts: { store?: KeyStore; permission?: FakePermission } = {}) {
  const m = new Microphone(devices, { store: opts.store ?? null, permission: opts.permission?.watch ?? null });
  const states: MicState[] = [];
  m.events.on('state', (s) => states.push(s));
  return { m, devices, states };
}

describe('a track that ends right after it starts (Chrome on a Mac, echo cancellation "all")', () => {
  it('on a Mac "all" is not asked for', () => {
    expect(systemEchoWorks({ platform: 'MacIntel' })).toBe(false);
    expect(systemEchoWorks({ platform: 'MacIntel', userAgentData: { platform: 'macOS' } })).toBe(false);
    expect(systemEchoWorks({ platform: 'Win32', userAgentData: { platform: 'Windows' } })).toBe(true);
    expect([micConstraints(null).echoCancellation, micConstraints(null, false).echoCancellation]).toEqual(['all', true]);
  });

  it('it asks again without "all", once, and stays on', async () => {
    const devices = new FakeMicDevices();
    const m = new Microphone(devices, { now: () => 0 });
    await m.start();
    devices.tracks[0]!.end();
    await settle();
    expect(devices.calls.map((c) => c.echoCancellation)).toEqual(['all', true]);
    expect([m.state, m.echoMode]).toEqual(['on', 'true']);
  });

  it('it gives up after a few instead of going on for ever; Try again starts over', async () => {
    const devices = new FakeMicDevices();
    let broken = true;
    const real = devices.getUserMedia.bind(devices);
    devices.getUserMedia = async (c) => {
      const s = await real(c);
      const t = devices.tracks.at(-1)!;
      if (broken) setTimeout(() => t.end(), 0);
      return s;
    };
    const m = new Microphone(devices, { now: () => 0 });
    await m.start();
    for (let i = 0; i < 20; i++) await new Promise((r) => setTimeout(r, 5));
    expect(devices.calls.length).toBe(1 + MAX_QUICK_ENDS);
    expect([m.state, m.track]).toEqual(['error', null]);
    broken = false;
    await m.retry();
    expect(m.state).toBe('on');
  });

  it('one that ran for a while and ends is asked for again as before', async () => {
    const devices = new FakeMicDevices();
    let now = 0;
    const m = new Microphone(devices, { now: () => now });
    await m.start();
    for (let i = 0; i < 10; i++) {
      now += QUICK_END_MS;
      devices.live()[0]!.end();
      await settle();
    }
    expect(m.state).toBe('on');
    expect(devices.calls.every((c) => c.echoCancellation === 'all')).toBe(true);
  });
});

describe('Microphone', () => {
  it('asks with echo cancellation, noise suppression and auto gain on', async () => {
    const { m, devices, states } = mic();
    await m.start();
    expect(m.state).toBe('on');
    expect(states).toEqual(['asking', 'on']);
    expect(devices.calls[0]).toMatchObject({ echoCancellation: 'all', noiseSuppression: true, autoGainControl: true });
    expect(m.track?.readyState).toBe('live');
    expect(m.echoMode).toBe('all');
    expect(m.echoModes).toEqual(['true', 'false', 'remote-only', 'all']);
    m.stop();
    expect(devices.live()).toEqual([]);
    expect(m.state).toBe('idle');
  });

  it('blocked: says so, and comes back by itself when the permission is granted', async () => {
    const permission = new FakePermission();
    const devices = new FakeMicDevices();
    devices.blocked = true;
    const { m, states } = mic(devices, { permission });
    await m.start();
    await settle();
    expect(m.state).toBe('blocked');
    expect(m.track).toBeNull();
    devices.blocked = false;
    permission.set('granted');
    await settle();
    expect(m.state).toBe('on');
    expect(states).toEqual(['asking', 'blocked', 'asking', 'on']);
  });

  it('no device: says so, and starts when one is plugged in', async () => {
    const devices = new FakeMicDevices([]);
    const { m } = mic(devices);
    await m.start();
    expect(m.state).toBe('no-device');
    devices.plug('usb');
    await settle();
    expect(m.state).toBe('on');
    expect((m.track as unknown as { deviceId: string }).deviceId).toBe('usb');
  });

  it('busy and other errors; Try again', async () => {
    const devices = new FakeMicDevices();
    devices.busy = true;
    const { m } = mic(devices);
    await m.start();
    expect(m.state).toBe('busy');
    expect(m.error).toMatch(/NotReadableError/);
    devices.busy = false;
    await m.retry();
    expect(m.state).toBe('on');
  });

  it('device lost: falls back to another microphone at once', async () => {
    const devices = new FakeMicDevices(['usb', 'built-in']);
    const store = memStore({ [MIC_KEY]: 'usb' });
    const { m, states } = mic(devices, { store });
    const tracks: (string | null)[] = [];
    m.events.on('track', (t) => tracks.push(t ? (t as unknown as { deviceId: string }).deviceId : null));
    await m.start();
    expect((m.track as unknown as { deviceId: string }).deviceId).toBe('usb');
    devices.unplug('usb');
    await settle();
    expect(m.state).toBe('on');
    expect((m.track as unknown as { deviceId: string }).deviceId).toBe('built-in');
    expect(states).toEqual(['asking', 'on', 'lost', 'on']);
    expect(tracks).toEqual(['usb', null, 'built-in']);
    expect(store.data[MIC_KEY]).toBe('usb'); // still the choice when it comes back
  });

  it('L5: standing in for the chosen microphone shows, and it switches back when the chosen one returns', async () => {
    const devices = new FakeMicDevices(['usb', 'built-in']);
    const store = memStore({ [MIC_KEY]: 'usb' });
    const { m } = mic(devices, { store });
    await m.start();
    expect(m.fallback).toBe(false);
    devices.unplug('usb');
    await settle();
    expect(m.state).toBe('on');
    expect(m.fallback).toBe(true);
    expect(m.chosenDevice).toBe('usb');
    const standIn = m.track!;
    devices.plug('usb');
    await settle();
    expect((m.track as unknown as { deviceId: string }).deviceId).toBe('usb');
    expect(m.fallback).toBe(false);
    expect(standIn.readyState).toBe('ended');
    // starting while the chosen one is missing shows it too
    m.stop();
    devices.unplug('usb');
    const again = mic(devices, { store });
    await again.m.start();
    expect(again.m.state).toBe('on');
    expect(again.m.fallback).toBe(true);
    again.m.stop();
  });

  it('device lost with nothing else: stays lost until a microphone is plugged in', async () => {
    const devices = new FakeMicDevices(['usb']);
    const { m } = mic(devices);
    await m.start();
    devices.unplug('usb');
    await settle();
    expect(m.state).toBe('lost');
    expect(m.track).toBeNull();
    devices.plug('usb2');
    await settle();
    expect(m.state).toBe('on');
  });

  it('switches device without dropping: new track first, then the old one stops; remembers the choice', async () => {
    const devices = new FakeMicDevices(['a', 'b']);
    const store = memStore();
    const { m, states } = mic(devices, { store });
    await m.start();
    const old = m.track!;
    const seen: unknown[] = [];
    m.events.on('track', (t) => seen.push(t && old.readyState));
    await m.choose('b');
    expect(seen).toEqual(['live']); // the old track was still live when the new one was handed out
    expect(old.readyState).toBe('ended');
    expect((m.track as unknown as { deviceId: string }).deviceId).toBe('b');
    expect(store.data[MIC_KEY]).toBe('b');
    expect(states).toEqual(['asking', 'on']);
    // a failed switch keeps the working microphone
    devices.busy = true;
    await m.choose('a');
    expect(m.state).toBe('on');
    expect(m.track?.readyState).toBe('live');
    // a new Microphone starts with the remembered one
    devices.busy = false;
    const again = mic(devices, { store });
    await again.m.start();
    expect((again.m.track as unknown as { deviceId: string }).deviceId).toBe('a');
  });
});
