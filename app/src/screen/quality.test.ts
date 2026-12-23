import { describe, expect, it } from 'vitest';
import { boxOf, byLossOnly, DEFAULT_QUALITY, inStereo, maxBps, parseQuality, RATES, scaleFor, SIZES, startFast } from './quality.ts';

describe('quality', () => {
  it('keeps a saved choice and nothing else', () => {
    expect(parseQuality('{"size":1440,"fps":30}')).toEqual({ size: 1440, fps: 30 });
    for (const bad of [null, '', '{', '{"size":4320,"fps":60}', '{"size":720}', '[]', 'null']) expect(parseQuality(bad)).toEqual(DEFAULT_QUALITY);
  });

  it('asks more of the line for every step up', () => {
    for (const fps of RATES) expect(maxBps({ size: 720, fps })).toBeLessThan(maxBps({ size: 1080, fps }));
    for (const size of SIZES) expect(maxBps({ size, fps: 30 })).toBeLessThan(maxBps({ size, fps: 60 }));
  });

  it('fits 16:10 and 16:9 screens without making anything larger', () => {
    expect(boxOf({ size: 1080, fps: 60 })).toEqual({ width: 1920, height: 1200 });
    expect(scaleFor({ size: 1080, fps: 60 }, 1920, 1200)).toBe(1);
    expect(scaleFor({ size: 1080, fps: 60 }, 1280, 720)).toBe(1);
    expect(scaleFor({ size: 720, fps: 60 }, 1920, 1080)).toBe(1.5);
    expect(scaleFor({ size: 720, fps: 60 }, 0, 0)).toBe(1);
  });
});

const SDP = [
  'v=0', 'm=video 9 UDP/TLS/RTP/SAVPF 98 99 100', 'a=rtpmap:98 H264/90000', 'a=fmtp:98 profile-level-id=640034', 'a=rtpmap:99 rtx/90000', 'a=fmtp:99 apt=98', 'a=rtpmap:100 VP8/90000',
  'm=audio 9 UDP/TLS/RTP/SAVPF 111', 'a=rtpmap:111 opus/48000/2', 'a=fmtp:111 minptime=10;useinbandfec=1', '',
].join('\r\n');

describe('the description', () => {
  it('starts the picture fast, for every codec and no repair stream', () => {
    const out = startFast(SDP, { size: 1440, fps: 60 });
    expect(out).toContain('a=fmtp:98 profile-level-id=640034;x-google-start-bitrate=12000;');
    expect(out).toContain('a=fmtp:99 apt=98\r\n');
    expect(out).toContain('a=rtpmap:100 VP8/90000\r\na=fmtp:100 x-google-start-bitrate=12000;');
    expect(out).toContain('a=fmtp:111 minptime=10;useinbandfec=1\r\n');
  });

  it('has Chrome go by lost packets, for picture and sound, and leaves the rest', () => {
    const extra = SDP.replace('a=rtpmap:98', 'a=extmap:4 http://www.ietf.org/id/draft-holmer-rmcat-transport-wide-cc-extensions-01\r\na=extmap:5 urn:ietf:params:rtp-hdrext:sdes:mid\r\na=rtcp-fb:98 goog-remb\r\na=rtcp-fb:98 transport-cc\r\na=rtcp-fb:98 nack pli\r\na=rtpmap:98')
      .replace('a=rtpmap:111', 'a=rtcp-fb:111 transport-cc\r\na=rtpmap:111');
    expect(byLossOnly(extra)).toBe(SDP.replace('a=rtpmap:98', 'a=extmap:5 urn:ietf:params:rtp-hdrext:sdes:mid\r\na=rtcp-fb:98 nack pli\r\na=rtpmap:98'));
    expect(byLossOnly(SDP)).toBe(SDP);
  });

  it('asks for the sound in stereo and leaves the picture', () => {
    const out = inStereo(SDP);
    expect(out).toContain('a=fmtp:111 minptime=10;useinbandfec=1;stereo=1;');
    expect(out.split('m=audio')[0]).toBe(SDP.split('m=audio')[0]);
    expect(inStereo(out).endsWith('\r\n')).toBe(true);
  });
});
