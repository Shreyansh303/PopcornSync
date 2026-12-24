// The front page on phones and tablets, and in a narrow window: the door under the lit sign, one sentence, one button.
import type { ReactNode } from 'react';
import logo from '../../../../docs/design/brand/popcornsync-logo.svg';
import { t, type StringKey } from '../strings.ts';
import { Below, Foot, Headline } from './Below.tsx';
import { Door } from './Door.tsx';
import './phone.css';

export function PhoneFront({ go, note, join }: {
  /** The button, and what stands under it. */
  go: ReactNode;
  note: StringKey;
  join?: ReactNode;
}) {
  return (
    <div className="fp-top ph">
      <main>
        <div className="ph-hall">
          <div className="ph-brand mq"><img src={logo} alt="" />{t('brand.name')}</div>
          <div className="ph-sign"><Headline lines={2} /></div>
          <Door />
          <div className="ph-floor">
            <p className="ph-say">{t('front.sayPhone')}</p>
            <div className="ph-do">{go}<small>{t(note)}</small>{join}</div>
          </div>
        </div>
        <Below go={go} short />
      </main>
      <Foot />
    </div>
  );
}
