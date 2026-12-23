// Voice on two whole rooms: the fake signaling hub and fake channels, with a fake media side on each
// connection (FakeMediaPair) and fake microphones.
import { describe, expect, it } from 'vitest';
import { FakeClock } from '../net/fakeClock.ts';
import { FakeSignalingHub } from '../net/fakeSignaling.ts';
import { joinRoom, type Room } from '../net/room.ts';
import { WATCH_EXTENSIONS } from '../watch/messages.ts';
import { fakeMediaFactory, FakeLevels, FakeMicDevices, FakeOutput, type FakeMediaPair, type FakeTrack } from './fakeMedia.ts';
import { withVoice } from './index.ts';
import { Microphone } from './mic.ts';
import { VoiceSession } from './session.ts';

const PASS = 'correct horse battery staple 42';

async function setup(opts: { hostMic?: FakeMicDevices; viewerMic?: FakeMicDevices; bandwidth?: number; hostNeeds?: number; viewerLead?: () => number | null } = {}) {
  const clock = new FakeClock();
  const media = fakeMediaFactory(clock);
  const hub = new FakeSignalingHub({ clock, bandwidthBytesPerSec: opts.bandwidth ?? 20e6, latencyMs: 10, mediaPair: media.factory });
  const ro = { signaling: hub.factory, clock, relayUrls: ['wss://relay.example'], extensions: withVoice(WATCH_EXTENSIONS), tabs: null };
  const hostRoom = joinRoom('movie-night', PASS, 'Ann', { role: 'host', ...ro });
  const viewerRoom = joinRoom('movie-night', PASS, 'Bo', { role: 'viewer', ...ro });
  const side = (room: Room, devices: FakeMicDevices, lead?: () => number | null) => {
    const output = new FakeOutput();
    const mic = new Microphone(devices);
    const session = new VoiceSession({ room, mic, output, levels: new FakeLevels(), clock, movieNeedsBps: () => opts.hostNeeds ?? 125_000, leadSec: lead });
    return { room, devices, output, mic, session };
  };
  const host = side(hostRoom, opts.hostMic ?? new FakeMicDevices(['h1', 'h2']));
  const viewer = side(viewerRoom, opts.viewerMic ?? new FakeMicDevices(['v1']), opts.viewerLead);
  await host.session.start();
  await viewer.session.start();
  expect(await clock.until(() => hostRoom.linked && viewerRoom.linked, 10_000)).toBe(true);
  const pair = (): FakeMediaPair => media.made.at(-1)!;
  const flowing = () => host.session.stats().sending && viewer.session.stats().sending && host.session.stats().receiving && viewer.session.stats().receiving;
  return { clock, hub, media, host, viewer, pair, flowing };
}

