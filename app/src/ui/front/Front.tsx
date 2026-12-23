// The front page: for someone with no room yet and no invite. A phone can't do movie night, so there the page says
// what this is and helps to get its address to the laptop.
import { useState, useSyncExternalStore } from 'react';
import type { InviteLink } from '../link.ts';
import { Big, Brand, SiteLinks } from '../parts.tsx';
import { JoinDialog } from '../screens/Home.tsx';
import { t, type StringKey } from '../strings.ts';
import { Demo } from './Demo.tsx';
import { PhoneFront } from './PhoneFront.tsx';
import './front.css';

const NARROW = '(max-width: 760px)';
const onNarrow = (changed: () => void) => {
  const query = matchMedia(NARROW);
  query.addEventListener('change', changed);
  return () => query.removeEventListener('change', changed);
};

/** The phone's own share menu, for mail or a chat with oneself; the clipboard where there is none (many in-app browsers). */
function SendButton() {
  const [state, setState] = useState<'idle' | 'copied' | 'failed'>('idle');
  const url = location.origin + location.pathname;
  const send = async () => {
    if (navigator.share) {
      try {
        await navigator.share({ title: t('brand.name'), url });
        return;
      } catch (e) {
        if ((e as Error).name === 'AbortError') return; // closed without sending
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      setState('copied');
    } catch {
      setState('failed');
    }
  };
  return (
    <>
      <button type="button" className="btn btn--primary" data-send onClick={() => void send()}><Big>{t('front.send')}</Big></button>
      <span role="status" className={state === 'idle' ? 'sr-only' : undefined}>
        {state === 'copied' && t('front.sendCopied')}
        {state === 'failed' && <>{t('front.sendFailed')} <span className="fp-address">{url}</span></>}
      </span>
    </>
  );
}

const STEPS: readonly [StringKey, StringKey][] = [['front.step1', 'front.step1Body'], ['front.step2', 'front.step2Body'], ['front.step3', 'front.step3Body']];
const NEED = ['front.need', 'front.needBody'] as const;
const FACTS = [['front.picture', 'front.pictureBody'], ['front.talk', 'front.talkBody'], ['front.private', 'front.privateBody'], NEED, ['front.cant', 'front.cantBody']] as const;
/** On a phone only the first is open, so that is what they need. */
const PHONE_FACTS = [NEED, ...FACTS.filter((f) => f !== NEED)];

export function FrontPage({ phone, canJoin, onMake, onLink }: {
  phone: boolean;
  /** False in Safari and Firefox: a link has to be opened in Chrome. */
  canJoin: boolean;
  onMake: () => void;
  onLink: (link: InviteLink) => void;
}) {
  const [joining, setJoining] = useState(false);
  const narrow = useSyncExternalStore(onNarrow, () => matchMedia(NARROW).matches);
  const go = phone ? <SendButton /> : <button type="button" className="btn btn--primary" data-make onClick={onMake}><Big>{t('front.make')}</Big></button>;
  const join = canJoin && !phone && <button type="button" className="btn btn--ghost btn--sm" onClick={() => setJoining(true)}>{t('home.join')}</button>;
  const dialog = joining && <JoinDialog onClose={() => setJoining(false)} onLink={onLink} />;
  if (phone || narrow) return <><PhoneFront go={go} note={phone ? 'front.freePhone' : 'front.free'} facts={PHONE_FACTS} join={join} />{dialog}</>;
  return (
    <div className="fp-top fp">
      <header className="topbar">
        <Brand />
        <span className="topbar__spacer" />
        {join}
      </header>
      <main>
        <div className="fp-hero">
          <div className="fp-pitch">
            <div className="fp-pitch__words">
              <h1 className="mq fp-big">{t('front.title')}</h1>
              <p className="fp-pitch__say">{t('front.say')}</p>
            </div>
            <div className="fp-pitch__do">
              {go}
              <small>{t('front.free')}</small>
            </div>
          </div>
          <Demo />
        </div>
        <section className="fp-part">
          <h2 className="mq">{t('front.how')}</h2>
          <ol className="fp-strip">{STEPS.map(([title, body]) => <li key={title}><h3 className="mq">{t(title)}</h3><p>{t(body)}</p></li>)}</ol>
        </section>
        <section className="fp-part">
          <h2 className="mq">{t('front.know')}</h2>
          <dl className="fp-facts">{FACTS.map(([title, body]) => [<dt key={title} className="mq">{t(title)}</dt>, <dd key={body}>{t(body)}</dd>])}</dl>
        </section>
      </main>
      <footer className="fp-foot"><span>{t('brand.owner')}</span><SiteLinks source /></footer>
      {dialog}
    </div>
  );
}
