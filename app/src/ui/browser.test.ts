import { afterEach, describe, expect, it, vi } from 'vitest';
import { checkLaptop } from './browser.ts';

/** A browser that plays the codecs `can` matches. */
function laptop(can: RegExp) {
  vi.stubGlobal('MediaSource', { isTypeSupported: (type: string) => can.test(type) });
  vi.stubGlobal('AudioContext', function AudioContext() {});
  vi.stubGlobal('navigator', {
    mediaDevices: { getUserMedia: () => undefined },
    mediaCapabilities: {
      decodingInfo: async (c: MediaDecodingConfiguration) => {
        const supported = can.test(c.video!.contentType);
        return { supported, smooth: supported, powerEfficient: supported };
      },
    },
  });
}

describe('checkLaptop', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('lets a laptop in that plays ordinary video but not 4K HDR', async () => {
    laptop(/avc1|mp4a/);
    expect(await checkLaptop()).toEqual({ video: true, sound: true });
  });

  it('stops one that plays no video, or no sound with it', async () => {
    laptop(/vp09|opus/);
    expect(await checkLaptop()).toEqual({ video: false, sound: true });
    laptop(/avc1/);
    expect((await checkLaptop()).video).toBe(false);
  });
});
