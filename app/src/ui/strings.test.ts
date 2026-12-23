import { describe, expect, it } from 'vitest';
import { STRINGS, t } from './strings.ts';

describe('strings', () => {
  it('fills placeholders, and says "your friend" for an unknown name', () => {
    expect(t('status.away', { name: 'Alex' })).toBe('Alex isn’t here yet');
    expect(t('status.away', { name: '' })).toBe('Your friend isn’t here yet');
    expect(t('status.connecting', { name: '' })).toBe('Connecting to your friend');
    expect(t('key.errShortMany', { n: 3 })).toContain('3 characters short');
  });

  it('does not fill a placeholder that a value brings with it', () => {
    expect(t('rooms.spot', { time: '{title}', title: '$& {time}' })).toBe('Stopped at {title} in $& {time}');
  });

  it('holds no markup', () => {
    for (const s of Object.values(STRINGS)) expect(s).not.toMatch(/<\/?[a-z]/i);
  });
});
