// What counts as the page being broken, and the screen for it.
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { crashNow, CrashScreen } from './CrashGate.tsx';
import { Errors, REPEAT_LIMIT, REPEAT_MS, Repeats, type SafeError } from './errors.ts';

const origin = 'https://example.test';
const own = (message = 'x', name = 'TypeError') => Object.assign(new Error(message), { name, stack: `${name}: ${message}\n    at f (${origin}/PopcornSync/app/assets/main-Ab3_dE9-.js:1:234)` });

function errors() {
  const state = { now: 0 };
  const e = new Errors({ now: () => state.now, origin });
  const stops: SafeError[] = [];
  e.onStop((s) => stops.push(s));
  return { e, state, stops };
}

describe('uncaught errors', () => {
  it('one is remembered and stops nothing; the same again and again does, once', () => {
    const t = errors();
    for (let i = 0; i < REPEAT_LIMIT - 1; i++) t.e.uncaught(own(), 'error');
    expect([t.stops.length, t.e.list().length]).toEqual([0, REPEAT_LIMIT - 1]);
    for (let i = 0; i < 10; i++) t.e.uncaught(own(), 'error');
    expect(t.stops.map((s) => s.source)).toEqual(['repeated']);
  });

  it('spread out, from elsewhere, or a refused play, they never stop the page', () => {
    const t = errors();
    for (let i = 0; i < 20; i++) {
      t.state.now += REPEAT_MS / 2;
      t.e.uncaught(own(), 'rejection');
    }
    const other = Object.assign(new TypeError('x'), { stack: 'TypeError: x\n    at chrome-extension://abc/assets/main-Ab3dE9xy.js:1:2' });
    for (let i = 0; i < 20; i++) {
      t.e.uncaught(other, 'error');
      t.e.uncaught(own('cut off', 'AbortError'), 'rejection');
      t.e.uncaught('a string from somewhere', 'rejection');
    }
    expect(t.stops).toEqual([]);
  });

  it('a listener that comes late still hears that the page stopped', () => {
    const t = errors();
    t.e.stop(own(), 'render');
    let heard = 0;
    t.e.onStop(() => heard++);
    expect(heard).toBe(1);
  });

  it('counts a player’s failures within a window', () => {
    const r = new Repeats(3, 1000);
    expect([r.add(0), r.add(900), r.add(1100), r.add(1200)]).toEqual([false, false, false, true]);
  });
});

describe('the error screen', () => {
  const page = (stage: string, role: string, joined: boolean) => ({
    getState: () => ({ peerName: 'Alex' }),
    current: () => (joined ? {} : null),
    night: () => (joined ? { getSnapshot: () => ({ stage, role }), diagnostics: () => ({ night: { stage, role }, network: null, errors: [] }) } : null),
  }) as unknown as Parameters<typeof crashNow>[0];

  it('promises only what a reload brings back', () => {
    Object.defineProperty(globalThis, 'navigator', { value: { userAgent: 'Chrome/1' }, configurable: true });
    expect(crashNow(page('watching', 'viewer', true)).body).toBe('crash.body');
    expect(crashNow(page('watching', 'host', true)).body).toBe('crash.bodyHost');
    expect(crashNow(page('lobby', 'host', true)).body).toBe('crash.bodyRoom');
    expect(crashNow(page('lobby', 'host', false)).body).toBe('crash.bodyPage');
  });

  it('still has something to copy when the night is too broken to ask', () => {
    const broken = { ...page('watching', 'host', true), night: () => ({ getSnapshot: () => { throw new Error('gone'); } }) } as unknown as Parameters<typeof crashNow>[0];
    expect(crashNow(broken).details).toContain('PopcornSync details');
  });

  it('has Reload and Copy details', () => {
    const html = renderToStaticMarkup(createElement(CrashScreen, { crash: { body: 'crash.body', name: 'Alex', details: '' }, reload: () => {} }));
    expect(html).toContain('PopcornSync stopped working');
    expect(html).toContain('back to Alex and the movie');
    expect(html).toContain('>Reload</span></button>');
    expect(html).toContain('Copy details</button>');
  });
});
