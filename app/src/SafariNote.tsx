import { useState } from 'react';

/** Shown on Safari: PopcornSync is built and tested for Chrome. */
export function SafariNote({ url, onContinue }: { url: string; onContinue: () => void }) {
  const [note, setNote] = useState('');
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(url);
      setNote('Link copied.');
    } catch {
      setNote('Could not copy. Select the link above and copy it.');
    }
  };
  return (
    <section className="safari-note" role="alert">
      <p>PopcornSync works best in Chrome. Open this link in Chrome:</p>
      <p>
        <code className="link">{url}</code>
      </p>
      <p>
        <button onClick={() => void copy()}>Copy link</button> {note && <span className="muted">{note}</span>}
      </p>
      <p>
        <a href="#continue" className="muted" onClick={(e) => { e.preventDefault(); onContinue(); }}>
          Continue anyway
        </a>
      </p>
    </section>
  );
}
