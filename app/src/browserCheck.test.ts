import { describe, expect, it } from 'vitest';
import { detectBrowser } from './browserCheck.ts';

const CHROME_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const CHROME_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36';
const EDGE_WIN = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Safari/537.36 Edg/130.0.0.0';
const SAFARI_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15';
const SAFARI_IPAD_DESKTOP = SAFARI_MAC; // iPadOS 13+ sends the Mac user agent; only maxTouchPoints tells them apart
const SAFARI_IPAD_MOBILE = 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const SAFARI_IPHONE = 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1';
const CHROME_IPAD = 'Mozilla/5.0 (iPad; CPU OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1';
const CHROME_IPAD_DESKTOP = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/130.0.6723.90 Mobile/15E148 Safari/604.1';
const FIREFOX_MAC = 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10.15; rv:132.0) Gecko/20100101 Firefox/132.0';
const CHROME_ANDROID = 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/130.0.0.0 Mobile Safari/537.36';

describe('detectBrowser', () => {
  it('Chrome on Windows is not Safari', () => {
    expect(detectBrowser(CHROME_WIN, 0)).toEqual({ isSafari: false, device: 'other' });
  });
  it('Chrome on macOS is not Safari', () => {
    expect(detectBrowser(CHROME_MAC, 0)).toEqual({ isSafari: false, device: 'mac' });
  });
  it('Edge is not Safari', () => {
    expect(detectBrowser(EDGE_WIN, 0).isSafari).toBe(false);
  });
  it('Safari on macOS is Safari', () => {
    expect(detectBrowser(SAFARI_MAC, 0)).toEqual({ isSafari: true, device: 'mac' });
  });
  it('iPadOS Safari with the desktop user agent is Safari, told from a Mac by touch points', () => {
    expect(detectBrowser(SAFARI_IPAD_DESKTOP, 5)).toEqual({ isSafari: true, device: 'ipad' });
  });
  it('iPadOS Safari with the mobile user agent is Safari', () => {
    expect(detectBrowser(SAFARI_IPAD_MOBILE, 5)).toEqual({ isSafari: true, device: 'ipad' });
  });
  it('Chrome on iPad (CriOS) is not Safari, with either user agent', () => {
    expect(detectBrowser(CHROME_IPAD, 5)).toEqual({ isSafari: false, device: 'ipad' });
    expect(detectBrowser(CHROME_IPAD_DESKTOP, 5).isSafari).toBe(false);
  });
  it('Safari on iPhone is Safari', () => {
    expect(detectBrowser(SAFARI_IPHONE, 5)).toEqual({ isSafari: true, device: 'iphone' });
  });
  it('Firefox on Mac and Chrome on Android are not Safari', () => {
    expect(detectBrowser(FIREFOX_MAC, 0).isSafari).toBe(false);
    expect(detectBrowser(CHROME_ANDROID, 5).isSafari).toBe(false);
  });
  it('a Mac Safari with no touch points stays a Mac', () => {
    expect(detectBrowser(SAFARI_MAC, 0).device).toBe('mac');
  });
});
