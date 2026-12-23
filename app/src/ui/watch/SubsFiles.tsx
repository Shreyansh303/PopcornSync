// The subtitle files of this movie, the one in use marked, and adding another: a line of its own in the
// timing bar. In the bar and not over the picture, so it never covers the subtitles.
import { fileLabels } from '../../subs/files.ts';
import type { SubsView } from '../../subs/session.ts';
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

export function SubsFiles({ subs, name, onUse, onAdd }: { subs: SubsView; name: string; onUse: (id: string) => void; onAdd: () => void }) {
  const files = listed(subs);
  const percent = getting(subs);
  return (
    <div className="subs-files" role="group" aria-label={t('subs.files', { name })}>
      {files.map((f) => (
        <button key={f.id} type="button" className="subs-file" aria-pressed={f.inUse} title={f.name} onClick={() => onUse(f.id)}>
          {f.inUse && <Icon name="check" small />}<span>{f.label}</span>
        </button>
      ))}
      <button key="add" type="button" className="btn btn--secondary btn--sm subs-files__add" onClick={onAdd}><Icon name="plus" small />{t(files.length ? 'subs.another' : 'subs.add')}</button>
      {percent !== null && <span className="subs-files__say">{t('settings.subsGetting', { percent })}</span>}
      {subs.problem && <span className="subs-files__say subs-files__say--problem" role="alert">{subs.problem}</span>}
    </div>
  );
}
