import { describe, expect, it } from 'vitest';
import { parseVoiceMessage, VOICE_EXTENSIONS } from './messages.ts';

describe('voice messages', () => {
  it('accepts state and health messages', () => {
    expect(parseVoiceMessage({ v: 1, t: 'voice', k: 'state', muted: true, mic: 'on' })).toEqual({ v: 1, t: 'voice', k: 'state', muted: true, mic: 'on' });
    expect(parseVoiceMessage({ v: 1, t: 'voice', k: 'health', loss: 1.5, conceal: null, jitter: 12, jb: 40 })).toEqual({ v: 1, t: 'voice', k: 'health', loss: 1.5, conceal: null, jitter: 12, jb: 40 });
    expect(VOICE_EXTENSIONS.get('voice')!({ v: 1, t: 'voice', k: 'state', muted: false, mic: 'blocked' })).toBe(true);
    expect(parseVoiceMessage({ v: 1, t: 'voice', k: 'state', muted: true, mic: 'on', deaf: true })).toMatchObject({ deaf: true });
  });

  it('drops anything malformed without throwing', () => {
    const bad: unknown[] = [
      null,
      'voice',
      { t: 'voice' },
      { t: 'voice', k: 'state', muted: 'yes', mic: 'on' },
      { t: 'voice', k: 'state', muted: true, mic: 'deafened' },
      { t: 'voice', k: 'state', muted: true, mic: 'on', deaf: 'yes' },
      { t: 'voice', k: 'health', loss: 101, conceal: 0, jitter: 0, jb: 0 },
      { t: 'voice', k: 'health', loss: -1, conceal: 0, jitter: 0, jb: 0 },
      { t: 'voice', k: 'health', loss: 0, conceal: 0, jitter: Number.NaN, jb: 0 },
      { t: 'voice', k: 'health', loss: 0, conceal: 0, jitter: 0 },
      { t: 'chat', k: 'state', muted: true, mic: 'on' },
      { t: 'voice', k: 'shout' },
    ];
    for (const m of bad) expect(parseVoiceMessage(m)).toBeNull();
  });
});
