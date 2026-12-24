// The front page on phones and tablets, and in a narrow window: the door under the lit sign, one
// sentence, one button. Under it the steps in portholes, and what to bring on a notice on the wall.
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import logo from '../../../../docs/design/brand/popcornsync-logo.svg';
import { SiteLinks } from '../parts.tsx';
import { t, type StringKey } from '../strings.ts';
import { Door } from './Door.tsx';
import { drawHole } from './scene.ts';
import { useTryout } from './tryout.ts';
import './phone.css';

/** The headline in two lines, as big as fits: the marquee letters are another font on an iPhone, and wider. */
function Headline() {
  const el = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => {
    const h = el.current!;
    const fit = () => {
      h.style.fontSize = '';
      const widest = Math.max(...[...h.children].map((l) => (l as HTMLElement).offsetWidth));
      if (widest > h.clientWidth) h.style.fontSize = `${Math.floor((parseFloat(getComputedStyle(h).fontSize) * h.clientWidth * 10) / widest) / 10}px`;
    };
    fit();
    window.addEventListener('resize', fit);
    return () => window.removeEventListener('resize', fit);
  }, []);
  const words = t('front.title').split(' ');
  return <h1 ref={el} className="mq"><span>{words.slice(0, 2).join(' ')}</span> <span>{words.slice(2).join(' ')}</span></h1>;
}

const STEPS: readonly [StringKey, StringKey][] = [['front.step1', 'front.step1Phone'], ['front.step2', 'front.step2Phone'], ['front.step3', 'front.step3Phone']];
const NOTICE: readonly [StringKey, StringKey][] = [['front.laptops', 'front.laptopsBody'], ['front.file', 'front.fileBody'], ['front.upload', 'front.uploadBody'], ['front.private', 'front.privateBody']];

function Steps() {
  const root = useRef<HTMLOListElement>(null);
  useTryout(root, drawHole);
  return (
    <ol ref={root}>
      {STEPS.map(([title, body]) => <li key={title}><span className="ph-hole"><canvas aria-hidden="true" /></span><div><h3 className="mq">{t(title)}</h3><p>{t(body)}</p></div></li>)}
    </ol>
  );
}

export function PhoneFront({ go, note, join }: {
  /** The button, and what stands under it. */
  go: ReactNode;
  note: StringKey;
  join?: ReactNode;
}) {
  return (
    <div className="fp-top ph">
      <main>
        <div className="ph-hall">
          <div className="ph-brand mq"><img src={logo} alt="" />{t('brand.name')}</div>
          <div className="ph-sign"><Headline /></div>
          <Door />
          <div className="ph-floor">
            <p className="ph-say">{t('front.sayPhone')}</p>
            <div className="ph-do">{go}<small>{t(note)}</small>{join}</div>
          </div>
        </div>
        <section className="ph-steps">
          <h2 className="sr-only">{t('front.how')}</h2>
          <Steps />
        </section>
        <section className="ph-notice">
          <h2 className="mq">{t('front.notice')}</h2>
          <dl>{NOTICE.map(([title, body]) => <div key={title}><dt className="mq">{t(title)}</dt><dd>{t(body)}</dd></div>)}</dl>
        </section>
        <div className="ph-do ph-last">{go}</div>
      </main>
      <footer className="ph-foot"><span>{t('brand.owner')}</span><SiteLinks source /></footer>
    </div>
  );
}
