// The front page on phones and tablets, and in a narrow window: one picture, one sentence, one button. The rest is
// shorter than on a big screen, and folded away.
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import logo from '../../../../docs/design/brand/popcornsync-logo.svg';
import { SiteLinks } from '../parts.tsx';
import { t, type StringKey } from '../strings.ts';
import { Homes } from './Homes.tsx';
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

const STEPS: readonly [StringKey, StringKey, ReactNode][] = [
  ['front.step1', 'front.step1Body', <path d="M10 14a4 4 0 0 0 6 .4l3-3a4 4 0 0 0-5.7-5.700l-1.2 1.200M14 10a4 4 0 0 0-6-.4l-3 3a4 4 0 0 0 5.7 5.700l1.2-1.2" />],
  ['front.step2', 'front.step2Body', <><rect x="3" y="4" width="18" height="16" rx="1.5" /><path d="M7.5 4v16M16.5 4v16M3 9h4.500M3 15h4.500M16.5 9H21M16.5 15H21" /></>],
  ['front.step3', 'front.step3Body', <path d="M7 4.500v15l12-7.500z" />],
];

export function PhoneFront({ go, note, facts, join }: {
  /** The button, and what stands under it. */
  go: ReactNode;
  note: StringKey;
  facts: readonly (readonly [StringKey, StringKey])[];
  join?: ReactNode;
}) {
  return (
    <div className="fp-top ph">
      <main>
        <div className="ph-hero">
          <div className="ph-brand mq"><img src={logo} alt="" />{t('brand.name')}</div>
          <Headline />
          <Homes />
          <p className="ph-say">{t('front.sayPhone')}</p>
          <div className="ph-do">{go}<small>{t(note)}</small>{join}</div>
        </div>
        <section className="ph-part">
          <h2 className="mq">{t('front.how')}</h2>
          <ol className="ph-steps">
            {STEPS.map(([title, body, icon]) => <li key={title}><svg viewBox="0 0 24 24" aria-hidden="true">{icon}</svg><div><h3 className="mq">{t(title)}</h3><p>{t(body)}</p></div></li>)}
          </ol>
        </section>
        <section className="ph-part ph-know">
          <h2 className="mq">{t('front.know')}</h2>
          {facts.map(([title, body], i) => <details key={title} open={i === 0}><summary className="mq">{t(title)}</summary><p>{t(body)}</p></details>)}
        </section>
      </main>
      <footer className="ph-foot"><span>{t('brand.owner')}</span><SiteLinks source /></footer>
    </div>
  );
}
