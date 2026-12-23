/*
  Mockup kit: shared pieces for the 1440x900 mockup pages.
  - Inlines the icon sprite, so <svg class="icon"><use href="#i-play"/></svg> works,
    even when a page is opened straight from disk.
  - Expands <div data-kit="..."> placeholders: the stand-in movie picture, the player's
    top bar and its control bar. These are mockup conveniences; the canonical markup
    for each piece is on components.html.
  - Scales the frames to fit the window ("Fit" / "100%" toggle) and toggles the
    subtitle safe-zone overlay.
*/
(function () {
  const P = 'fill="none" stroke="currentColor"';
  const icons = {
    play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor" stroke="currentColor" stroke-linejoin="round"/>',
    pause: '<rect x="6.5" y="5" width="3.6" height="14" fill="currentColor" stroke="none"/><rect x="13.9" y="5" width="3.6" height="14" fill="currentColor" stroke="none"/>',
    volume: '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6"/><path d="M18 6.5a7.5 7.5 0 0 1 0 11"/>',
    'volume-off': '<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>',
    mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v3"/>',
    'mic-off': '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0"/><path d="M12 18v3"/><path d="M4 4l16 16"/>',
    cc: '<rect x="3" y="5.5" width="18" height="13" rx="1.5"/><path d="M7 14.5h4M13 14.5h4M7 11h7"/>',
    timing: '<circle cx="12" cy="13" r="7.5"/><path d="M12 9.5V13l2.5 1.5"/><path d="M9.5 3h5"/>',
    chat: '<path d="M4 5.5h16v11.5h-9l-4.5 3.5V17H4z"/>',
    history: '<path d="M4 12a8 8 0 1 0 2.5-5.8"/><path d="M4 4.5V8h3.5"/><path d="M12 8v4l3 2"/>',
    settings: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><rect x="13" y="5" width="4" height="4"/><rect x="7" y="15" width="4" height="4"/>',
    fullscreen: '<path d="M4 9V4h5M15 4h5v5M20 15v5h-5M9 20H4v-5"/>',
    'fullscreen-exit': '<path d="M9 4v5H4M20 9h-5V4M15 20v-5h5M4 15h5v5"/>',
    check: '<path d="M5 12.5l4.5 4.5L19 7.5"/>',
    close: '<path d="M6 6l12 12M18 6L6 18"/>',
    copy: '<rect x="8.5" y="8.5" width="11" height="11" rx="1.5"/><path d="M15.5 8.5V5.5a1 1 0 0 0-1-1h-9a1 1 0 0 0-1 1v9a1 1 0 0 0 1 1h3"/>',
    warning: '<path d="M12 4l9 15.5H3z"/><path d="M12 10v4.5"/><path d="M12 17.2v.1"/>',
    info: '<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><path d="M12 7.8v.1"/>',
    'wifi-off': '<path d="M3 3l18 18"/><path d="M8.5 16a5 5 0 0 1 7 0"/><path d="M5 12.5a10 10 0 0 1 4-2.3M19 12.5a10 10 0 0 0-3-2"/><path d="M2 9a14 14 0 0 1 5-3M22 9a14 14 0 0 0-9.5-4"/><path d="M12 19.5v.1"/>',
    film: '<rect x="3.5" y="4.5" width="17" height="15" rx="1"/><path d="M7.5 4.5v15M16.5 4.5v15M3.5 9h4M3.5 15h4M16.5 9h4M16.5 15h4"/>',
    folder: '<path d="M3.5 7A1.5 1.5 0 0 1 5 5.5h4l2 2h8A1.5 1.5 0 0 1 20.5 9v8.5A1.5 1.5 0 0 1 19 19H5a1.5 1.5 0 0 1-1.5-1.5z"/>',
    key: '<circle cx="8" cy="12" r="3.5"/><path d="M11.5 12h9M17.5 12v3M20.5 12v2.5"/>',
    trash: '<path d="M4.5 7h15M10 7V4.5h4V7M6.5 7l1 12.5h9l1-12.5"/>',
    download: '<path d="M12 4v11M7.5 10.5L12 15l4.5-4.5M5 19.5h14"/>',
    refresh: '<path d="M19.5 12a7.5 7.5 0 1 1-2.2-5.3"/><path d="M19.5 4.5v4h-4"/>',
    keyboard: '<rect x="2.5" y="6.5" width="19" height="11" rx="1.5"/><path d="M6 10h.01M9.5 10h.01M13 10h.01M16.5 10h.01M7.5 14h9"/>',
    send: '<path d="M4.5 12L20 4.5 15.5 20l-3.5-6.5z"/><path d="M12 13.5L20 4.5"/>',
    moon: '<path d="M19 14.5A7.5 7.5 0 0 1 9.5 5a7.5 7.5 0 1 0 9.5 9.5z"/>',
    battery: '<rect x="3" y="7.5" width="16" height="9" rx="1.5"/><path d="M21 10.5v3"/><path d="M6 10.5v3"/>',
    link: '<path d="M10 14a3.5 3.5 0 0 0 5 0l3-3a3.5 3.5 0 0 0-5-5l-1 1"/><path d="M14 10a3.5 3.5 0 0 0-5 0l-3 3a3.5 3.5 0 0 0 5 5l1-1"/>',
    storage: '<rect x="3.5" y="13" width="17" height="6" rx="1"/><path d="M5 13l2-7.5h10l2 7.5"/><path d="M16.5 16h.01"/>',
    tab: '<rect x="3" y="5" width="18" height="14" rx="1.5"/><path d="M3 9h18M8 5v4"/>',
    eye: '<path d="M2.5 12s3.5-6.5 9.5-6.5 9.5 6.5 9.5 6.5-3.5 6.5-9.5 6.5S2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
    plus: '<path d="M12 5v14M5 12h14"/>',
    minus: '<path d="M5 12h14"/>',
    back: '<path d="M14.5 6l-6 6 6 6"/>',
    chrome: '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.3"/><path d="M12 8.7h8M9.2 13.6L5.2 6.6M14.8 13.6l-4 7"/>',
    users: '<circle cx="9" cy="8.5" r="3.2"/><path d="M3.5 19a5.5 5.5 0 0 1 11 0"/><circle cx="17" cy="9.5" r="2.6"/><path d="M15.5 14.2A4.5 4.5 0 0 1 21 18.5"/>',
    headphones: '<path d="M4.5 15v-3a7.5 7.5 0 0 1 15 0v3"/><rect x="3.5" y="14" width="4" height="6" rx="1"/><rect x="16.5" y="14" width="4" height="6" rx="1"/>',
    screen: '<rect x="3" y="4.5" width="18" height="12" rx="1.5"/><path d="M12 16.5V20M8 20h8"/><path d="M12 13V8M9.5 10.3L12 7.8l2.5 2.5"/>',
    globe: '<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c2.6 2.4 3.8 5.3 3.8 8.5s-1.2 6.1-3.8 8.5c-2.6-2.4-3.8-5.3-3.8-8.5s1.2-6.1 3.8-8.5z"/>',
    exit: '<path d="M10 4H5.5a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1H10"/><path d="M10 12h10"/><path d="M16 8l4 4-4 4"/>',
    lock: '<rect x="5" y="10.5" width="14" height="10" rx="1.5"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/>',
  };
  const sprite = '<svg xmlns="http://www.w3.org/2000/svg" style="display:none">' +
    Object.entries(icons).map(([k, v]) => `<symbol id="i-${k}" viewBox="0 0 24 24" ${P}>${v}</symbol>`).join('') + '</svg>';
  const icon = (n, cls = '') => `<svg class="icon ${cls}" aria-hidden="true"><use href="#i-${n}"/></svg>`;
  window.kitIcon = icon;

  const parts = {
    picture: (d) => `<div class="player__picture scene" aria-hidden="true"></div>` +
      (d.sub === 'none' ? '' : `<p class="subtitle ${d.subSize ? 'subtitle--' + d.subSize : ''}">${d.sub || 'I kept the lantern lit, just in case.'}</p>`),

    top: (d) => {
      const b = d.b || 'here';
      const bChip = b === 'away'
        ? `<li class="presence__chip is-away">Alex ${d.bAway || 'left'}</li>`
        : `<li class="presence__chip presence__chip--b ${d.speaking === 'b' ? 'is-speaking' : ''}">Alex${d.speaking === 'b' ? icon('mic') + '<span class="sr-only">is talking</span>' : ''}${d.bMuted ? icon('mic-off') + '<span class="sr-only">muted</span>' : ''}</li>`;
      const aIcon = d.aMic === 'muted' ? icon('mic-off') + '<span class="sr-only">muted</span>' : d.aMic === 'denied' ? icon('warning') + '<span class="sr-only">microphone blocked</span>' : d.speaking === 'a' ? icon('mic') : '';
      // data-me="b": this laptop is the viewer, so Alex (who made the room) is person A.
      const youChip = `<li class="presence__chip presence__chip--a ${d.speaking === 'a' ? 'is-speaking' : ''}">You${aIcon}</li>`;
      const chips = d.me === 'b'
        ? bChip.replace('presence__chip--b', 'presence__chip--a') + youChip.replace('presence__chip--a', 'presence__chip--b')
        : youChip + bChip;
      return `<div class="scrim-top"></div><header class="player-top">
        <h1 class="player-top__title mq">${d.title || 'The Quiet Orchard'}</h1><div class="topbar__spacer"></div>
        <ul class="presence" aria-label="Who is watching">${chips}</ul></header>`;
    },

    controls: (d) => {
      const paused = d.paused === 'true';
      const voice = d.voice || 'on';
      const open = d.open || '';
      const vIcon = voice === 'on' ? 'mic' : 'mic-off';
      const vLabel = voice === 'on' ? 'Mute your voice (M)' : voice === 'muted' ? 'Unmute your voice (M)' : 'Microphone blocked. Show how to fix it';
      return `<div class="scrim-bottom"></div><div class="controls">
        <div class="seek-row tnum"><span class="time">${d.time || '1:12:03'}</span>
          <div class="seek ${d.seekHover ? 'is-hover' : ''}" role="slider" tabindex="0" aria-label="Seek" aria-valuetext="${d.time || '1:12:03'} of 1:58:42" style="--played:${d.played || '60.7%'};--buffered:${d.buffered || '68%'};--tip:${d.tipAt || '50%'}">
            <div class="seek__track"><div class="seek__buffered"></div><div class="seek__played"></div></div><div class="seek__thumb"></div>
            ${d.tip ? `<div class="tooltip seek__tip">${d.tip}</div>` : ''}
          </div><span class="time time--total">1:58:42</span></div>
        ${open === 'timing' ? `<div class="controls__row timing-row" role="group" aria-label="Subtitle timing, shared with Alex">
          <button class="icon-btn" aria-label="Back to the controls">${icon('back')}</button>
          <span class="timing-row__label mq">Subtitle timing</span>
          <button class="icon-btn" aria-label="Show subtitles earlier, [">${icon('minus')}</button>
          <output class="timing-row__value tnum" aria-live="polite">${d.timing || '0.0 s'}</output>
          <button class="icon-btn" aria-label="Show subtitles later, ]">${icon('plus')}</button>
          <span class="timing-row__hint">${d.timingHint || ''}</span>
          <button class="btn btn--ghost btn--sm">Reset</button>
          <div class="controls__spacer"></div>
          <span class="timing-row__shared">${icon('users', 'icon--sm')}Alex sees the same timing. Shortcut: [ and ]</span>
          <button class="btn btn--primary btn--sm">Done</button>
        </div>` : `<div class="controls__row">
          <button class="icon-btn" aria-label="${paused ? 'Play' : 'Pause'} (Space)">${icon(paused ? 'play' : 'pause')}</button>
          <button class="icon-btn" aria-label="Movie volume">${icon('volume')}</button>
          <div class="volume" aria-hidden="true"><div class="volume__bar" style="--level:70%"><i></i></div></div>
          <button class="icon-btn ${voice === 'denied' ? 'has-alert' : ''}" aria-label="${vLabel}" aria-pressed="${voice === 'muted'}">${icon(vIcon)}</button>
          <div class="controls__spacer"></div>
          <button class="icon-btn" aria-label="Subtitles (C)" aria-pressed="${d.cc !== 'off'}">${icon('cc')}</button>
          <button class="timing-btn" aria-expanded="${open === 'timing'}" aria-label="Subtitle timing, shared with Alex">Subtitle timing <span class="timing-btn__value tnum">${d.timing || '0.0 s'}</span></button>
          <button class="icon-btn" aria-label="Chat (T)" aria-pressed="${open === 'chat'}">${icon('chat')}</button>
          <button class="icon-btn" aria-label="Chat history (H)" aria-pressed="${open === 'history'}">${icon('history')}</button>
          <button class="icon-btn" aria-label="Settings (S)" aria-pressed="${open === 'settings'}">${icon('settings')}</button>
          <button class="icon-btn" aria-label="Keyboard shortcuts (?)" aria-pressed="${open === 'help'}">${icon('keyboard')}</button>
          <button class="icon-btn" aria-label="Exit full screen (F)">${icon('fullscreen-exit')}</button>
        </div>`}</div>`;
    },
  };

  function expand(root) {
    root.querySelectorAll('[data-kit]').forEach((el) => {
      const html = parts[el.dataset.kit](el.dataset);
      el.insertAdjacentHTML('beforebegin', html);
      el.remove();
    });
    root.querySelectorAll('[data-icon]').forEach((el) => {
      el.insertAdjacentHTML('afterbegin', icon(el.dataset.icon, el.dataset.iconClass || ''));
      el.removeAttribute('data-icon');
    });
  }

  function fit() {
    const actual = document.body.classList.contains('actual-size');
    document.querySelectorAll('.frame-wrap').forEach((w) => {
      const avail = Math.min(w.parentElement.clientWidth, 1440);
      w.style.setProperty('--fit', actual ? 1 : avail / 1440);
    });
  }

  document.addEventListener('DOMContentLoaded', () => {
    document.body.insertAdjacentHTML('afterbegin', sprite);
    expand(document);
    const sizeBtn = document.getElementById('toggle-size');
    if (sizeBtn) sizeBtn.addEventListener('click', () => {
      const on = document.body.classList.toggle('actual-size');
      sizeBtn.setAttribute('aria-pressed', on); fit();
    });
    const zoneBtn = document.getElementById('toggle-zones');
    if (zoneBtn) zoneBtn.addEventListener('click', () => {
      const on = document.body.classList.toggle('show-zones');
      zoneBtn.setAttribute('aria-pressed', on);
    });
    // ?solo=A1 shows that one frame alone at 100%, for screenshots.
    const solo = new URLSearchParams(location.search).get('solo');
    if (solo) {
      const f = document.querySelector(`#${solo} .frame`);
      if (f) {
        document.body.innerHTML = sprite;
        document.body.className = 'solo' + (new URLSearchParams(location.search).has('zones') ? ' show-zones' : '');
        document.body.appendChild(f);
        return;
      }
    }
    fit();
    window.addEventListener('resize', fit);
  });
})();
