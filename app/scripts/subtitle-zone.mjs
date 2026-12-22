// Measuring the subtitles' own zone, for player-check.mjs and ending-check.mjs.

/**
 * What shows in the bottom 20% of the picture besides the subtitles and the control bar: everything in
 * the player that paints something (text, a box, a border, an icon), clipped by what scrolls it.
 * Scrims, the dimming behind a card and the list's dimming are shades, not things; the panel is beside
 * the picture.
 */
export const intruders = (page) => page.evaluate(() => {
  const stage = document.querySelector('.player__stage');
  const box = stage.getBoundingClientRect();
  const top = parseFloat(stage.style.getPropertyValue('--pic-top'));
  const height = parseFloat(stage.style.getPropertyValue('--pic-h'));
  const line = box.top + top + height * 0.8;
  const found = [];
  for (const el of stage.querySelectorAll('*')) {
    if (el.closest('.subtitle, .controls, .scrim-top, .scrim-bottom, .player__dim, .player__video, .sr-only') || el.matches('.help-backdrop, .player__card, .player__chrome')) continue;
    const css = getComputedStyle(el);
    if (css.visibility === 'hidden' || css.display === 'none') continue;
    let opacity = 1;
    let r = el.getBoundingClientRect();
    let bottom = r.bottom;
    let visibleTop = r.top;
    for (let p = el; p && p !== stage; p = p.parentElement) {
      const c = getComputedStyle(p);
      opacity *= Number(c.opacity);
      if (p !== el && c.overflowY !== 'visible') {
        const clip = p.getBoundingClientRect();
        bottom = Math.min(bottom, clip.bottom);
        visibleTop = Math.max(visibleTop, clip.top);
      }
    }
    if (opacity < 0.05 || !r.width || bottom <= visibleTop) continue;
    const paints = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || /^(svg|input|button|kbd)$/i.test(el.tagName)
      || css.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(css.borderTopWidth) > 0 || css.boxShadow !== 'none';
    if (paints && bottom > line + 0.5) found.push(`${el.tagName.toLowerCase()}.${el.getAttribute('class')} +${Math.round(bottom - line)}px`);
  }
  return found;
});
