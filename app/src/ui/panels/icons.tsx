// The panels' icons, from docs/design/mockups/kit.js.
import type { ReactNode } from 'react';

const PATHS = {
  history: <><path d="M4 12a8 8 0 1 0 2.5-5.8" /><path d="M4 4.5V8h3.5" /><path d="M12 8v4l3 2" /></>,
  settings: <><path d="M4 7h9M17 7h3M4 17h3M11 17h9" /><rect x="13" y="5" width="4" height="4" /><rect x="7" y="15" width="4" height="4" /></>,
  close: <path d="M6 6l12 12M18 6L6 18" />,
  send: <><path d="M4.5 12L20 4.5 15.5 20l-3.5-6.5z" /><path d="M12 13.5L20 4.5" /></>,
  lock: <><rect x="5" y="10.5" width="14" height="10" rx="1.5" /><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3" /></>,
  chat: <path d="M4 5.5h16v11.5h-9l-4.5 3.5V17H4z" />,
  cc: <><rect x="3" y="5.5" width="18" height="13" rx="1.5" /><path d="M7 14.5h4M13 14.5h4M7 11h7" /></>,
  plus: <path d="M12 5v14M5 12h14" />,
  minus: <path d="M5 12h14" />,
  copy: <><rect x="8.5" y="8.5" width="11" height="11" rx="1.5" /><path d="M15.5 8.5V5.5a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3" /></>,
  check: <path d="M5 12.5l4.5 4.5L19 7.5" />,
  eye: <><path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z" /><circle cx="12" cy="12" r="2.8" /></>,
  trash: <path d="M4.5 7h15M10 7V4.5h4V7M6.5 7l1 12.5h9l1-12.5" />,
  key: <><circle cx="8" cy="12" r="3.5" /><path d="M11.5 12h9M17.5 12v3M20.5 12v2.5" /></>,
  headphones: <><path d="M4.5 15v-3a7.5 7.5 0 0 1 15 0v3" /><rect x="3.5" y="14" width="4" height="6" rx="1" /><rect x="16.5" y="14" width="4" height="6" rx="1" /></>,
} satisfies Record<string, ReactNode>;

export function PanelIcon({ name, size }: { name: keyof typeof PATHS; size?: 'sm' | 'lg' }) {
  return (
    <svg className={size ? `icon icon--${size}` : 'icon'} viewBox="0 0 24 24" aria-hidden="true">
      {PATHS[name]}
    </svg>
  );
}
