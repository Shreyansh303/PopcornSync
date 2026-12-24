import { expect, it } from 'vitest';
import { patientConnection } from './patientConnection.ts';

class FakeChannel extends EventTarget {
  readyState = 'connecting';
  onopen: (() => void) | null = null;
  constructor() {
    super();
    // As in a browser: onopen takes its place among the listeners when it is first set, after the page's own.
    queueMicrotask(() => this.addEventListener('open', () => this.onopen?.()));
  }
  open(): void {
    this.readyState = 'open';
    this.dispatchEvent(new Event('open'));
  }
}
class FakeConnection {
  remoteDescription: unknown = null;
  channel = new FakeChannel();
  /** The description shows only when this is called. */
  apply!: () => void;
  createDataChannel(): FakeChannel {
    return this.channel;
  }
  setRemoteDescription(d: unknown): Promise<void> {
    return new Promise((resolve) => {
      this.apply = () => {
        this.remoteDescription = d;
        resolve();
      };
    });
  }
}

async function make() {
  const Patient = patientConnection(FakeConnection as unknown as typeof RTCPeerConnection);
  const pc = new Patient() as unknown as FakeConnection;
  const channel = pc.createDataChannel();
  let opened = 0;
  channel.onopen = () => {
    expect(pc.remoteDescription).not.toBeNull();
    opened++;
  };
  await Promise.resolve();
  return { pc, channel, opened: () => opened };
}

it('holds back an open that comes before the remote description, and reports it once', async () => {
  const { pc, channel, opened } = await make();
  const applied = pc.setRemoteDescription({ type: 'answer', sdp: 'x' });
  channel.open();
  expect(opened()).toBe(0);
  pc.apply();
  await applied;
  expect(opened()).toBe(1);
});

it('says nothing for a channel that closed meanwhile', async () => {
  const { pc, channel, opened } = await make();
  const applied = pc.setRemoteDescription({ type: 'answer', sdp: 'x' });
  channel.open();
  channel.readyState = 'closed';
  pc.apply();
  await applied;
  expect(opened()).toBe(0);
});

it('tells a connection made from a description that came', async () => {
  const steps: unknown[] = [];
  const Patient = patientConnection(FakeConnection as unknown as typeof RTCPeerConnection, (came) => steps.push(came?.type ?? null));
  const pc = new Patient() as unknown as FakeConnection;
  expect(steps).toEqual([null]);
  const applied = pc.setRemoteDescription({ type: 'offer', sdp: 'x' });
  expect(steps).toEqual([null]);
  pc.apply();
  await applied;
  expect(steps).toEqual([null, 'offer']);
});

it('leaves an open in the usual order alone', async () => {
  const { pc, channel, opened } = await make();
  const applied = pc.setRemoteDescription({ type: 'answer', sdp: 'x' });
  pc.apply();
  await applied;
  channel.open();
  expect(opened()).toBe(1);
});
