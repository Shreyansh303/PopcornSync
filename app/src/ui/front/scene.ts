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

/** The drawing in CSS pixels, on a canvas in the screen's own. */
function paper(cv: HTMLCanvasElement): [CanvasRenderingContext2D, number, number] | null {
  const [x, W, H] = [cv.getContext('2d'), cv.clientWidth, cv.clientHeight];
  if (!x || !W || !H) return null;
  x.setTransform(cv.width / W, 0, 0, cv.height / H, 0, 0);
  return [x, W, H];
}
const flicker = (t: number) => .5 + .06 * Math.sin(t * 1.3) + .04 * Math.sin(t * 3.1);
function pauseSign(x: CanvasRenderingContext2D, W: number, H: number, s: number): void {
  x.fillStyle = 'rgba(0,0,0,.42)'; x.fillRect(0, 0, W, H);
  x.fillStyle = '#fff'; x.fillRect(W / 2 - s * .8, H / 2 - s, s * .55, s * 2); x.fillRect(W / 2 + s * .25, H / 2 - s, s * .55, s * 2);
}

/** Someone watching, from behind, with the film's light round them. bun: hair up. */
function person(x: CanvasRenderingContext2D, hx: number, hy: number, r: number, light: number, bun: boolean): void {
  const back = () => {
    x.beginPath(); x.ellipse(hx, hy, r, r * 1.14, 0, 0, 7); x.fill();
    if (bun) { x.beginPath(); x.arc(hx + r * .1, hy - r * 1.3, r * .55, 0, 7); x.fill(); }
    x.beginPath(); x.moveTo(hx - 2.7 * r, hy + 5 * r); x.bezierCurveTo(hx - 2.7 * r, hy + 1.7 * r, hx - 1.6 * r, hy + 1.5 * r, hx - .5 * r, hy + 1.1 * r); x.lineTo(hx + .5 * r, hy + 1.1 * r); x.bezierCurveTo(hx + 1.6 * r, hy + 1.5 * r, hx + 2.7 * r, hy + 1.7 * r, hx + 2.7 * r, hy + 5 * r); x.fill();
  };
  x.save(); x.translate(0, -1.7); x.fillStyle = `rgba(245,160,118,${light + .3})`; back(); x.restore(); x.fillStyle = '#080203'; back();
}

/** The room behind the phone's door: your brick wall on the left, theirs of wood on the right, one screen across both. */
export function drawRoom(cv: HTMLCanvasElement, t: number, playing: boolean): void {
  const p = paper(cv);
  if (!p) return;
  const [x, W, H] = p, mid = W / 2, floor = H * .7, light = flicker(t);
  x.fillStyle = '#4d0606'; x.fillRect(0, 0, mid, H); x.fillStyle = 'rgba(0,0,0,.24)';
  for (let j = 0; j * 13 < floor; j++) { x.fillRect(0, j * 13, mid, 1.5); for (let i = 0; i * 32 < mid + 32; i++) x.fillRect(i * 32 - (j % 2) * 16, j * 13, 1.5, 13); }
  x.fillStyle = '#2c1a1e'; x.fillRect(mid, 0, mid, H); x.fillStyle = 'rgba(0,0,0,.28)'; for (let i = 0; i * 15 < mid; i++) x.fillRect(mid + i * 15, 0, 1.5, floor);
  x.fillStyle = '#2a0c0a'; x.fillRect(0, floor, mid, H); x.fillStyle = '#1b0f12'; x.fillRect(mid, floor, mid, H);
  const hy = H * .66, r = Math.min(W * .056, H * .085), sw = W * .74, sh = Math.min(sw / 1.95, H * .44), sx = mid - sw / 2, sy = Math.max(H * .09, (hy - r * 1.2 - sh) * .6);
  const glow = x.createRadialGradient(mid, sy + sh / 2, sh * .3, mid, sy + sh / 2, W * .75);
  glow.addColorStop(0, `rgba(236,120,84,${light + .12})`); glow.addColorStop(.6, 'rgba(200,80,60,.16)'); glow.addColorStop(1, 'rgba(0,0,0,.42)'); x.fillStyle = glow; x.fillRect(0, 0, W, H);
  // Books on the left, a lamp on the right
  const shelf = sy + sh * .62, lx = W * .94;
  x.fillStyle = '#0c0405'; x.fillRect(W * .02, shelf, W * .085, 3); [15, 19, 13].forEach((h, i) => x.fillRect(W * .025 + i * 8, shelf - h, 6, h));
  x.fillRect(lx - 1, sy + sh * .5, 3, floor - sy - sh * .5); x.beginPath(); x.moveTo(lx - 14, sy + sh * .56); x.lineTo(lx - 7, sy + sh * .3); x.lineTo(lx + 8, sy + sh * .3); x.lineTo(lx + 15, sy + sh * .56); x.fill();
  x.beginPath(); x.roundRect(sx - 5, sy - 5, sw + 10, sh + 10, 5); x.fill();
  x.save(); x.translate(sx, sy); film(x, sw, sh, t, sw / 640); if (!playing) pauseSign(x, sw, sh, 15); x.restore();
  for (const theirs of [false, true]) {
    const cx = W * (theirs ? .73 : .27), top = hy + r * 1.75, w = W * .38, round = theirs ? 20 : 7;
    person(x, cx, hy, r, light, theirs);
    // the chair, its edge in the light
    [[theirs ? '#9b5a61' : '#7a1420', 0], [theirs ? '#6d3a42' : '#560a13', 3]].forEach(([colour, down]) => { x.fillStyle = colour as string; x.beginPath(); x.roundRect(cx - w / 2, top + (down as number), w, H, round); x.fill(); });
    x.fillStyle = 'rgba(0,0,0,.25)'; x.fillRect(cx - 1, top + 12, 2, H);
  }
}

