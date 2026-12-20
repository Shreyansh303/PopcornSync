import { useState } from 'react';
import { SafariNote } from './SafariNote.tsx';
import { detectCurrentBrowser } from './browserCheck.ts';
import { LocalMovieView } from './views/LocalMovieView.tsx';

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
          <section className="room-placeholder">
            <h2>Watch together</h2>
            <p className="muted">Rooms are coming in a later step.</p>
          </section>
          <LocalMovieView />
        </>
      )}
    </main>
  );
}
