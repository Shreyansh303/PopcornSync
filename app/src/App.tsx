import { useState } from 'react';
import { SafariNote } from './SafariNote.tsx';
import { detectCurrentBrowser } from './browserCheck.ts';
import { LocalMovieView } from './views/LocalMovieView.tsx';
import { NetDevPanel } from './views/NetDevPanel.tsx';
import { StreamDevPanel } from './views/StreamDevPanel.tsx';
import type { LocalProvider } from './stream/localProvider.ts';

export function App() {
  const [dismissed, setDismissed] = useState(false);
  // The provider of the movie playing below: the streaming panel serves the viewer from it.
  const [provider, setProvider] = useState<LocalProvider | null>(null);
  const showNote = detectCurrentBrowser().isSafari && !dismissed;
  return (
    <main>
      <h1>PopcornSync</h1>
      {showNote ? (
        <SafariNote url={location.href} onContinue={() => setDismissed(true)} />
      ) : (
        <>
          <NetDevPanel />
          <StreamDevPanel provider={provider} />
          <LocalMovieView onProvider={setProvider} />
        </>
      )}
    </main>
  );
}
