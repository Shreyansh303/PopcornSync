// The designed app's entry. The design's own stylesheets are the source of truth; ui.css holds what
// the mockups set inline and what a real window needs.
import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';
import '../../../docs/design/tokens.css';
import '../../../docs/design/components.css';
import './ui.css';
import './evening/evening.css';
import { DesignedApp, session } from './App.tsx';
import { CrashGate } from './evening/CrashGate.tsx';
import { listenForErrors } from './evening/errors.ts';
import { escInFullScreen } from './fullscreen.ts';
import { countVisit } from './visits.ts';

export function start(root: HTMLElement): void {
  listenForErrors();
  countVisit();
  escInFullScreen();
  createRoot(root).render(
    <StrictMode>
      <CrashGate session={session}>
        <DesignedApp />
      </CrashGate>
    </StrictMode>,
  );
}
