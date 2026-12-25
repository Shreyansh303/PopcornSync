import { describe, expect, it } from 'vitest';
import { countVisit, LIVE_HOST, pageOnly } from './visits.ts';

function page(hostname: string) {
  const scripts: { src?: string; dataset: Record<string, string> }[] = [];
  const win: { vaq?: [string, unknown][] } = {};
  const doc = { location: { hostname }, defaultView: win, createElement: () => ({ dataset: {} }), head: { append: (s: never) => scripts.push(s) } };
  return { doc: doc as unknown as Document, win, scripts };
}

describe('counting visits', () => {
  it('never tells a room’s key, or anything else after the page', () => {
    for (const rest of ['', '#k=abcd-efgh&n=Ann&d=x', '?ui=1#k=abcd-efgh', '?fbclid=1', '#']) {
      expect(pageOnly({ type: 'pageview', url: `https://${LIVE_HOST}/${rest}` })).toEqual({ type: 'pageview', url: `https://${LIVE_HOST}/` });
    }
    expect(pageOnly({ type: 'pageview', url: 'not an address' })).toBeNull();
  });

  it('cleans the address before the script can send it, and counts once', () => {
    const { doc, win, scripts } = page(LIVE_HOST);
    countVisit(doc);
    expect(win.vaq).toEqual([['beforeSend', pageOnly], ['pageview', {}]]);
    expect(scripts).toHaveLength(1);
    expect(scripts[0]).toMatchObject({ src: '/_vercel/insights/script.js', dataset: { disableAutoTrack: '1' } });
  });

  it('counts nobody anywhere else', () => {
    for (const host of ['localhost', 'shreyansh303.github.io', `x.${LIVE_HOST}`]) {
      const { doc, win, scripts } = page(host);
      countVisit(doc);
      expect([scripts, win]).toEqual([[], {}]);
    }
  });
});
