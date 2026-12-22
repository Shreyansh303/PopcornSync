// The "Copy details" button, with what it says after: that it copied, or the text to copy by hand.
import { useState } from 'react';
import { useCopy } from '../parts.tsx';
import { PanelIcon } from '../panels/icons.tsx';
import { t } from '../strings.ts';

export function CopyDetails({ details, className = 'btn btn--secondary' }: { details: () => string; className?: string }) {
  const { copied, failed, copy } = useCopy();
  const [text, setText] = useState('');
  const [done, setDone] = useState(false);
  const press = () => {
    const now = details();
    setText(now);
    setDone(true);
    copy(now);
  };
  return (
    <>
      <button type="button" className={className} data-details onClick={press}>
        <PanelIcon name={copied ? 'check' : 'copy'} />{t('crash.copy')}
      </button>
      <p className="evening-copied" role="status">{done && !failed ? t('crash.copied') : ''}</p>
      {failed && (
        <div className="evening-report">
          <p className="setting__desc" role="alert">{t('crash.copyFailed')}</p>
          <textarea className="input" readOnly rows={8} aria-label={t('crash.details')} value={text} onFocus={(e) => e.target.select()} />
        </div>
      )}
    </>
  );
}