describe('VoiceSession', () => {
  it('stays muted and deafened through a reload of the tab, and says so to the other side', async () => {
    const { clock, host, viewer } = await setup();
    const map = new Map<string, string | null>();
    const tab = { get: (k: string) => map.get(k) ?? null, set: (k: string, v: string | null) => void map.set(k, v) };
    const page = () => {
      const output = new FakeOutput();
      return { output, session: new VoiceSession({ room: viewer.room, mic: new Microphone(new FakeMicDevices(['v1'])), output, levels: new FakeLevels(), clock, tab }) };
    };
    viewer.session.dispose();
    let p = page();
    expect([p.session.muted, p.session.deaf]).toEqual([false, false]);
    const reload = () => {
      p.session.dispose();
      p = page();
      return [p.session.muted, p.session.deaf, p.output.muted];
    };
    p.session.setMuted(true);
    expect(reload()).toEqual([true, false, false]);
    await p.session.start();
    expect(p.session.mic.track!.enabled).toBe(false);
    p.session.setDeaf(true);
    expect(reload()).toEqual([true, true, true]);
    await clock.run(6000);
    expect(host.session.stats().peer).toMatchObject({ muted: true, deaf: true });
    p.session.setDeaf(false);
    expect(reload()).toEqual([true, false, false]); // muted before it was deafened
    p.session.setMuted(false);
    p.session.setDeaf(true);
    p.session.setMuted(false); // ends both
    expect(reload()).toEqual([false, false, false]);
    p.session.dispose();
  });

  it('voice both ways: each side sends its microphone and plays the other through its own output', async () => {
    const { clock, host, viewer, pair, flowing } = await setup();
    expect(await clock.until(flowing, 5000)).toBe(true);
    expect(pair().negotiations).toBe(2); // one track each way, no more
    expect(host.output.track).not.toBeNull();
    expect(viewer.output.track).not.toBeNull();
    // levels and speaking, both ways
    host.devices.live()[0]!.level = 0.1;
    await clock.run(300);
    expect(viewer.session.stats().speaking.peer).toBe(true);
    expect(host.session.stats().speaking.self).toBe(true);
    expect(viewer.session.stats().speaking.self).toBe(false);
    host.devices.live()[0]!.level = 0;
    await clock.run(600);
    expect(viewer.session.stats().speaking.peer).toBe(false);
    // stats: packets both ways, the codec, and the sender's priority
    await clock.run(2500);
    const hs = host.session.stats();
    const vs = viewer.session.stats();
    expect(hs.inbound?.packets).toBeGreaterThan(0);
    expect(vs.inbound?.packets).toBeGreaterThan(0);
    expect(vs.inbound?.lossPct).toBe(0);
    expect(hs.peerInbound?.loss).toBe(0); // the viewer's report on the host's voice
    expect(hs.codec?.fmtp).toContain('useinbandfec=1');
    expect(hs.priority).toBe('high');
    expect(pair().a.senders[0]!.params.encodings[0]).toEqual({ priority: 'high', networkPriority: 'high' });
    expect(hs.health.state).toBe('good');
    expect(hs.health.ceilingBps).toBeNull();
    host.session.dispose();
    viewer.session.dispose();
  });

  it('mute: no renegotiation, silence goes out, the other side sees the muted state', async () => {
    const { clock, host, viewer, pair, flowing } = await setup();
    await clock.until(flowing, 5000);
    const n = pair().negotiations;
    host.devices.live()[0]!.level = 0.2;
    host.session.setMuted(true);
    await clock.run(500);
    expect(host.mic.track!.enabled).toBe(false);
    expect(host.session.stats().sending).toBe(true); // the track stays on the connection
    expect(viewer.session.stats().peer.muted).toBe(true);
    expect(viewer.session.stats().speaking.peer).toBe(false);
    expect(viewer.session.stats().levels.peer).toBe(0);
    expect(host.session.stats().speaking.self).toBe(false);
    host.session.toggleMute();
    await clock.run(500);
    expect(viewer.session.stats().peer.muted).toBe(false);
    expect(viewer.session.stats().speaking.peer).toBe(true);
    expect(pair().negotiations).toBe(n);
    host.session.dispose();
    viewer.session.dispose();
  });

  it('deafen: both voices off on this side, the movie as it was, and back as it was before', async () => {
    const { clock, host, viewer, pair, flowing } = await setup();
    await clock.until(flowing, 5000);
    const n = pair().negotiations;
    const movie = { volume: 1 };
    host.session.setMovieElement(movie);
    host.session.setMovieVolume(0.7);
    host.session.setDeaf(true);
    await clock.run(500);
    expect(host.mic.track!.enabled).toBe(false);
    expect(host.output.muted).toBe(true);
    expect(movie.volume).toBe(0.7);
    expect(host.session.stats()).toMatchObject({ deaf: true, muted: true });
    expect(viewer.session.stats().peer).toMatchObject({ deaf: true, muted: true });
    expect(viewer.output.muted).toBe(false); // only on the side that asked
    host.session.setOutputMuted(false);
    expect(host.output.muted).toBe(true);
    host.session.toggleDeaf();
    await clock.run(500);
    expect(host.mic.track!.enabled).toBe(true);
    expect(host.output.muted).toBe(false);
    expect(viewer.session.stats().peer).toMatchObject({ deaf: false, muted: false });

    // Muted before: still muted after.
    host.session.setMuted(true);
    host.session.setDeaf(true);
    host.session.setDeaf(false);
    expect(host.session.stats()).toMatchObject({ deaf: false, muted: true });
    expect(host.output.muted).toBe(false);

    // Unmuting while deafened ends both.
    host.session.setDeaf(true);
    host.session.toggleMute();
    expect(host.session.stats()).toMatchObject({ deaf: false, muted: false });
    expect(host.output.muted).toBe(false);
    expect(host.mic.track!.enabled).toBe(true);
    expect(pair().negotiations).toBe(n);
    host.session.dispose();
    viewer.session.dispose();
  });

  it('a microphone switched while deafened stays silent', async () => {
    const { clock, host, viewer, flowing } = await setup();
    await clock.until(flowing, 5000);
    host.session.setDeaf(true);
    await host.session.chooseMic('usb');
    await clock.run(500);
    expect(host.mic.track!.enabled).toBe(false);
    host.session.dispose();
    viewer.session.dispose();
  });

  it('switching the microphone replaces the track without renegotiating', async () => {
    const { clock, host, viewer, pair, flowing } = await setup();
    await clock.until(flowing, 5000);
    const n = pair().negotiations;
    const before = host.mic.track as FakeTrack;
    host.session.setMuted(true);
    await host.session.chooseMic('h2');
    await clock.run(100);
    const after = host.mic.track as FakeTrack;
    expect(after.deviceId).toBe('h2');
    expect(before.readyState).toBe('ended');
    expect(after.enabled).toBe(false); // still muted
    expect(pair().a.senders[0]!.track === after || pair().b.senders[0]!.track === after).toBe(true);
    expect(pair().negotiations).toBe(n);
    host.session.dispose();
    viewer.session.dispose();
  });

  it('survives a link drop: voice comes back on the new connection by itself, mute state kept', async () => {
    const { clock, hub, host, viewer, media, flowing } = await setup();
    await clock.until(flowing, 5000);
    viewer.session.setMuted(true);
    await clock.run(200);
    hub.cutAll();
    expect(await clock.until(() => host.room.phase === 'reconnecting', 30_000)).toBe(true);
    await clock.run(100);
    expect(host.output.track).toBeNull();
    expect(host.session.stats().receiving).toBe(false);
    expect(await clock.until(() => host.room.linked && viewer.room.linked, 60_000)).toBe(true);
    expect(await clock.until(flowing, 5000)).toBe(true);
    // Exactly one attach, one sender and one remote track per connection, on both sides.
    const live = media.made.find((p) => (host.room.media() as unknown) === p.a || (host.room.media() as unknown) === p.b)!;
    expect(live).toBeDefined();
    expect(live).not.toBe(media.made[0]);
    expect(host.session.stats().attaches).toBe(2);
    expect(viewer.session.stats().attaches).toBe(2);
    expect(host.output.plays).toBe(2);
    expect(viewer.output.plays).toBe(2);
    expect(live.a.senders.length).toBe(1);
    expect(live.b.senders.length).toBe(1);
    expect(live.a.receivers.length).toBe(1);
    expect(live.b.receivers.length).toBe(1);
    expect(live.negotiations).toBe(2);
    expect(media.made[0]!.a.senders.length + media.made[0]!.b.senders.length).toBe(2);
    expect(viewer.mic.track!.enabled).toBe(false);
    await clock.run(200);
    expect(host.session.stats().peer.muted).toBe(true);
    host.session.dispose();
    viewer.session.dispose();
  });

  it('a side without a microphone still hears the other, and says why it is silent', async () => {
    const blocked = new FakeMicDevices(['v1']);
    blocked.blocked = true;
    const { clock, host, viewer } = await setup({ viewerMic: blocked });
    expect(await clock.until(() => viewer.session.stats().receiving && host.session.stats().sending, 5000)).toBe(true);
    await clock.run(200);
    expect(viewer.session.stats().mic).toBe('blocked');
    expect(viewer.session.stats().sending).toBe(false);
    expect(host.session.stats().peer.mic).toBe('blocked');
    expect(host.session.stats().receiving).toBe(false);
    // unblocked later: the track joins the live call
    blocked.blocked = false;
    await viewer.mic.retry();
    expect(await clock.until(() => host.session.stats().receiving, 5000)).toBe(true);
    host.session.dispose();
    viewer.session.dispose();
  });

  it('voice suffering lowers the movie ceiling on the sending side, and it comes back once voice is fine', async () => {
    const { clock, host, viewer, pair, flowing } = await setup();
    await clock.until(flowing, 5000);
    const base = host.room.effectiveMaxRate();
    expect(base).toBe(host.room.baseMaxRate());
    // The movie streams: the viewer keeps asking for 1 MiB windows while `streaming`.
    let streaming = true;
    let next = 0;
    host.room.events.on('request', (r) => host.room.supply(r, new Uint8Array(1024 * 1024)));
    viewer.room.events.on('window', () => {
      if (streaming) viewer.room.request([next++]);
    });
    viewer.room.request(Array.from({ length: 32 }, () => next++));
    await clock.run(3000, 20);
    expect(host.room.stats().link!.sendBps).toBeGreaterThan(2_000_000);
    // the host's voice reaches the viewer badly (the movie's direction)
    const hostEnd = (host.room.media() as unknown) === pair().a ? pair().a : pair().b;
    hostEnd.quality = { lossPct: 10, jitterMs: 60, concealPct: 8 };
    await clock.run(4000, 20);
    expect(viewer.session.stats().inbound?.lossPct).toBeGreaterThan(5);
    expect(host.session.stats().health.state).toBe('poor');
    expect(host.session.stats().health.ceilingBps).not.toBeNull();
    expect(host.room.effectiveMaxRate()!).toBeLessThan(base!);
    const lowered = host.room.effectiveMaxRate()!;
    await clock.run(10_000, 20);
    expect(host.room.effectiveMaxRate()!).toBeLessThan(lowered);
    expect(host.room.effectiveMaxRate()!).toBeGreaterThanOrEqual(host.session.monitor.floorBps());
    expect(host.room.stats().link!.pacingBps!).toBeLessThanOrEqual(host.room.effectiveMaxRate()!);
    expect(host.room.log.entries().some((e) => e.type === 'voice-ceiling')).toBe(true);
    streaming = false;
    hostEnd.quality = { lossPct: 0, jitterMs: 2, concealPct: 0 };
    await clock.run(120_000, 100);
    expect(host.session.stats().health.state).toBe('good');
    expect(host.session.stats().health.ceilingBps).toBeNull();
    expect(host.room.effectiveMaxRate()).toBe(base);
    host.session.dispose();
    viewer.session.dispose();
  });

  it('volumes and output: separate, remembered, applied to the movie element too', async () => {
    const { host, viewer } = await setup();
    const movie = { volume: 1, sink: null as string | null, setSinkId: async (id: string) => void (movie.sink = id) };
    host.session.setMovieElement(movie);
    host.session.setVoiceVolume(0.4);
    host.session.setMovieVolume(0.7);
    expect(host.output.volume).toBe(0.4);
    expect(movie.volume).toBe(0.7);
    host.session.setMovieVolume(2);
    expect(movie.volume).toBe(1);
    expect(host.output.volume).toBe(0.4);
    await host.session.chooseOutput('speakers');
    expect(host.output.sink).toBe('speakers');
    expect(movie.sink).toBe('speakers');
    host.session.setOutputMuted(true);
    expect(host.output.muted).toBe(true);
    expect(host.output.volume).toBe(0.4);
    host.session.dispose();
    viewer.session.dispose();
  });

  it('dispose stops the microphone, the output and the voice limit', async () => {
    const { clock, host, viewer, flowing } = await setup();
    await clock.until(flowing, 5000);
    host.room.limitRate('voice', 1_000_000); // as if the monitor had lowered it
    (host.session.monitor as unknown as { ceiling: number | null }).ceiling = 1_000_000;
    const track = host.mic.track!;
    host.session.dispose();
    expect(track.readyState).toBe('ended');
    expect(host.devices.live()).toEqual([]);
    expect(host.mic.state).toBe('idle');
    expect(host.output.track).toBeNull();
    expect(host.room.effectiveMaxRate()).toBe(host.room.baseMaxRate());
    host.session.dispose(); // twice is fine
    viewer.session.dispose();
    expect(viewer.devices.live()).toEqual([]);
  });

  it("the viewer's lead reaches the host and raises its floor", async () => {
    let lead: number | null = 60;
    const { clock, host, viewer, flowing } = await setup({ hostNeeds: 2_000_000, viewerLead: () => lead });
    await clock.until(flowing, 5000);
    await clock.run(2500);
    expect(host.session.stats().peerInbound?.lead).toBe(60);
    expect(host.session.monitor.floorBps()).toBe(3_000_000);
    lead = 0;
    await clock.run(2000);
    expect(host.session.stats().peerInbound?.lead).toBe(0);
    expect(host.session.monitor.floorBps()).toBe(6_000_000);
    expect(viewer.session.stats().peerInbound?.lead).toBeUndefined(); // the host sends none
    host.session.dispose();
    viewer.session.dispose();
  });
});
