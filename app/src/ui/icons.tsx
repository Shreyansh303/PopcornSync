// The icons of docs/design/mockups/kit.js that the screens so far use.
import type { ReactNode } from 'react';

const PATHS = {
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="1.5" /><path d="M15.5 8.5V5.5a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3" /></>,
  warning: <><path d="M12 4l9 15.5H3z" /><path d="M12 10v4.5" /><path d="M12 17.2v.1" /></>,
  info: <><circle cx="12" cy="12" r="8.5" /><path d="M12 11v5" /><path d="M12 7.8v.1" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="1.5" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>,
  key: <><circle cx="8" cy="12" r="3.5" /><path d="M11.5 12h9M17.5 12v3M20.5 12v2.5" /></>,
  refresh: <><path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3" /><path d="M19.5 4.5v4h-4" /></>,
  tab: <><rect x="3" y="5" width="18" height="14" rx="1.5" /><path d="M3 9h18M8 5v4" /></>,
  film: <><rect x="3.5" y="4.5" width="17" height="15" rx="1" /><path d="M7.5 4.5v15M16.5 4.5v15M3.5 9h4M3.5 15h4M16.5 9h4M16.5 15h4" /></>,
  folder: <path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z" />,
  wifiOff: <><path d="M3 3l18 18" /><path d="M8.5 16a5 5 0 0 1 7 0" /><path d="M5 12.5a10 10 0 0 1 4-2.3M19 12.5a10 10 0 0 0-3-2" /><path d="M2 9a14 14 0 0 1 5-3M22 9a14 14 0 0 0-9.5-4" /><path d="M12 19.5v.1" /></>,
  chat: <path d="M4 5.5h16v11.5h-9l-4.5 3.5V17H4z" />,
  smile: <><circle cx="12" cy="12" r="8.5" /><path d="M8.3 14a4.3 4.3 0 0 0 7.4 0M9 9.4v.6M15 9.4v.6" /></>,
  play: <path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="currentColor" strokeLinejoin="round" />,
  pause: <><rect x="6.5" y="5" width="3.6" height="14" fill="currentColor" stroke="none" /><rect x="13.9" y="5" width="3.6" height="14" fill="currentColor" stroke="none" /></>,
  volume: <><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M15.5 9a4 4 0 0 1 0 6" /><path d="M18 6.5a7.5 7.5 0 0 1 0 11" /></>,
  volumeOff: <><path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z" /><path d="M16 9.5l5 5M21 9.5l-5 5" /></>,
  mic: <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" /><path d="M12 18v3" /></>,
  micOff: <><rect x="9" y="3.5" width="6" height="11" rx="3" /><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0" /><path d="M12 18v3" /><path d="M4 4l16 16" /></>,
  headphones: <><path d="M4.5 15v-3a7.5 7.5 0 0 1 15 0v3" /><rect x="3.5" y="14" width="4" height="6" rx="1" /><rect x="16.5" y="14" width="4" height="6" rx="1" /></>,
  door: <><path d="M6.5 20V4h11v16" /><path d="M3.5 20h17" /><path d="M14 12.2v.1" /></>,
  headphonesOff: <><path d="M4.5 15v-3a7.5 7.5 0 0 1 15 0v3" /><rect x="3.5" y="14" width="4" height="6" rx="1" /><rect x="16.5" y="14" width="4" height="6" rx="1" /><path d="M4 4l16 16" /></>,
  cc: <><rect x="3" y="5.5" width="18" height="13" rx="1.5" /><path d="M7 14.5h4M13 14.5h4M7 11h7" /></>,
  screen: <><rect x="3" y="4.5" width="18" height="12" rx="1.5" /><path d="M12 16.500V20M8 20h8" /><path d="M12 13V8M9.500 10.300L12 7.800l2.500 2.500" /></>,
  globe: <><circle cx="12" cy="12" r="8.5" /><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.3 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.3-3.8-8.5s1.2-6.1 3.8-8.5z" /></>,
  keyboard: <><rect x="2.5" y="6.5" width="19" height="11" rx="1.5" /><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7.5 14h9" /></>,
  fullscreen: <path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5" />,
  fullscreenExit: <path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5" />,
  send: <><path d="M4.5 12L20 4.5 15.5 20l-3.5-6.5z" /><path d="M12 13.5L20 4.5" /></>,
  back: <path d="M14.5 6l-6 6 6 6" />,
  exit: <><path d="M10 4H5.5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1H10" /><path d="M10 12h10" /><path d="M16 8l4 4-4 4" /></>,
  ahead: <path d="M9.5 6l6 6-6 6" />,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  users: <><circle cx="9" cy="8.5" r="3.2" /><path d="M3.5 19a5.5 5.5 0 0 1 11 0" /><circle cx="17" cy="9.5" r="2.6" /><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5" /></>,
} satisfies Record<string, ReactNode>;

export function Icon({ name, small }: { name: keyof typeof PATHS; small?: boolean }) {
  return (
    <svg className={small ? 'icon icon--sm' : 'icon'} viewBox="0 0 24 24" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
