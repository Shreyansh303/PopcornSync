// The lobby's marquee board: what there is to choose from, or tonight's movie, the checks and the countdown.
// What goes well is not said; what doesn't is.
import { useLayoutEffect, useRef, type CSSProperties, type ReactNode } from 'react';
import { languageName } from '../../subs/files.ts';
import { formatTime } from '../../sync/notes.ts';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { is4k, lengthWords, mbps, type Failure } from '../night/movie.ts';
import { canPickFolder } from '../../views/pickFiles.ts';
import { Icon } from '../icons.tsx';
import { Big, Quieter } from '../parts.tsx';
import { t } from '../strings.ts';
import { usePanels } from '../panels/context.ts';
import { ShareTile } from './Sharing.tsx';

export interface Choose {
  files: () => void;
  folder: () => void;
  /** Subtitles alone, for both. */
  subs: () => void;
  movie: (index: number) => void;
}

export function lengthText(sec: number): string {
  const { h, min } = lengthWords(sec);
  return h ? t('movie.length', { h, min }) : t('movie.minutes', { min });
}

const pictureText = (width: number, height: number, hdr: boolean): string =>
  is4k(width, height) ? t(hdr ? 'movie.picture.4khdr' : 'movie.picture.4k') : width >= 1900 ? t('movie.picture.1080') : t('movie.picture.other', { height });

/** What the movie is, on one line. */
function Facts({ night: s, choose, name }: { night: NightSnapshot; choose: Choose; name: string }) {
  const panels = usePanels();
  const m = s.movie!;
  const file = s.subs.file;
  const settings = () => { panels.setTab('subs'); if (panels.open !== 'settings') panels.toggle('settings'); };
  return (
    <p className="facts">
      <span>{lengthText(m.durationSec)}</span>
      <span>{pictureText(m.width, m.height, m.hdr)}</span>
      {m.sound && (s.inside ? <button type="button" className="facts__subs" title={t('movie.sound.change')} onClick={settings}><Icon name="volume" small />{m.sound.label}</button>
        : <span className="facts__sound"><Icon name="volume" small />{m.sound.label}</span>)}
      {file ? (
        <button type="button" className="facts__subs" title={t('movie.subs.change')} onClick={settings}>
          <Icon name="cc" small />{languageName(file.language) ?? t('movie.subs.unknown')}
        </button>
      ) : <button type="button" className="trouble" title={t('movie.subs.add')} onClick={s.inside?.subs.length ? settings : choose.subs}>{t(s.inside?.subs.length ? 'movie.subs.inside' : 'movie.subs.none')}</button>}
      {s.role === 'host' && s.canPlay.them === false && <span className="is-trouble">{t('movie.notThere', { name })}</span>}
      {/* On Start it says so by itself. */}
      {s.resume !== null && s.role === 'viewer' && !s.ready.you && <span>{t('lobby.left', { time: formatTime(s.resume) })}</span>}
    </p>
  );
}

function Board({ dim, eyebrow, children }: { dim?: boolean; eyebrow?: string; children: ReactNode }) {
  return (
    <section className={dim ? 'marquee marquee--dim lobby-width' : 'marquee lobby-width'} aria-labelledby="lobby-h">
      <div className="marquee__inner">
        {eyebrow && <p className="marquee__eyebrow mq">{eyebrow}</p>}
        {children}
      </div>
    </section>
  );
}

const Quiet = ({ children }: { children: ReactNode }) => <h1 id="lobby-h" className="marquee__title marquee__title--quiet mq">{children}</h1>;
/** The longer the title, the smaller its letters (ui.css), so that it takes a line or two and the lobby still fits. */
const MovieTitle = ({ title }: { title: string }) => (
  <h1 id="lobby-h" className="marquee__title marquee__title--movie mq" title={title} style={{ '--len': title.length } as CSSProperties}>{title}</h1>
);
const Plain = ({ children }: { children: ReactNode }) => <h1 id="lobby-h" className="marquee__title mq">{children}</h1>;

