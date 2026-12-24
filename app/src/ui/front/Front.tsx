// The front page: for someone with no room yet and no invite. A phone can't do movie night, so there the page says
// what this is and helps to get its address to the laptop.
import { useState, useSyncExternalStore } from 'react';
import type { InviteLink } from '../link.ts';
import { Big, Brand } from '../parts.tsx';
import { JoinDialog } from '../screens/Home.tsx';
import { t } from '../strings.ts';
import { Below, Foot, Headline } from './Below.tsx';
import { WideDoor } from './Door.tsx';
import { PhoneFront } from './PhoneFront.tsx';
import './front.css';

/** Under this the sign has no room beside the brand. */
const NARROW = '(max-width: 1020px)';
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
  if (phone || narrow) return <><PhoneFront go={go} note={phone ? 'front.freePhone' : 'front.free'} join={join} />{dialog}</>;
  return (
    <div className="fp-top fp">
      <main>
        <WideDoor>
          <header className="topbar"><Brand /><span className="topbar__spacer" />{join}</header>
          <div className="fp-sign"><Headline lines={1} /></div>
          <div className="fp-pitch"><p>{t('front.say')}</p>{go}<small>{t('front.free')}</small></div>
        </WideDoor>
        <Below go={go} />
      </main>
      <Foot />
      {dialog}
    </div>
  );
}
