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
/** The frame at `t` seconds. `small`: the phone's picture, without black bars in it, and with the car nearer. */
export function drawFrame(cv: HTMLCanvasElement, t: number, small: boolean): void {
  const [W, F, x] = [cv.width, cv.height, cv.getContext('2d')];
  if (!x) return;
  x.fillStyle = '#000'; x.fillRect(0, 0, W, F);
  const H = small ? F : W / 2.39, top = (F - H) / 2, u = W / (small ? 600 : 1000);
  const up = H * .13; // room for the subtitles under the car
  x.save(); x.beginPath(); x.rect(0, top, W, H); x.clip(); x.translate(0, top);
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
