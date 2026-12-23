// The movie's sound tracks when there are several, its subtitles (files, and those inside the movie), the
// one in use marked, and adding another: lines of their own in the timing bar. In the bar and not over the picture, so it never covers the subtitles.
import { fileLabels } from '../../subs/files.ts';
import type { SubsView } from '../../subs/session.ts';
import type { MovieFacts } from '../night/messages.ts';
import type { InsideView } from '../night/engine.ts';
import { Icon } from '../icons.tsx';
import { t } from '../strings.ts';

export interface ListedFile {
  id: string;
  name: string;
  label: string;
  inUse: boolean;
}

/** This laptop's files, and the shared one while it is still on its way here. */
export function listed(subs: SubsView): ListedFile[] {
  const { file } = subs;
  const all = file && !subs.files.some((f) => f.id === file.id) ? [{ id: file.id, name: file.name, language: file.language, inUse: true }, ...subs.files] : subs.files;
  const labels = fileLabels(all);
  return all.map((f, i) => ({ id: f.id, name: f.name, label: labels[i]!, inUse: f.inUse }));
}

/** "40%" while the shared file is coming over, else null. */
export const getting = ({ file, problem }: SubsView): number | null => (file && !file.ready && !problem ? Math.floor((100 * file.received) / Math.max(1, file.size)) : null);

export interface InsideActions {
  inside: InsideView | null;
  onSound: (id: number) => void;
  onInside: (id: number) => void;
}

/** One of the movie's own, by its number: a mark on the one in use, a spinner on the one being got. */
export function Pick({ label, inUse, busy, onClick }: { label: string; inUse?: boolean; busy?: boolean; onClick: () => void }) {
  return (
    <button type="button" className="subs-file" aria-pressed={Boolean(inUse)} aria-busy={busy || undefined} title={label} onClick={onClick}>
      {busy ? <span className="spinner spinner--sm" aria-hidden="true" /> : inUse && <Icon name="check" small />}<span>{label}</span>
    </button>
  );
}

/** Which sound the movie plays with: the laptop with the file chooses, the other one is told. */
export function Sounds({ inside, sound, name, onSound }: { inside: InsideView | null; sound: MovieFacts['sound']; name: string; onSound: (id: number) => void }) {
  if (!inside) return sound ? <p className="subs-files subs-files__say">{t('sound.theirs', { label: sound.label, name })}</p> : null;
  if (!inside.sounds.length) return null;
  return (
    <div className="subs-files" role="group" aria-label={t('sound.of', { name })}>
      <span className="subs-files__of">{t('sound.title')}</span>
      {inside.sounds.map((s) => <Pick key={s.id} label={s.label} inUse={s.inUse && inside.changing === null} busy={inside.changing === s.id} onClick={() => onSound(s.id)} />)}
      {inside.soundFailed && <span className="subs-files__say subs-files__say--problem" role="alert">{t('sound.failed')}</span>}
    </div>
  );
}

export function SubsFiles({ subs, name, onUse, onAdd, inside, onInside }: { subs: SubsView; name: string; onUse: (id: string) => void; onAdd: () => void } & Omit<InsideActions, 'onSound'>) {
  const files = listed(subs);
  const percent = getting(subs);
  const reading = inside?.reading ?? null;
  return (
    <div className="subs-files" role="group" aria-label={t('subs.files', { name })}>
      {(inside?.sounds.length ?? 0) > 0 && <span className="subs-files__of">{t('timing.title')}</span>}
      {files.map((f) => (
        <button key={f.id} type="button" className="subs-file" aria-pressed={f.inUse} title={f.name} onClick={() => onUse(f.id)}>
          {f.inUse && <Icon name="check" small />}<span>{f.label}</span>
        </button>
      ))}
      {inside?.subs.map((s) => <Pick key={`in${s.id}`} label={s.label} busy={reading?.id === s.id} onClick={() => onInside(s.id)} />)}
      <button key="add" type="button" className="btn btn--secondary btn--sm subs-files__add" onClick={onAdd}><Icon name="plus" small />{t(files.length || inside?.subs.length ? 'subs.another' : 'subs.add')}</button>
      {percent !== null && <span className="subs-files__say">{t('settings.subsGetting', { percent })}</span>}
      {reading !== null && reading.percent > 0 && <span className="subs-files__say">{t('subs.reading', { percent: reading.percent })}</span>}
      {inside?.pictures && !files.length && <span className="subs-files__say">{t('subs.pictures')}</span>}
      {subs.problem && <span className="subs-files__say subs-files__say--problem" role="alert">{subs.problem}</span>}
    </div>
  );
}