/** The three portholes beside the steps: the link going out, a reel, the film. */
export function drawHole(cv: HTMLCanvasElement, t: number, step: number): void {
  const p = paper(cv);
  if (!p) return;
  const [x, W, H] = p;
  if (step === 2) { film(x, W, H, t, W / 330); return; }
  x.save(); x.fillStyle = '#23090a'; x.fillRect(0, 0, W, H);
  if (step === 1) {
    x.translate(W / 2, H / 2); x.rotate(t * Math.PI / 8); // three whole turns in the film's 48 s, so its end meets its start
    for (const [r, colour] of [[44, '#efe4e0'], [38, '#8e1b2c'], [33, '#efe4e0']] as const) { x.fillStyle = colour; x.beginPath(); x.arc(0, 0, r, 0, 7); x.fill(); }
    x.fillStyle = '#23090a'; for (let i = 0; i < 5; i++) { const a = i * Math.PI * .4; x.beginPath(); x.arc(Math.cos(a) * 20, Math.sin(a) * 20, 8, 0, 7); x.fill(); }
    x.beginPath(); x.arc(0, 0, 4, 0, 7); x.fill();
  } else {
    const g = x.createRadialGradient(W / 2, H / 2, 5, W / 2, H / 2, W * .6); g.addColorStop(0, '#7a2620'); g.addColorStop(1, '#1c0506'); x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.translate(W / 2, H / 2 + Math.sin(t * Math.PI / 2) * 2); x.rotate(-.16); x.fillStyle = '#fff'; x.beginPath(); x.roundRect(-41, -23, 82, 46, 4); x.fill();
    x.fillStyle = '#5a1512'; for (const y of [-23, 23]) { x.beginPath(); x.arc(16, y, 5, 0, 7); x.fill(); }
    x.strokeStyle = '#550000'; x.lineWidth = 2; x.setLineDash([4, 4]); x.beginPath(); x.moveTo(16, -16); x.lineTo(16, 18); x.stroke(); x.setLineDash([]);
    x.lineWidth = 4; for (const s of [-1, 1]) { x.save(); x.translate(-13 + s * 6.5, s * -3); x.rotate(-.5); x.beginPath(); x.roundRect(-10, -5.5, 20, 11, 5.5); x.stroke(); x.restore(); }
  }
  x.restore();
}
