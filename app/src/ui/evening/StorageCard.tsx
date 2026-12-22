// D17: the viewer's disk is full, said on both laptops.
import type { ReactNode } from 'react';
import type { Night, NightSnapshot } from '../night/engine.ts';
import { Icon } from '../icons.tsx';
import { Big } from '../parts.tsx';
import { t } from '../strings.ts';
import { Card } from '../watch/Cards.tsx';

export const bytesText = (bytes: number): string => (bytes >= 1e9 ? `${(bytes / 1e9).toFixed(1)} GB` : `${Math.floor(bytes / 1e6)} MB`);

export function storageBody(full: { need: number; free: number }, mac: boolean): string {
  // Space enough by now, and still the write failed: no number that would say otherwise.
  if (full.free >= full.need) return t('storage.bodyAgain');
  return t(mac ? 'storage.bodyMac' : 'storage.body', { need: bytesText(full.need), free: bytesText(full.free) });
}

const DISK = <><rect x="3.5" y="13" width="17" height="6" rx="1" /><path d="M5 13l2-7.5h10l2 7.5" /><path d="M16.5 16h.01" /></>;

export function StorageCard({ night, s, name, leave }: { night: Night; s: NightSnapshot; name: string; leave: ReactNode }) {
  if (!s.full) {
    return <Card role="status" actions={leave}><p className="state-card__body">{t('storage.host', { name })}</p></Card>;
  }
  return (
    <Card role="alertdialog" title={t('storage.title')}
      icon={<span className="state-card__icon"><svg className="icon icon--lg" viewBox="0 0 24 24" aria-hidden="true">{DISK}</svg></span>}
      actions={<>
        <button type="button" className="btn btn--primary btn--sm" data-autofocus aria-disabled={s.retrying} onClick={() => !s.retrying && night.retryStorage()}><Icon name="refresh" /><Big>{t('storage.retry')}</Big></button>
        {leave}
      </>}>
      <p className="state-card__body">{storageBody(s.full, /Mac OS X/.test(navigator.userAgent))}</p>
    </Card>
  );
}
