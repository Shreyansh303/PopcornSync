// The little movie on the front page: a car at night. Every frame is drawn from its time alone, so two pictures
// given the same time show the same moment, wherever it was jumped to. Nothing to download.

export const LENGTH_SEC = 48;

interface Line { from: number; to: number; text: string }

const LINES: readonly Line[] = [
  { from: 3, to: 6.5, text: 'We could have taken the train.' },
  { from: 8, to: 11.5, text: 'You’d have slept through the moon.' },
  { from: 20, to: 23.5, text: 'Is that the sea already?' },
  { from: 25, to: 28, text: 'Not yet. Keep driving.' },
  { from: 38, to: 42, text: 'Wake me when it’s morning.' },
];

/** by: whose laptop it was typed on, the left (0) or the right (1). */
const CHAT: readonly (Line & { by: 0 | 1 })[] = [
  { from: 12.5, to: 18, by: 1, text: 'ok that moon' },
  { from: 29, to: 34, by: 0, text: 'they are SO lost' },
  { from: 35, to: 40, by: 1, text: 'haha yes' },
];

const at = <T extends Line>(lines: readonly T[], t: number): T | null => lines.find((l) => t >= l.from && t < l.to) ?? null;
export const subtitleAt = (t: number): string => at(LINES, t)?.text ?? '';
export const chatAt = (t: number): { by: 0 | 1; text: string } | null => at(CHAT, t);

