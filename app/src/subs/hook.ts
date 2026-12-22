// window.popcornSubs: the subtitle hook for checks from a script.
//
//   popcornSubs.state()        the shared file and timing as this side shows them (SubsSession.view()).
//   popcornSubs.cueCount()     cues in the file held, 0 while there is none.
//   popcornSubs.at(sec)        the text of the cues at a movie time, with the shared timing.
//   popcornSubs.onScreen()     the text on screen now.
//   popcornSubs.stats()        pagesSent, pagesReceived, rejected, statesSent.
//   popcornSubs.settings()     on, size, box.
//   popcornSubs.add(name, text), popcornSubs.retime(ms), popcornSubs.reset(), popcornSubs.remove()
//   popcornSubs.preview(on)    for checks without a movie: draw over the page's first video, by its
//                              own time.
import type { SubsSession, SubsStats, SubsView } from './session.ts';
import type { SubsSettings } from './settings.ts';
import type { Cue } from './srt.ts';

export const cueText = (c: Cue): string => c.spans.map((s) => s.text).join('');

export interface SubsHook {
  state(): SubsView;
  cueCount(): number;
  at(sec: number): string[];
  onScreen(): string[];
  stats(): SubsStats;
  settings(): SubsSettings;
  add(name: string, text: string): Promise<boolean>;
  retime(ms: number): void;
  reset(): void;
  remove(): void;
  preview(on: boolean): void;
}

declare global {
  interface Window {
    popcornSubs?: SubsHook;
  }
}

/** Installs window.popcornSubs; returns the uninstall. */
export function installSubsHook(session: SubsSession, ui: Pick<SubsHook, 'onScreen' | 'settings' | 'preview'>): () => void {
  const hook: SubsHook = {
    state: () => session.view(),
    cueCount: () => session.view().file?.cues ?? 0,
    at: (sec) => session.cuesAt(sec).map(cueText),
    stats: () => session.stats(),
    add: (name, text) => session.add(name, new TextEncoder().encode(text)),
    retime: (ms) => session.nudge(ms),
    reset: () => session.resetTiming(),
    remove: () => session.remove(),
    ...ui,
  };
  window.popcornSubs = hook;
  return () => {
    if (window.popcornSubs === hook) delete window.popcornSubs;
  };
}
