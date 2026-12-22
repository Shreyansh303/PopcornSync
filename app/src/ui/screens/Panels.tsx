// Chat history and settings: a panel on the right that pushes the screen aside. The lobby and the
// watching screen show it with <SidePanel /> and open it with usePanels().toggle or <PanelButtons />;
// H, S and Esc are handled already (panels/context.ts).
//
// On the watching screen, put <SidePanel /> inside .player (the full-screen element): the picture and
// the notes then make room for it (ui.css).
import { useLayoutEffect, useRef } from 'react';
import { usePanels } from '../panels/context.ts';
import { History } from '../panels/History.tsx';
import { PanelIcon } from '../panels/icons.tsx';
import { ownKey, type PanelName } from '../panels/rules.ts';
import { Settings } from '../panels/Settings.tsx';
import { t } from '../strings.ts';

export { PanelsContext, usePanels, usePanelStore, type PanelData } from '../panels/context.ts';

/** The panel that is open, or nothing. */
export function SidePanel() {
  const { open, close, takeFocus } = usePanels();
  const closer = useRef<HTMLButtonElement>(null);
  useLayoutEffect(() => {
    if (open && takeFocus()) closer.current?.focus();
  }, [open, takeFocus]);
  if (!open) return null;
  return (
    <aside className="panel" aria-labelledby="panel-h"
      onKeyDown={(e) => { if (ownKey(e.key)) e.stopPropagation(); }}
      onKeyUp={(e) => { if (ownKey(e.key)) e.stopPropagation(); }}>
      <header className="panel__header">
        <h2 id="panel-h" className="panel__title mq">{t(open === 'history' ? 'history.title' : 'settings.title')}</h2>
        <button ref={closer} type="button" className="icon-btn panel__close" aria-label={t(open === 'history' ? 'history.close' : 'settings.close')} onClick={close}>
          <PanelIcon name="close" />
        </button>
      </header>
      {open === 'history' ? <History /> : <Settings />}
    </aside>
  );
}

/** The two buttons that open them. */
export function PanelButtons() {
  const { open, toggle } = usePanels();
  const button = (name: PanelName, label: string) => (
    <button type="button" className="icon-btn" data-panel={name} aria-label={label} title={label} aria-expanded={open === name} onClick={() => toggle(name)}>
      <PanelIcon name={name} />
    </button>
  );
  return <>{button('history', t('ctl.history'))}{button('settings', t('ctl.settings'))}</>;
}