const noise = (n: number): number => { const s = Math.sin(n * 127.1) * 43758.5453; return s - Math.floor(s); };
function ridge(x: CanvasRenderingContext2D, W: number, H: number, off: number, base: number, height: number, step: number, seed: number, colour: string): void {
  x.fillStyle = colour; x.beginPath(); x.moveTo(0, H);
  const at = (i: number) => base - height * (0.25 + 0.75 * noise(i + seed));
  const first = Math.floor(off / step);
  for (let i = first - 1; i * step - off < W + 2 * step; i++) {
    const [a, b] = [i * step - off, (i + 1) * step - off];
    if (i === first - 1) x.lineTo(a, at(i));
    x.bezierCurveTo(a + step / 2, at(i), b - step / 2, at(i + 1), b, at(i + 1));
  }
  x.lineTo(W, H); x.fill();
}
/** The film's picture at `t` seconds, in a box of W by H at the canvas's corner. u: how big things are in it. */
function film(x: CanvasRenderingContext2D, W: number, H: number, t: number, u: number): void {
  const up = H * .13; // room for the subtitles under the car
  x.save(); x.beginPath(); x.rect(0, 0, W, H); x.clip();
  const sky = x.createLinearGradient(0, 0, 0, H * 0.8);
  for (const [at, colour] of [[0, '#0d060d'], [0.42, '#3d0f1c'], [0.72, '#93302b'], [1, '#e08a55']] as const) sky.addColorStop(at, colour);
  x.fillStyle = sky; x.fillRect(0, 0, W, H);
  for (let i = 0; i < 70; i++) { x.fillStyle = `rgba(255,235,220,${(.25 + .55 * noise(i + 9)) * (1 - noise(i + 40) * .8)})`; const r = (0.6 + noise(i + 77)) * u; x.fillRect(noise(i) * W, noise(i + 40) * H * .42, r, r); }
  const mx = W * (.74 - t * .0011), my = H * (.24 + t * .0006), glow = x.createRadialGradient(mx, my, 20 * u, mx, my, 130 * u);
  glow.addColorStop(0, 'rgba(255,236,205,.42)'); glow.addColorStop(.3, 'rgba(255,236,205,.16)'); glow.addColorStop(.65, 'rgba(255,236,205,.04)'); glow.addColorStop(1, 'rgba(255,236,205,0)');
  x.fillStyle = glow; x.fillRect(0, 0, W, H); x.fillStyle = '#fff0d6'; x.beginPath(); x.arc(mx, my, 27 * u, 0, 7); x.fill();
  ridge(x, W, H, t * 6 * u, H * .72 - up, H * .3, 210 * u, 3, '#5a1a22');
  ridge(x, W, H, t * 17 * u, H * .78 - up, H * .2, 150 * u, 50, '#33101a');
  for (let i = Math.floor(t * 17 / 260) - 1; i < t * 17 / 260 + 5; i++) if (noise(i + 5) > .35) { x.fillStyle = '#ffcf87'; const hx = (i * 260 + 90 - t * 17) * u; x.fillRect(hx, H * .745 - up, 5 * u, 5 * u); x.fillRect(hx + 9 * u, H * .745 - up, 5 * u, 5 * u); }
  ridge(x, W, H, t * 60 * u, H * .87 - up, H * .09, 120 * u, 90, '#1a090f');
  x.fillStyle = '#0b0507'; x.fillRect(0, H * .86 - up, W, H * .14 + up);
  x.fillStyle = '#6d3a34'; for (let i = 0; i < 14; i++) x.fillRect((((i * 90 - t * 230) % 1260) + 1260) % 1260 * u - 100 * u, H * .945 - up * .8, 42 * u, 2.4 * u);
  // the car
  const cx = W * .36 + Math.sin(t * .35) * 26 * u, cy = H * .872 - up + Math.sin(t * 9) * .5 * u;
  const beam = x.createLinearGradient(cx + 60 * u, 0, cx + 420 * u, 0); beam.addColorStop(0, 'rgba(255,226,170,.62)'); beam.addColorStop(1, 'rgba(255,226,170,0)');
  x.fillStyle = beam; x.beginPath(); x.moveTo(cx + 60 * u, cy + 1 * u); x.lineTo(cx + 420 * u, cy - 20 * u); x.lineTo(cx + 420 * u, cy + 44 * u); x.lineTo(cx + 60 * u, cy + 9 * u); x.fill();
  x.fillStyle = '#050203'; x.beginPath(); x.moveTo(cx - 62 * u, cy + 16 * u); x.lineTo(cx - 62 * u, cy - 2 * u); x.lineTo(cx - 44 * u, cy - 5 * u); x.lineTo(cx - 28 * u, cy - 22 * u); x.lineTo(cx + 12 * u, cy - 22 * u); x.lineTo(cx + 32 * u, cy - 5 * u); x.lineTo(cx + 60 * u, cy); x.lineTo(cx + 63 * u, cy + 16 * u); x.fill();
  x.fillStyle = '#c9743f'; x.beginPath(); x.moveTo(cx - 24 * u, cy - 6 * u); x.lineTo(cx - 14 * u, cy - 18 * u); x.lineTo(cx - 6 * u, cy - 18 * u); x.lineTo(cx - 6 * u, cy - 6 * u); x.moveTo(cx - 2 * u, cy - 6 * u); x.lineTo(cx - 2 * u, cy - 18 * u); x.lineTo(cx + 9 * u, cy - 18 * u); x.lineTo(cx + 22 * u, cy - 6 * u); x.fill();
  x.fillStyle = '#050203'; for (const h of [-15, 4]) { x.beginPath(); x.arc(cx + h * u, cy - 10 * u, 4.2 * u, 0, 7); x.fill(); }
  for (const w of [-38, 38]) { x.fillStyle = '#050203'; x.beginPath(); x.arc(cx + w * u, cy + 16 * u, 11 * u, 0, 7); x.fill(); x.fillStyle = '#4a3030'; x.beginPath(); x.arc(cx + w * u, cy + 16 * u, 4 * u, 0, 7); x.fill(); }
  x.fillStyle = '#ff5a48'; x.fillRect(cx - 63 * u, cy + 1 * u, 4 * u, 6 * u); x.fillStyle = '#fff2cf'; x.fillRect(cx + 58 * u, cy + 2 * u, 5 * u, 6 * u);
  // poles going by, close
  x.fillStyle = '#050203'; for (let i = 0; i < 3; i++) { const px = ((((i * 620 - t * 330) % 1860) + 1860) % 1860 - 200) * u; x.fillRect(px, H * .1, 7 * u, H); x.fillRect(px - 26 * u, H * .16, 59 * u, 5 * u); }
  x.restore();
}

/** A laptop's screen: the film between its black bars. */
export function drawFrame(cv: HTMLCanvasElement, t: number): void {
  const [W, H, x] = [cv.width, cv.height, cv.getContext('2d')];
  if (!x) return;
  x.fillStyle = '#000'; x.fillRect(0, 0, W, H);
  x.save(); x.translate(0, (H - W / 2.39) / 2);
  film(x, W, W / 2.39, t, W / 1000);
  x.restore();
}

