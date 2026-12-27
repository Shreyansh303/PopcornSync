// Smaller, the size now, bigger: in the subtitles bar and in Settings. For this laptop alone.
import { sizeBeside } from '../../subs/settings.ts';
import { Icon } from '../icons.tsx';
import { t } from '../strings.ts';

export function SizeSteps({ size, onStep }: { size: number; onStep: (dir: 1 | -1) => void }) {
  const step = (dir: 1 | -1) => {
    const label = t(dir > 0 ? 'subs.bigger' : 'subs.smaller');
    // Not `disabled`: at the last size that would take the focus away from the keyboard.
    return (
      <button type="button" className="icon-btn" aria-label={label} title={label} aria-disabled={sizeBeside(size, dir) === size} onClick={() => onStep(dir)}>
        <Icon name={dir > 0 ? 'plus' : 'minus'} />
      </button>
    );
  };
  return <>{step(-1)}<output className="size-steps__value tnum" aria-live="polite">{size}%</output>{step(1)}</>;
}
