// The phone's picture on the front page: two homes at night, the same film in both. A tap on either window pauses both.
import { useRef, useState } from 'react';
import { t } from '../strings.ts';
import { drawHome } from './scene.ts';
import { BOTH, SIDES, useTryout } from './tryout.ts';

export function Homes() {
  const root = useRef<HTMLDivElement>(null);
  const { playing, said, chat, toggle } = useTryout(root, drawHome);
  /** Until the first tap, one window says what a tap does. */
  const [fresh, setFresh] = useState(true);
  return (
    <div className="ph-night" ref={root}>
      {SIDES.map((side) => {
        const name = t(side ? 'front.right' : 'front.you');
        const chip = said ? said.by === side && t(said.what, { name })
          : fresh ? side === 1 && t(playing ? 'front.tapPause' : 'front.tapPlay')
          : playing && chat?.by === side && chat.text;
        return (
          <div key={side} className="ph-wall" role="group" aria-label={t(side ? 'front.theirLaptop' : 'front.yourLaptop')}>
            <button type="button" className="ph-window" aria-label={t(playing ? 'front.pause' : 'front.play')} onClick={() => { setFresh(false); toggle(side); }}>
              <canvas aria-hidden="true" />
              {chip && <span className="ph-chip" aria-hidden="true">{chip}</span>}
            </button>
            <span className="ph-sill mq">{name}</span>
          </div>
        );
      })}
      <p className="sr-only" role="status">{said && t(BOTH[said.what])}</p>
    </div>
  );
}