/** A home seen through its window: someone in front of their laptop, in the light of the film. who: the left home or the right. */
export function drawHome(cv: HTMLCanvasElement, t: number, who: 0 | 1, playing: boolean): void {
  const [W, H, x] = [cv.width, cv.height, cv.getContext('2d')];
  if (!x) return;
  const s = Math.min(W / 150, H / 200), mid = W / 2, sw = Math.min(W * .86, 172 * s), sh = sw / 1.7, top = Math.max(H * .2, H * .56 - sh), desk = top + sh + 12 * s;
  x.fillStyle = who ? '#170d12' : '#1a0a0b'; x.fillRect(0, 0, W, H);
  const lit = .5 + .06 * Math.sin(t * 1.3) + .03 * Math.sin(t * 3.1), glow = x.createRadialGradient(mid, top + sh / 2, sh * .3, mid, top + sh / 2, H * .8);
  glow.addColorStop(0, `rgba(222,104,76,${lit + .15})`); glow.addColorStop(1, 'rgba(222,104,76,0)'); x.fillStyle = glow; x.fillRect(0, 0, W, H);
  // A lamp on the right, books on the left
  x.fillStyle = '#0c0405';
  if (who) { const lx = mid + sw * .26; x.fillRect(lx, top - 24 * s, 3 * s, 24 * s); x.beginPath(); x.moveTo(lx - 14 * s, top - 14 * s); x.lineTo(lx - 7 * s, top - 34 * s); x.lineTo(lx + 10 * s, top - 34 * s); x.lineTo(lx + 17 * s, top - 14 * s); x.fill(); }
  else { x.fillRect(mid - sw * .42, top - 16 * s, 36 * s, 3 * s); [15, 19, 12, 17].forEach((h, i) => x.fillRect(mid - sw * .42 + (4 + i * 7) * s, top - (16 + h) * s, 5 * s, h * s)); }
  const table = x.createLinearGradient(0, desk, 0, H); table.addColorStop(0, '#6b2a22'); table.addColorStop(1, '#1d0a0a'); x.fillStyle = table; x.fillRect(0, desk, W, H - desk);
  x.fillStyle = '#050203'; x.beginPath(); x.roundRect(mid - sw / 2 - 4 * s, top - 4 * s, sw + 8 * s, sh + 8 * s, 5 * s); x.fill();
  x.fillRect(mid - sw / 2 - 9 * s, desk - 4 * s, sw + 18 * s, 5 * s);
  x.save(); x.translate(mid - sw / 2, top); film(x, sw, sh, t, sw / 480);
  if (!playing) { x.fillStyle = 'rgba(0,0,0,.4)'; x.fillRect(0, 0, sw, sh); x.fillStyle = '#fff'; const b = sh * .17; x.fillRect(sw / 2 - b * .95, sh * .4 - b, b * .6, b * 2); x.fillRect(sw / 2 + b * .35, sh * .4 - b, b * .6, b * 2); }
  x.restore();
  // The one watching, from behind, with the film's light round them
  const hx = mid + (who ? -16 : 14) * s, hy = desk + 8 * s, r = 16 * s;
  const back = () => {
    x.beginPath(); x.ellipse(hx, hy, r, r * 1.14, 0, 0, 7); x.fill();
    if (who) { x.beginPath(); x.arc(hx + 2 * s, hy - r * 1.3, r * .55, 0, 7); x.fill(); }
    x.beginPath(); x.moveTo(hx - 46 * s, H); x.bezierCurveTo(hx - 46 * s, hy + 26 * s, hx - 26 * s, hy + 24 * s, hx - 8 * s, hy + 18 * s); x.lineTo(hx + 8 * s, hy + 18 * s); x.bezierCurveTo(hx + 26 * s, hy + 24 * s, hx + 46 * s, hy + 26 * s, hx + 46 * s, H); x.fill();
  };
  x.save(); x.translate(0, -1.6 * s); x.fillStyle = `rgba(240,150,110,${lit + .15})`; back(); x.restore(); x.fillStyle = '#080203'; back();
}
