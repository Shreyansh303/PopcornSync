// The white notes of D16 and D16b, in the notes' place above the picture.
import type { ReactNode } from 'react';
import { t } from '../strings.ts';
import type { Care } from './useCare.ts';

const BATTERY = <><rect x="3" y="7.5" width="16" height="9" rx="1.5" /><path d="M21 10.5v3" /><path d="M6 10.5v3" /></>;
const TAB = <><rect x="3" y="5" width="18" height="14" rx="1.5" /><path d="M3 9h18M8 5v4" /></>;

function Toast({ role, icon, children, onOk }: { role: 'alert' | 'status'; icon: ReactNode; children: string; onOk: () => void }) {
  return (
    <p className="toast evening-toast" role={role}>
      <svg className="icon" viewBox="0 0 24 24" aria-hidden="true">{icon}</svg>
      <span>{children}</span>
      <button type="button" className="btn btn--ink-outline btn--sm" onClick={onOk}>{t('battery.ok')}</button>
    </p>
  );
}

export function CareNote({ care, name }: { care: Care; name: string }) {
  return (
    <>
      {care.battery !== null && <Toast role="alert" icon={BATTERY} onOk={care.dismissBattery}>{t('battery.low', { percent: care.battery, name })}</Toast>}
      {care.note && <Toast role="status" icon={TAB} onOk={care.dismissNote}>{t(care.note === 'start' ? 'hidden.start' : 'hidden.back', { name })}</Toast>}
    </>
  );
}
