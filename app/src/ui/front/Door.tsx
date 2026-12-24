// The front page's picture: the door of the app's corridor. It opens by itself on one room, half yours and half your
// friend's, with one film across both. Both halves are live: whoever pauses, pauses it for both.
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { t } from '../strings.ts';
import { drawRoom, POP_SEC } from './scene.ts';
import { BOTH, calm, SIDES, useTryout, type Side } from './tryout.ts';

const CLOSED_MS = 700;
/** Once in a visit: whoever comes back from the form finds it open. */
let been = false;
function useDoor() {
  const [open, setOpen] = useState(() => been || calm());
  useEffect(() => {
    const timer = setTimeout(() => {
      been = true;
      setOpen(true);
    }, CLOSED_MS);
    return () => clearTimeout(timer);
  }, []);
  return { open, setOpen };
}
const name = (side: Side) => t(side ? 'front.right' : 'front.you');
const laptop = (side: Side) => t(side ? 'front.theirLaptop' : 'front.yourLaptop');

/** On a phone: as wide as the page, and a tap on either half pauses. */
export function Door() {
  const root = useRef<HTMLDivElement>(null);
  const { playing, said, chat, toggle } = useTryout(root, (cv, time, _, runs) => drawRoom(cv, time, runs));
  const { open, setOpen } = useDoor();
  /** Until the first tap, a chip says what a tap does. */
  const [fresh, setFresh] = useState(true);
  const chip = (side: Side) => said ? said.by === side && t(said.what, { name: name(side) })
    : fresh ? open && side === 1 && t(playing ? 'front.tapPause' : 'front.tapPlay')
    : playing && chat?.by === side && chat.text;
  return (
    <div className="ph-door" data-open={open || undefined} ref={root}>
      <div className="ph-room">
        <canvas aria-hidden="true" />
        {SIDES.map((side) => (
          <div key={side} className="ph-half" role="group" aria-label={laptop(side)}>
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

/** On a laptop: the window is the door, and `children` stand in the room, between the two chairs. */
export function WideDoor({ children }: { children: ReactNode }) {
  const root = useRef<HTMLDivElement>(null);
  /** When popcorn was thrown, by performance.now(). It flies also while the film is paused. */
  const pops = useRef<number[]>([]);
  const flight = useRef(0);
  const { playing, said, chat, toggle, draw } = useTryout(root, (cv, time, _, runs) =>
    drawRoom(cv, time, runs, { popcorn: pops.current.map((at) => (calm() ? POP_SEC / 2 : (performance.now() - at) / 1000)) }));
  const { open } = useDoor();
  useEffect(() => () => cancelAnimationFrame(flight.current), []);
  const fly = () => {
    pops.current = pops.current.filter((at) => performance.now() - at < POP_SEC * 1000);
    draw();
    flight.current = pops.current.length ? requestAnimationFrame(fly) : 0;
  };
  const pop = () => {
    pops.current = [...pops.current.slice(-3), performance.now()];
    if (!flight.current) fly();
  };
  return (
    <div className="fp-inside" data-open={open || undefined} ref={root}>
      {/* A bigger target for the buttons below, which are what a keyboard uses. */}
      <canvas aria-hidden="true" onClick={(e) => toggle(e.nativeEvent.offsetX < e.currentTarget.clientWidth / 2 ? 0 : 1)} />
      {children}
      <div className="fp-plates">
        {SIDES.map((side) => (
          <div key={side} className="fp-plate" role="group" aria-label={laptop(side)}>
            <span className="mq">{name(side)}</span>
            <button type="button" data-play onClick={() => toggle(side)}>{t(playing ? 'front.pause' : 'front.play')}</button>
            <button type="button" data-pop onClick={pop}><span aria-hidden="true">🍿 </span>{t('front.pop')}</button>
            <em aria-hidden="true">{said?.by === side && t(said.what, { name: name(side) })}</em>
            {playing && chat?.by === side && <span className="ph-chip" aria-hidden="true">{chat.text}</span>}
          </div>
        ))}
      </div>
      <i className="fp-leaf" /><i className="fp-leaf" />
      <p className="sr-only" role="status">{said && t(BOTH[said.what])}</p>
    </div>
  );
}
