// Esc in full screen. Chrome takes it to leave full screen, whatever else it was meant for: closing the chat
// box then ended the full screen too. With the Keyboard Lock API the page gets the key, and gives it to
// whatever is open; with nothing open it leaves full screen, as ever. Held down, it always does (Chrome's own
// way out). Browsers without the API (Safari, Firefox) go on as before.

interface KeyboardLock { lock?(keys: string[]): Promise<void> }

export function escInFullScreen(): void {
  document.addEventListener('fullscreenchange', () => {
    if (document.fullscreenElement) void (navigator as { keyboard?: KeyboardLock }).keyboard?.lock?.(['Escape']).catch(() => {});
  });
  // Before anyone else has the key, for what is open now; and after everyone, for whether they used it.
  window.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape' || e.repeat || e.isComposing || !document.fullscreenElement || document.querySelector('dialog[open]')) return;
    window.setTimeout(() => {
      if (!e.defaultPrevented && document.fullscreenElement) void document.exitFullscreen().catch(() => {});
    });
  }, true);
}
