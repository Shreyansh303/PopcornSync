// Mute and unmute outside the movie: the lobby's and the end screen's top bar, and M on both.
import { Icon } from '../icons.tsx';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { t } from '../strings.ts';

/** What M and the button do: mute or unmute, or ask for a microphone that is not on. */
export function pressMic(night: Night | null): void {
  const mic = night?.voice?.stats().mic;
  if (!mic) return;
  if (mic === 'on') night!.voice!.toggleMute();
  else if (mic !== 'asking') night!.askMic();
}

export function MicButton({ night, mic, muted }: { night: Night | null } & Pick<NightSnapshot, 'mic' | 'muted'>) {
  if (!night || mic === null || mic === 'asking') return null;
  const on = mic === 'on';
  const quiet = !on || muted;
  return (
    <button type="button" className={`btn btn--sm ${quiet ? 'btn--secondary' : 'btn--ghost'}`} onClick={() => pressMic(night)}>
      <Icon name={quiet ? 'micOff' : 'mic'} small />{t(!on ? 'mic.allow' : muted ? 'lobby.unmute' : 'lobby.mute')}
    </button>
  );
}
