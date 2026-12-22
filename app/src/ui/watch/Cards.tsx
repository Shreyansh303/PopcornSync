// The cards in the middle of the picture (D8, D9, D13, D14, D18) and the states without a picture.
import { useEffect, useRef, type ReactNode } from 'react';
import { isTextField } from '../../chat/keys.ts';
import { formatTime } from '../../sync/notes.ts';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { Icon } from '../icons.tsx';
import type { Choose } from '../screens/Marquee.tsx';
import { Big } from '../parts.tsx';
import { t } from '../strings.ts';
import { StorageCard } from '../evening/StorageCard.tsx';
import type { SyncNow } from './hooks.ts';

/**
 * A card. A blocking one (role alertdialog) takes the focus when it appears, on the button marked
 * data-autofocus or on itself, but never out of a text field: a message half typed stays where it is.
 */
export function Card({ role, title, icon, children, actions, small }: {
  role: 'status' | 'alert' | 'alertdialog';
  title?: string;
  icon?: ReactNode;
  children?: ReactNode;
  actions?: ReactNode;
  small?: boolean;
}) {
  const card = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (role !== 'alertdialog' || isTextField(document.activeElement) || document.querySelector('dialog[open], .help')) return;
    (card.current!.querySelector<HTMLElement>('[data-autofocus]') ?? card.current!).focus();
  }, [role, title]);
  return (
    <div ref={card} className={small ? 'state-card state-card--small' : 'state-card'} role={role} tabIndex={-1} aria-labelledby={title ? 'card-h' : undefined} aria-label={title || role !== 'alertdialog' ? undefined : t('watch.backToLobby')}>
      {title && (
        <div className="state-card__head">
          {icon}
          <h2 id="card-h" className="state-card__title mq">{title}</h2>
        </div>
      )}
      {children}
      {actions && <div className="state-card__actions">{actions}</div>}
    </div>
  );
}

const spinner = <span className="spinner spinner--lg" />;

export interface CardsProps {
  night: Night;
  s: NightSnapshot;
  now: SyncNow;
  name: string;
  choose: Choose;
  hasVideo: boolean;
}

/** Which card is up, or null. Dimmed: the picture behind it is darkened. */
export function cardFor({ night, s, now, name, choose, hasVideo }: CardsProps): { key: string; dim: boolean; node: ReactNode } | null {
  const host = s.role === 'host';
  const session = () => night.parts().together?.session;
  /** Out of a movie that can't go on, for both, from either laptop. */
  const leave = <button type="button" className="btn btn--secondary btn--sm" onClick={() => night.backToLobby()}>{t('watch.backToLobby')}</button>;
  const body = (text: string) => <p className="state-card__body">{text}</p>;
  const card = (key: string, node: ReactNode, dim = hasVideo) => ({ key, dim, node });

  if (s.needFile) {
    return card('file', (
      <Card role="alertdialog" title={t('file.title')} icon={<span className="state-card__icon"><Icon name="folder" /></span>}
        actions={<>
          <button type="button" className="btn btn--primary btn--sm" data-autofocus aria-disabled={s.checking} onClick={() => !s.checking && choose.files()}><Icon name="folder" /><Big>{t('file.choose')}</Big></button>
          {leave}
        </>}>
        {body(t('file.body', { time: formatTime(s.needFile.resumeSec) }))}
        {s.checking && body(t('lobby.checking'))}
        {s.notice === 'wrongFile' && <p className="state-card__body" role="alert">{t('file.wrongFile', { filename: s.needFile.title })}</p>}
        {s.failure && <p className="state-card__body" role="alert">{t(`fail.${s.failure.reason}.body`)}</p>}
        {s.notice === 'noMovie' && <p className="state-card__body" role="alert">{t('lobby.noMovie')}</p>}
      </Card>
    ));
  }
  if (s.waitingForFile) {
    return card('theirFile', <Card role="status" actions={leave}>{body(t('file.viewer', { name, time: formatTime(s.waitingForFile.resumeSec) }))}</Card>);
  }
  if (s.playerError) return card('error', <Card role="alert" actions={leave}>{body(t('watch.playerError'))}</Card>);
  if (!hasVideo) return card('loading', <Card role="status" actions={leave}>{body(t('watch.loading'))}</Card>);

  if (now.trouble === 'lost') {
    const time = formatTime(now.at);
    const text = now.left ? t(host ? 'lost.bodyLeft' : 'lost.bodyLeftViewer', { name, time }) : t(host ? 'lost.body' : 'lost.bodyViewer', { name, time });
    return card('lost', (
      <Card role="alertdialog" title={t(now.waitChosen ? 'lost.waiting' : 'lost.title', { name })} icon={<span className="state-card__icon"><Icon name="wifiOff" /></span>}
        actions={!host ? leave : <>
          {!now.waitChosen && <button type="button" className="btn btn--primary btn--sm" data-autofocus onClick={() => session()?.chooseWait()}><Big>{t('lost.wait', { name })}</Big></button>}
          <button type="button" className="btn btn--secondary btn--sm" onClick={() => session()?.chooseAlone()}>{t('lost.alone')}</button>
          {now.waitChosen && leave}
        </>}>
        {body(text)}
      </Card>
    ));
  }
  if (now.trouble === 'reconnecting') {
    return card('reconnecting', (
      <Card role="status" title={t('reconnect.title', { name })} icon={spinner}>{body(t('reconnect.body', { name, time: formatTime(now.at) }))}</Card>
    ));
  }
  // ---- A full disk (D17, T24) ----
  if (s.full || s.theirFull) return card('storage', <StorageCard night={night} s={s} name={name} leave={leave} />);
  if (now.trouble === 'friend') {
    return card('friend', (
      <Card role="status" title={t('friend.title', { name })} icon={spinner}
        actions={<>
          {host && now.phase === 'dropped-out' && <button type="button" className="btn btn--secondary btn--sm" onClick={() => session()?.chooseAlone()}>{t('lost.alone')}</button>}
          {leave}
        </>}>
        {body(t('friend.body', { name }))}
      </Card>
    ));
  }
  if (now.phase === 'catching-up') {
    const why = now.waiting === 'them' ? t(host ? 'buffer.bodyThem' : 'buffer.bodyTheirHost', { name }) : t(host ? 'buffer.bodyHost' : 'buffer.bodyYou');
    return card('buffering', (
      <Card role="status" title={t('buffer.title')} icon={spinner} actions={now.detail && leave}>
        {body(now.detail ? `${why} ${t('buffer.slow')}` : why)}
      </Card>
    ));
  }
  // A jump, most of all while paused: the picture is still the old one, so say that the new one is coming.
  if (now.loading === 'you') {
    return card('jump', <Card role="status" small icon={spinner} title={t('jump.title')}>{body(t('jump.you', { time: formatTime(now.at) }))}</Card>);
  }
  if (now.countdown !== null) {
    return card('countdown', <Card role="status" small title={t('resume.title', { n: now.countdown })}>{body(t('resume.body'))}</Card>, false);
  }
  return null;
}
