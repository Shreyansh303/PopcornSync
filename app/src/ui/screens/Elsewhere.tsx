// F6: the room is open in another tab of this browser.
import { Icon } from '../icons.tsx';
import { Big, Centred } from '../parts.tsx';
import { t } from '../strings.ts';

export function ElsewhereScreen({ name, onUse }: { name: string; onUse: () => void }) {
  return (
    <Centred>
      <section className="ticket ticket--plain" aria-labelledby="tabs-h">
        <div className="ticket__main">
          <p className="ticket__eyebrow">{t('tabs.eyebrow')}</p>
          <h1 id="tabs-h" className="ticket__title ticket__title--tabs mq">{t('tabs.title')}</h1>
          <p className="ticket__body">{t('tabs.body', { name })}</p>
          <div className="actions">
            <button type="button" className="btn btn--ink" autoFocus onClick={onUse}><Icon name="tab" /><Big>{t('tabs.use')}</Big></button>
          </div>
        </div>
      </section>
    </Centred>
  );
}