/** Everything there is to choose from, equally big: from this laptop a movie or a folder, on one ticket, and the screen. */
function Choices({ choose, engine, night: s, name }: { choose: Choose; engine: Night | null; night: NightSnapshot; name: string }) {
  const folder = canPickFolder();
  return (
    <div className={s.screen ? 'choices' : 'choices choices--one'}>
      <div className={folder ? 'choices__ticket' : 'choices__ticket choices__ticket--one'}>
        <button type="button" className="tile tile--main mq" data-choice aria-label={t('lobby.choose')} title={t('lobby.chooseTip')} onClick={choose.files}>
          <Icon name="film" /><span>{t('lobby.aMovie')}</span>
        </button>
        {folder && (
          <button type="button" className="tile tile--main mq" aria-label={t('lobby.chooseFolder')} title={t('lobby.chooseFolder')} onClick={choose.folder}>
            <Icon name="folder" /><span>{t('lobby.aFolder')}</span><span className="tile__hint">{t('lobby.folderHint')}</span>
          </button>
        )}
      </div>
      <ShareTile night={engine} snapshot={s} name={name} />
    </div>
  );
}

export interface MarqueeProps {
  night: NightSnapshot;
  engine: Night | null;
  name: string;
  /** The other person is linked. */
  present: boolean;
  /** Alone for a long time on the side that came by a link (F5): the minutes. */
  waited: number | null;
  /** The other one is online, and there is no link to them yet. */
  linking?: boolean;
  choose: Choose;
  /** The choices are up again, over the movie there is. It stays until something else is really picked. */
  changing: boolean;
  onChanging: (on: boolean) => void;
  /** From the beginning, instead of from where they left it. */
  onFromStart: () => void;
}

export function Marquee({ night: s, engine, name, present, linking, waited, choose, changing, onChanging, onFromStart }: MarqueeProps) {
  // The button that was pressed is gone: the focus goes to the first choice, and back.
  const board = useRef<HTMLDivElement>(null);
  const was = useRef(changing);
  useLayoutEffect(() => {
    if (was.current === changing) return;
    was.current = changing;
    if (!document.activeElement || document.activeElement === document.body) board.current?.querySelector<HTMLElement>(changing ? '[data-choice]' : '[data-change]')?.focus({ preventScroll: true });
  }, [changing]);
  return <div ref={board} className="lobby-board">{boardOf({ night: s, engine, name, present, linking, waited, choose, changing, onChanging, onFromStart })}</div>;
}

function boardOf({ night: s, engine, name, present, linking, waited, choose, changing, onChanging, onFromStart }: MarqueeProps): ReactNode {
  if (s.stage === 'countdown' && s.movie) {
    return (
      <Board>
        <MovieTitle title={s.movie.title} />
        <p className="countdown mq">{t('lobby.countdown', { n: s.countdown ?? 1 })}</p>
        {s.startedBy === 'them' && <p className="marquee__text">{t('lobby.startedBy', { name })}</p>}
      </Board>
    );
  }
  if (s.checking) {
    return (
      <Board dim eyebrow={t('lobby.tonight')}>
        <Quiet>{t('lobby.checking')}</Quiet>
        <span className="spinner" aria-hidden="true" />
      </Board>
    );
  }
  if (s.failure) return <FailureBoard failure={s.failure} choose={choose} />;
  if (s.choices) {
    return (
      <Board dim eyebrow={t('lobby.tonight')}>
        <Quiet>{t('lobby.which')}</Quiet>
        <div className="actions">
          {s.choices.map((movie, i) => <button key={movie + i} type="button" className="btn btn--secondary btn--sm" onClick={() => choose.movie(i)}>{movie}</button>)}
          <button type="button" className="btn btn--ghost btn--sm" onClick={() => choose.movie(-1)}>{t('lobby.whichNone')}</button>
        </div>
      </Board>
    );
  }
  // F4 and F5: the viewer with nobody there. A movie chosen before went with them.
  if (s.role === 'viewer' && s.seat === 'joiner' && !present) {
    return (
      <Board dim>
        <Plain>{t(linking ? 'status.connecting' : 'themOffline.title', { name })}</Plain>
        <p className="marquee__text">{linking ? t('lobby.linking', { name }) : waited === null ? t('lobby.keepOpen', { name }) : t('themOffline.waited', { minutes: waited, name })}</p>
      </Board>
    );
  }
  const said = (
    <>
      {s.screen?.endedByThem && <p className="marquee__text" role="status">{t('share.endedByThem', { name })}</p>}
      {s.notice === 'noMovie' && <p className="marquee__text" role="alert">{t('lobby.noMovie')}</p>}
      {s.subs.problem && <p className="marquee__text" role="alert">{s.subs.problem}</p>}
    </>
  );
  const viewer = s.role === 'viewer';
  if (changing || (!s.movie && !viewer)) {
    return (
      <Board dim>
        <h1 id="lobby-h" className="sr-only">{t(changing ? 'lobby.chooseOther' : 'lobby.notChosen')}</h1>
        <Choices choose={choose} engine={engine} night={s} name={name} />
        {changing ? <div className="board-row"><Quieter icon="back" onClick={() => onChanging(false)}>{s.movie ? t('lobby.keep', { title: s.movie.title }) : t('lobby.back')}</Quieter></div> : <Last last={s.last} />}
        {said}
      </Board>
    );
  }
  const other = <Quieter icon="film" data-change onClick={() => onChanging(true)}>{t(viewer ? 'lobby.chooseYourself' : 'lobby.change')}</Quieter>;
  if (s.movie) {
    return (
      <Board>
        <MovieTitle title={s.movie.title} />
        <div className="board-row">
          {s.speed.warn ? <SpeedBar measured={s.speed.measured!} need={s.speed.need!} name={name} /> : <Facts night={s} choose={choose} name={name} />}
          <div className="board-row__end">
            {s.resume !== null && !s.speed.warn && <Quieter icon="refresh" disabled={!s.start.allowed} onClick={onFromStart}>{t('lobby.fromStart')}</Quieter>}
            {/* The card under it has its own button for that. */}
            {(viewer || !s.speed.warn) && other}
          </div>
        </div>
        {said}
      </Board>
    );
  }
  return (
    <Board dim>
      <Quiet>{t('lobby.choosing', { name })}</Quiet>
      <Last last={s.last} />
      <div className="board-row">{other}</div>
      {said}
    </Board>
  );
}

