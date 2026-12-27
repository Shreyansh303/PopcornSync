// Measuring the subtitles' own zone, for player-check.mjs and ending-check.mjs.

/**
 * What shows in the bottom 20% of the picture besides the subtitles and the control bar: everything in
 * the player that paints something (text, a box, a border, an icon), clipped by what scrolls it.
 * Scrims, the dimming behind a card and the list's dimming are shades, not things; the panel is beside
 * the picture. The chat may stand in the black below the picture, and in the row of the controls.
 */
export const intruders = (page) => page.evaluate(() => {
  const stage = document.querySelector('.player__stage');
  const box = stage.getBoundingClientRect();
  const top = parseFloat(stage.style.getPropertyValue('--pic-top'));
  const height = parseFloat(stage.style.getPropertyValue('--pic-h'));
  const line = box.top + top + height * 0.8;
  const end = box.top + top + height;
  const row = document.querySelector('.player').classList.contains('has-controls') && stage.hasAttribute('data-gap');
  const found = [];
  for (const el of stage.querySelectorAll('*')) {
    if (el.closest('.subtitle, .controls, .scrim-top, .scrim-bottom, .player__dim, .player__video, .sr-only') || el.matches('.help-backdrop, .player__card, .player__chrome') || (row && el.closest('.layer-chat'))) continue;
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
    if (opacity < 0.05 || !r.width || bottom <= visibleTop || visibleTop >= end - 0.5) continue;
    const paints = [...el.childNodes].some((n) => n.nodeType === 3 && n.textContent.trim()) || /^(svg|input|button|kbd)$/i.test(el.tagName)
      || css.backgroundColor !== 'rgba(0, 0, 0, 0)' || parseFloat(css.borderTopWidth) > 0 || css.boxShadow !== 'none';
    if (paints && bottom > line + 0.5) found.push(`${el.tagName.toLowerCase()}.${el.getAttribute('class')} +${Math.round(bottom - line)}px`);
  }
  return found;
});

/**
 * What of the chat and the controls stands on the letters of the subtitles: how far they reach into each
 * other. Over the picture (no black bar) the chat leaves room for two lines, so only the last two count.
 */
export const onSubtitles = (page) => page.evaluate(() => {
  const all = [...document.querySelectorAll('.subtitle span')].flatMap((el) => [...el.getClientRects()]);
  const stage = document.querySelector('.player__stage');
  const end = stage.getBoundingClientRect().top + parseFloat(stage.style.getPropertyValue('--pic-top')) + parseFloat(stage.style.getPropertyValue('--pic-h'));
  const chat = document.querySelector('.layer-chat')?.getBoundingClientRect();
  const tops = [...new Set(all.map((r) => Math.round(r.top)))].sort((a, b) => b - a);
  const letters = chat && chat.bottom < end ? all.filter((r) => Math.round(r.top) >= (tops[1] ?? tops[0])) : all;
  const others = [...document.querySelectorAll('.layer-chat .chat-line, .layer-chat form, .layer-chat .emoji-line, .player.has-controls .controls')].map((el) => [el, el.getBoundingClientRect()]);
  const lane = document.querySelector('.layer-chat .chat-lane')?.getBoundingClientRect();
  return others.filter(([el, r]) => r.width && (!el.classList.contains('chat-line') || (r.left < lane.right - 1 && r.bottom > lane.top + 1))).flatMap(([el, r]) => letters
    .map((l) => [Math.min(l.right, r.right) - Math.max(l.left, r.left), Math.min(l.bottom, r.bottom) - Math.max(l.top, r.top)])
    .filter(([x, y]) => x > 1 && y > 3).map(([x, y]) => `${el.className} ${Math.round(x)}x${Math.round(y)}px`));
});

/** Where the chat stands: its box, whether that touches the picture, and the lines of it that show. */
export const chatPlace = (page) => page.evaluate(() => {
  const stage = document.querySelector('.player__stage');
  const top = stage.getBoundingClientRect().top + parseFloat(stage.style.getPropertyValue('--pic-top'));
  const end = top + parseFloat(stage.style.getPropertyValue('--pic-h'));
  const lane = document.querySelector('.layer-chat .chat-lane').getBoundingClientRect();
  const parts = [...document.querySelectorAll('.layer-chat .chat-line, .layer-chat form, .layer-chat .emoji-line')].map((el) => {
    const r = el.getBoundingClientRect();
    return { line: el.classList.contains('chat-line'), top: r.top, bottom: r.bottom, left: r.left, right: r.right, text: el.textContent.slice(0, 30) };
  }).filter((r) => r.right > r.left && (!r.line || (r.left < lane.right - 1 && r.bottom > lane.top + 1)));
  const lines = parts.filter((r) => r.line);
  return {
    lines: lines.length,
    tops: lines.map((r) => r.top),
    cut: lines.filter((r) => r.top < lane.top - 1 || r.bottom > lane.bottom + 1).map((r) => r.text),
    onPicture: parts.filter((r) => r.top < end - 0.5 && r.bottom > top).map((r) => `${r.text} ${Math.round(end - r.top)}px`),
    offScreen: parts.filter((r) => r.bottom > innerHeight + 0.5 || r.left < 0 || r.right > innerWidth).map((r) => r.text),
  };
});
