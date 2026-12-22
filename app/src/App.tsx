import { useCallback, useState } from 'react';
import { SafariNote } from './SafariNote.tsx';
import { detectCurrentBrowser } from './browserCheck.ts';
import { LocalMovieView } from './views/LocalMovieView.tsx';
import { NetDevPanel } from './views/NetDevPanel.tsx';
import { StreamDevPanel } from './views/StreamDevPanel.tsx';
import type { LocalPlayer } from './media/localPlayer.ts';
import type { LocalProvider } from './stream/localProvider.ts';
import { SubsSession } from './subs/index.ts';

export function App() {
  const [dismissed, setDismissed] = useState(false);
  // One for the page: the movie view picks the file, the streaming panel shows and shares it.
  const [subs] = useState(() => new SubsSession());
  // The provider of the movie playing below: the streaming panel serves the viewer from it.
  const [provider, setProvider] = useState<LocalProvider | null>(null);
  const [player, setPlayer] = useState<LocalPlayer | null>(null);
  // While the host watches together, the movie view's seeks go through sync (so both seek).
  const [seekVia, setSeekVia] = useState<((sec: number) => void) | null>(null);
  const onSeekVia = useCallback((fn: ((sec: number) => void) | null) => setSeekVia(() => fn), []);
  const showNote = detectCurrentBrowser().isSafari && !dismissed;
  return (
    <main>
      <h1>PopcornSync</h1>
      {showNote ? (
        <SafariNote url={location.href} onContinue={() => setDismissed(true)} />
      ) : (
        <>
          <NetDevPanel />
          <StreamDevPanel provider={provider} subs={subs} player={player} onSeekVia={onSeekVia} />
          <LocalMovieView subs={subs} onProvider={setProvider} onPlayer={setPlayer} seekVia={seekVia} />
        </>
      )}
    </main>
  );
}
