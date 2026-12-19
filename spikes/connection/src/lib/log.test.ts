import { describe, expect, it } from 'vitest';
import { buildLogFile, EventLog, logFileName, MAX_EVENTS } from './log.ts';

describe('log file', () => {
  it('records the room and that a passphrase was set, never the passphrase', () => {
    const passphrase = 'correct horse battery staple';
    const log = new EventLog(1000);
    log.push('joined', { room: 'movie-night' }, 1500);
    const file = buildLogFile({
      log,
      page: 'https://example.test/spikes/connection/',
      userAgent: 'TestBrowser/1.0',
      room: 'movie-night',
      passphraseSet: passphrase.length > 0,
      selfId: 'abc',
      settings: {},
      tests: [],
      pairs: {},
      samples: [],
      now: 2000,
    });
    const json = JSON.stringify(file);
    expect(file.join).toEqual({ room: 'movie-night', passphraseSet: true });
    expect(json).not.toContain(passphrase);
    expect(file.events[0]).toEqual({ at: 1500, t: 0.5, type: 'joined', data: { room: 'movie-night' } });
  });

  it('keeps the event list bounded', () => {
    const log = new EventLog(0);
    for (let i = 0; i < MAX_EVENTS + 10; i++) log.push('x', undefined, i);
    expect(log.events.length).toBeLessThanOrEqual(MAX_EVENTS);
    expect(log.dropped).toBe(1000);
    expect(log.events[log.events.length - 1].at).toBe(MAX_EVENTS + 9);
  });

  it('names the file by time only', () => {
    expect(logFileName(new Date(Date.UTC(2026, 11, 20, 21, 5, 9, 123)))).toBe('popcornsync-connection-log-2026-12-20T21-05-09Z.json');
  });
});