/** The movie the two have not finished. */
function Last({ last }: { last: NightSnapshot['last'] }) {
  return last && <p className="last"><Icon name="refresh" small /><span>{t('lobby.last', { time: formatTime(last.sec), title: last.title })}</span></p>;
}

/** C6: what the link does against what the movie needs (the mark sits at 70 %). */
function SpeedBar({ measured, need, name }: { measured: number; need: number; name: string }) {
  return (
    <div className="speed">
      <div className="speed__bar">
        <div className="speed__fill" style={{ width: `${Math.min(100, (70 * measured) / need)}%` }} />
        <div className="speed__need" style={{ left: '70%' }} />
      </div>
      <div className="speed__legend"><span>{t('slow.speed', { name, speed: mbps(measured) })}</span><span>{t('slow.need', { need: mbps(need) })}</span></div>
    </div>
  );
}

/** C5. */
function FailureBoard({ failure: f, choose }: { failure: Failure; choose: Choose }) {
  const length = f.durationSec === null ? null : lengthText(f.durationSec);
  const checks: { ok: boolean; text: string }[] = [];
  // For a file that was read, what passed and what didn't.
  if (f.reason === 'dv' || f.reason === 'audio' || f.reason === 'cant') {
    checks.push({ ok: true, text: t('check.file') });
    if (length && f.width && f.height) {
      checks.push({ ok: true, text: is4k(f.width, f.height) ? t('check.picture', { length }) : t('check.pictureOther', { height: f.height, length }) });
    }
    if (f.reason === 'dv') {
      if (f.channels) checks.push({ ok: true, text: t(f.channels >= 6 ? 'check.sound' : 'check.soundStereo') });
      checks.push({ ok: false, text: t('check.hdr', { type: t('check.dvOnly') }) });
    }
  }
  return (
    <>
      <Board dim eyebrow={t('fail.eyebrow')}>
        <h1 id="lobby-h" className="marquee__title marquee__title--file mq">{f.fileName}</h1>
        <div className="movie-row">
          <ul className="chips">
            {length && <li className="chip">{length}</li>}
            {f.width && f.height ? <li className="chip">{pictureText(f.width, f.height, false)}</li> : null}
            {f.reason === 'dv' && <li className="chip">{t('check.dvOnly')}</li>}
          </ul>
          <div className="movie-row__actions">
            <button type="button" className="btn btn--primary btn--sm" onClick={choose.files}><Icon name="folder" /><Big>{t('fail.chooseAnother')}</Big></button>
          </div>
        </div>
      </Board>
      <section className="check-card lobby-width" role="alert">
        <div>
          <h2 className="mq">{t('fail.why')}</h2>
          <p>{t(`fail.${f.reason}.body`)}</p>
          <p>{t(`fail.${f.reason}.fix`)}</p>
        </div>
        {checks.length > 0 && (
          <div>
            <h2 className="mq">{t('fail.checked')}</h2>
            <ul className="checks">
              {checks.map((c) => <li key={c.text} data-state={c.ok ? undefined : 'fail'}><Icon name={c.ok ? 'check' : 'close'} />{c.text}</li>)}
            </ul>
          </div>
        )}
      </section>
    </>
  );
}
