// The phone's picture on the front page: the door of the app's corridor. It opens by itself on one room, half yours
// and half your friend's, with one film across both. A tap on either half pauses it for both.
import { useEffect, useRef, useState } from 'react';
import { t } from '../strings.ts';
import { drawRoom } from './scene.ts';
import { BOTH, calm, SIDES, useTryout, type Side } from './tryout.ts';

const CLOSED_MS = 900;

export function Door() {
  const root = useRef<HTMLDivElement>(null);
  const { playing, said, chat, toggle } = useTryout(root, (cv, time, _, runs) => drawRoom(cv, time, runs));
  const [open, setOpen] = useState(calm);
  /** Until the first tap, a chip says what a tap does. */
  const [fresh, setFresh] = useState(true);
  useEffect(() => {
    const timer = setTimeout(() => setOpen(true), CLOSED_MS);
    return () => clearTimeout(timer);
  }, []);
  const name = (side: Side) => t(side ? 'front.right' : 'front.you');
  const chip = (side: Side) => said ? said.by === side && t(said.what, { name: name(side) })
    : fresh ? open && side === 1 && t(playing ? 'front.tapPause' : 'front.tapPlay')
    : playing && chat?.by === side && chat.text;
  return (
    <div className="ph-door" data-open={open || undefined} ref={root}>
      <div className="ph-room">
        <canvas aria-hidden="true" />
        {SIDES.map((side) => (
          <div key={side} className="ph-half" role="group" aria-label={t(side ? 'front.theirLaptop' : 'front.yourLaptop')}>
            <button type="button" aria-label={t(playing ? 'front.pause' : 'front.play')} onClick={() => { setOpen(true); setFresh(false); toggle(side); }}>
              {chip(side) && <span className="ph-chip" aria-hidden="true">{chip(side)}</span>}
            </button>
            <span className="ph-plate mq">{name(side)}</span>
          </div>
        ))}
      </div>
      <i className="ph-leaf" /><i className="ph-leaf" />
      <p className="sr-only" role="status">{said && t(BOTH[said.what])}</p>
    </div>
  );
}
