// The details of this page as it stands (see details.ts for what may be in them).
import type { Night } from '../night/engine.ts';
import { type DetailsInput, detailsText } from './details.ts';
import { pageErrors } from './errors.ts';

export function gatherDetails(night: Night | null): string {
  const errors = pageErrors.list();
  const base = { time: new Date(), userAgent: navigator.userAgent, errors };
  let more: Partial<DetailsInput> = {};
  // A broken night still gives what it can.
  try {
    if (night) {
      const d = night.diagnostics();
      more = { ...d, stage: d.night.stage };
    }
  } catch (e) {
    pageErrors.note(e, 'error');
  }
  return detailsText({ ...base, stage: 'setup', ...more });
}
