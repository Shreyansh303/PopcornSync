import { useState } from 'react';
import { SafariNote } from './SafariNote.tsx';
import { detectCurrentBrowser } from './browserCheck.ts';
import { LocalMovieView } from './views/LocalMovieView.tsx';
import { NetDevPanel } from './views/NetDevPanel.tsx';

export function App() {
  const [dismissed, setDismissed] = useState(false);
  const showNote = detectCurrentBrowser().isSafari && !dismissed;
  return (
    <main>
      <h1>PopcornSync</h1>
      {showNote ? (
        <SafariNote url={location.href} onContinue={() => setDismissed(true)} />
      ) : (
        <>
          <NetDevPanel />
          <LocalMovieView />
        </>
      )}
    </main>
  );
}
