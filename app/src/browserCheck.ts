// Which browser is this? Only what the "works best in Chrome" note needs. Pure, so it is unit tested.

export interface BrowserInfo {
  /** True for Safari on a Mac, iPad or iPhone (not Chrome, Edge or Firefox on those systems). */
  isSafari: boolean;
  device: 'ipad' | 'iphone' | 'mac' | 'other';
}

/**
 * `maxTouchPoints` tells an iPad in desktop mode from a Mac: iPadOS 13+ sends a Macintosh user
 * agent by default, but a Mac has no touch screen. Chrome, Edge, Firefox and Opera on iOS and
 * iPadOS use Apple's engine but say so in the user agent (CriOS, EdgiOS, FxiOS, OPiOS), and are
 * not treated as Safari here. On Mac they contain Chrome/, Edg/, Firefox/ or OPR/.
 */
export function detectBrowser(userAgent: string, maxTouchPoints = 0): BrowserInfo {
  const ua = userAgent;
  const iPadOsDesktop = /Macintosh/.test(ua) && maxTouchPoints > 1;
  const iPad = /iPad/.test(ua) || iPadOsDesktop;
  const iPhone = /iPhone|iPod/.test(ua);
  const device = iPad ? 'ipad' : iPhone ? 'iphone' : /Macintosh/.test(ua) ? 'mac' : 'other';
  const otherBrowser = /Chrome\/|Chromium\/|CriOS|FxiOS|EdgiOS|OPiOS|Edg\/|EdgA|OPR\/|Firefox\/|Android/.test(ua);
  const safari = /AppleWebKit\//.test(ua) && /Safari\//.test(ua) && !otherBrowser && (device !== 'other');
  return { isSafari: safari, device };
}

/** Convenience for the page: reads the user agent and touch points from `navigator`. */
export function detectCurrentBrowser(nav: Pick<Navigator, 'userAgent' | 'maxTouchPoints'> = navigator): BrowserInfo {
  return detectBrowser(nav.userAgent, nav.maxTouchPoints ?? 0);
}
