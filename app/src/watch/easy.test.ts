import { describe, expect, it } from 'vitest';
import { easyBps } from './easy.ts';

describe('easing off', () => {
  const need = 2.4e6;
  it('starts once a minute is loaded, and ends below 40 s', () => {
    expect(easyBps({ aheadSec: 59, needBps: need, easy: false })).toBeNull();
    expect(easyBps({ aheadSec: 60, needBps: need, easy: false })).toBeCloseTo(1.6 * need);
    expect(easyBps({ aheadSec: 41, needBps: need, easy: true })).toBeCloseTo(1.6 * need);
    expect(easyBps({ aheadSec: 39, needBps: need, easy: true })).toBeNull();
  });
  it('leaves a small movie enough to jump around in, and limits nothing it does not know about', () => {
    expect(easyBps({ aheadSec: 100, needBps: 3e5, easy: false })).toBe(2e6);
    expect(easyBps({ aheadSec: null, needBps: need, easy: true })).toBeNull(); // an older page does not say
    expect(easyBps({ aheadSec: 100, needBps: null, easy: true })).toBeNull();
  });
});
