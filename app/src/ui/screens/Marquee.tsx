// The lobby's marquee board: tonight's movie, choosing one, the checks and the countdown.
import type { CSSProperties, ReactNode } from 'react';
import { languageName } from '../../subs/files.ts';
import { formatTime } from '../../sync/notes.ts';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { is4k, lengthWords, mbps, type Failure } from '../night/movie.ts';
import { canPickFolder } from '../../views/pickFiles.ts';
import { Icon } from '../icons.tsx';
import { Big } from '../parts.tsx';
import { t } from '../strings.ts';
import { ShareRow } from './Sharing.tsx';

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

function chips(s: NightSnapshot, name: string): string[] {
  const m = s.movie!;
  const out = [lengthText(m.durationSec), pictureText(m.width, m.height, m.hdr), t(m.channels >= 6 ? 'movie.sound.51' : 'movie.sound.stereo')];
  const file = s.subs.file;
  if (file) {
    const language = languageName(file.language);
    out.push(language ? t(file.found ? 'movie.subs.found' : 'movie.subs.added', { language }) : t('movie.subs.unknown'));
  } else out.push(t('movie.subs.none'));
  if (s.role === 'host' && s.canPlay.them !== null) out.push(t(s.canPlay.them ? 'movie.playsThere' : 'movie.notThere', { name }));
  if (s.speed.measured !== null && !s.speed.slow) out.push(t('movie.streamsFine'));
  return out;
}

function Board({ dim, eyebrow, children }: { dim?: boolean; eyebrow: string; children: ReactNode }) {
  return (
    <section className={dim ? 'marquee marquee--dim lobby-width' : 'marquee lobby-width'} aria-labelledby="lobby-h">
      <div className="marquee__inner">
        <p className="marquee__eyebrow mq">{eyebrow}</p>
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

function Buttons({ choose, label, primary }: { choose: Choose; label: string; primary?: boolean }) {
  return (
    <div className="movie-row__actions">
      <button type="button" className={primary ? 'btn btn--primary' : 'btn btn--secondary btn--sm'} onClick={choose.files}>
        {primary && <Icon name="folder" />}{primary ? <Big>{label}</Big> : label}
      </button>
      {canPickFolder() && <button type="button" className="btn btn--ghost btn--sm" onClick={choose.folder}>{t('lobby.chooseFolder')}</button>}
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
  choose: Choose;
}

export function Marquee({ night: s, engine, name, present, waited, choose }: MarqueeProps) {
  if (s.stage === 'countdown' && s.movie) {
    return (
      <Board eyebrow={t('lobby.tonight')}>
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
      <Board dim eyebrow={t('themOffline.eyebrow', { name })}>
        <Plain>{t('themOffline.title', { name })}</Plain>
        <p className="marquee__text">{waited === null ? t('lobby.keepOpen', { name }) : t('themOffline.waited', { minutes: waited, name })}</p>
      </Board>
    );
  }
  if (s.movie) {
    return (
      <Board eyebrow={t('lobby.tonight')}>
        <div className="movie-row">
          <MovieTitle title={s.movie.title} />
          {s.role === 'host' && !s.speed.warn && <Buttons choose={choose} label={t('lobby.change')} />}
        </div>
        {s.speed.warn ? <SpeedBar measured={s.speed.measured!} need={s.speed.need!} name={name} />
          : <ul className="chips">{chips(s, name).map((c) => <li key={c} className="chip">{c}</li>)}</ul>}
        {s.resume !== null && <p className="marquee__text">{t('lobby.left', { time: formatTime(s.resume) })}</p>}
        {s.role === 'viewer' && <ChooseYourself choose={choose} />}
        <ShareRow night={engine} snapshot={s} name={name} small />
        {s.notice === 'noMovie' && <p className="marquee__text" role="alert">{t('lobby.noMovie')}</p>}
        {s.subs.problem && <p className="marquee__text" role="alert">{s.subs.problem}</p>}
      </Board>
    );
  }
  if (s.role === 'viewer') {
    return (
      <Board dim eyebrow={t('lobby.tonight')}>
        <Plain>{t('lobby.choosing', { name })}</Plain>
        <p className="marquee__text">{t('lobby.choosingBody', { name })}</p>
        <Last last={s.last} />
        <ChooseYourself choose={choose} />
        <ShareRow night={engine} snapshot={s} name={name} />
        {s.notice === 'noMovie' && <p className="marquee__text" role="alert">{t('lobby.noMovie')}</p>}
      </Board>
    );
  }
  return (
    <Board dim eyebrow={t('lobby.tonight')}>
      <Quiet>{t('lobby.notChosen')}</Quiet>
      <Last last={s.last}>{s.last && ` ${s.last.mine ? t('lobby.lastMine') : t('lobby.lastTheirs', { name })}`}</Last>
      <div className="drop">
        <Icon name="film" />
        <p className="drop__text"><strong>{t('lobby.chooseTitle')}</strong>{t('lobby.chooseBody')}</p>
        <Buttons choose={choose} label={t('lobby.choose')} primary />
      </div>
      <ShareRow night={engine} snapshot={s} name={name} />
      {s.notice === 'noMovie' && <p className="marquee__text" role="alert">{t('lobby.noMovie')}</p>}
    </Board>
  );
}

/** The movie the two have not finished. */
function Last({ last, children }: { last: NightSnapshot['last']; children?: ReactNode }) {
  return last && <p className="marquee__text">{t('lobby.last', { time: formatTime(last.sec), title: last.title })}{children}</p>;
}

function ChooseYourself({ choose }: { choose: Choose }) {
  return (
    <p className="marquee__meta">
      {t('lobby.chooseYourselfAsk')}
      {/* The other person's movie stays until a file is really picked. */}
      <button type="button" className="link-btn" onClick={choose.files}>{t('lobby.chooseYourself')}</button>
      {canPickFolder() && <button type="button" className="link-btn" onClick={choose.folder}>{t('lobby.chooseFolder')}</button>}
    </p>
  );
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
