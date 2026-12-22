// F7 around the whole designed app: a render error, or word that something the page needs has stopped
// (errors.ts), puts up one screen with "Reload" and "Copy details". The room is left first, so that
// nothing plays on unseen and the other laptop is told at once and carries on.
import { Component, useEffect, useRef, useState, type ReactNode } from 'react';
import { Big, Brand } from '../parts.tsx';
import { Icon } from '../icons.tsx';
import type { RoomSession } from '../session.ts';
import { t, type StringKey } from '../strings.ts';
import { CopyDetails } from './CopyDetails.tsx';
import { pageErrors } from './errors.ts';
import { gatherDetails } from './gather.ts';

export interface Crash {
  /** What a reload can bring back, as far as it is known. */
  body: StringKey;
  name: string;
  details: string;
}

/** What to say and copy, read before the room is left. Never throws. */
export function crashNow(session: Pick<RoomSession, 'night' | 'getState' | 'current'>): Crash {
  let body: StringKey = 'crash.bodyPage';
  let name = '';
  let details = '';
  try {
    name = session.getState().peerName;
    const night = session.night();
    const s = night?.getSnapshot();
    const on = s && (s.stage === 'watching' || s.stage === 'countdown');
    if (on) body = s.role === 'host' ? 'crash.bodyHost' : 'crash.body';
    else if (session.current()) body = 'crash.bodyRoom';
    details = gatherDetails(night);
  } catch {
    details = gatherDetails(null);
  }
  return { body, name, details };
}

export function CrashScreen({ crash, reload }: { crash: Crash; reload: () => void }) {
  const first = useRef<HTMLButtonElement>(null);
  useEffect(() => first.current?.focus(), []);
  return (
    <div className="screen crash">
      <header className="topbar"><Brand /></header>
      <main className="screen__main screen__main--middle">
        <div className="empty" role="alert">
          <Icon name="warning" />
          <h1 className="empty__title mq">{t('crash.title')}</h1>
          <p className="empty__body">{t(crash.body, { name: crash.name })}</p>
          <div className="empty__actions evening-actions">
            <button ref={first} type="button" className="btn btn--primary" onClick={reload}><Icon name="refresh" /><Big>{t('crash.reload')}</Big></button>
            <CopyDetails details={() => crash.details} />
          </div>
        </div>
      </main>
    </div>
  );
}

/** Catches what throws while drawing. */
class Boundary extends Component<{ children: ReactNode }, { broken: boolean }> {
  override state = { broken: false };
  static getDerivedStateFromError() {
    return { broken: true };
  }
  override componentDidCatch(error: unknown) {
    pageErrors.stop(error, 'render');
  }
  override render() {
    return this.state.broken ? null : this.props.children;
  }
}

export function CrashGate({ session, children }: { session: RoomSession; children: ReactNode }) {
  const [crash, setCrash] = useState<Crash | null>(null);
  useEffect(() => {
    let done = false;
    let gone = false;
    const off = pageErrors.onStop(() => {
      // After whatever reported it has finished: leaving the room takes that apart.
      queueMicrotask(() => {
        if (done || gone) return;
        done = true;
        setCrash(crashNow(session));
        if (document.fullscreenElement) void document.exitFullscreen().catch(() => {});
        void session.leave();
      });
    });
    return () => {
      gone = true;
      off();
    };
  }, [session]);
  if (crash) return <CrashScreen crash={crash} reload={() => location.reload()} />;
  return <Boundary>{children}<Breaker /></Boundary>;
}

/** For scripts/ending-check.mjs, on a local server with its stand-in only: makes a draw throw. */
function Breaker() {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    if (!window.popcornStandIn || !['localhost', '127.0.0.1', '[::1]'].includes(location.hostname)) return;
    const break_ = () => setBroken(true);
    window.addEventListener('popcorn-break', break_);
    return () => window.removeEventListener('popcorn-break', break_);
  }, []);
  if (broken) throw new TypeError('Cannot read properties of undefined (reading \'render\')');
  return null;
}
