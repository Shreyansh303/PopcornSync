// What both front pages share: the headline that fits its sign, and what comes under the door.
import { useLayoutEffect, useRef, type ReactNode } from 'react';
import { SiteLinks } from '../parts.tsx';
import { t, type StringKey } from '../strings.ts';
import { drawHole } from './scene.ts';
import { useTryout } from './tryout.ts';

/** The headline as big as fits: the marquee letters are another font on a Mac and an iPhone, and wider. */
export function Headline({ lines }: { lines: 1 | 2 }) {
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
  return <h1 ref={el} className="mq">{lines === 1 ? <span>{words.join(' ')}</span> : <><span>{words.slice(0, 2).join(' ')}</span> <span>{words.slice(2).join(' ')}</span></>}</h1>;
}

const STEPS: readonly [title: StringKey, body: StringKey, onPhone: StringKey][] = [
  ['front.step1', 'front.step1Body', 'front.step1Phone'],
  ['front.step2', 'front.step2Body', 'front.step2Body'],
  ['front.step3', 'front.step3Body', 'front.step3Phone'],
];
const NOTICE: readonly [StringKey, StringKey][] = [['front.laptops', 'front.laptopsBody'], ['front.file', 'front.fileBody'], ['front.upload', 'front.uploadBody'], ['front.private', 'front.privateBody']];

/** The steps in portholes, what to bring on a notice on the wall, and the button again. */
export function Below({ go, short }: { go: ReactNode; short?: boolean }) {
  const holes = useRef<HTMLOListElement>(null);
  useTryout(holes, drawHole);
  return (
    <>
      <section className="ph-steps">
        <h2 className="sr-only">{t('front.how')}</h2>
        <ol ref={holes}>
          {STEPS.map(([title, body, onPhone]) => <li key={title}><span className="ph-hole"><canvas aria-hidden="true" /></span><div><h3 className="mq">{t(title)}</h3><p>{t(short ? onPhone : body)}</p></div></li>)}
        </ol>
      </section>
      <section className="ph-notice">
        <h2 className="mq">{t('front.notice')}</h2>
        <dl>{NOTICE.map(([title, body]) => <div key={title}><dt className="mq">{t(title)}</dt><dd>{t(body)}</dd></div>)}</dl>
      </section>
      <div className="ph-do ph-last">{go}</div>
    </>
  );
}

export const Foot = () => <footer className="ph-foot"><span>{t('brand.owner')}</span><SiteLinks source /></footer>;
