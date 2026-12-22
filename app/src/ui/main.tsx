// The designed app's entry. The design's own stylesheets are the source of truth; ui.css holds what
// the mockups set inline and what a real window needs.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../docs/design/tokens.css';
import '../../../docs/design/components.css';
import './ui.css';
import favicon from '../../../docs/design/brand/popcornsync-favicon.svg';
import './evening/evening.css';
import { DesignedApp, session } from './App.tsx';
import { CrashGate } from './evening/CrashGate.tsx';
import { listenForErrors } from './evening/errors.ts';

export function start(root: HTMLElement): void {
  const icon = document.createElement('link');
  icon.rel = 'icon';
  icon.href = favicon;
  document.head.append(icon);
  listenForErrors();
  createRoot(root).render(
    <StrictMode>
      <CrashGate session={session}>
        <DesignedApp />
      </CrashGate>
    </StrictMode>,
  );
}
