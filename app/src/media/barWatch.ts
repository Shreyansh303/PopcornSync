// Looks at the movie now and then for black bars that are part of the video (bars.ts decides). A frame goes
// to the graphics card, is shrunk there to a few rows and columns, and comes back when it is ready: the
// page never waits for it, and no frame is lost over it.
import { BarFinder, COLUMNS, edgesOf, NO_BARS, ROWS, type Bars } from './bars.ts';

/** How often: until there is an answer, once there is one, and when a minute of looking found no bars. */
const LOOK_MS = 1200;
const AGAIN_MS = 2500;
const SELDOM_MS = 5000;
const SEARCH_LOOKS = 50;
/** The card needs a few milliseconds; asked again after this until it is done. */
const READY_MS = 40;

const VERTEX = `#version 300 es
void main() { gl_Position = vec4(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0, 0, 1); }`;
// The brightest of eight spots along the row. The first row of the copy is the top of the picture.
const FRAGMENT = `#version 300 es
precision highp float;
uniform highp sampler2D frame;
out vec4 color;
void main() {
  vec2 cell = 1.0 / vec2(${COLUMNS}.0, ${ROWS}.0);
  vec3 most = vec3(0);
  for (int i = 0; i < 8; i++) most = max(most, texture(frame, vec2((floor(gl_FragCoord.x) + (float(i) + 0.5) / 8.0) * cell.x, gl_FragCoord.y * cell.y)).rgb);
  color = vec4(most, 1);
}`;

/** What is looked at: the video, or for the checks without a movie a canvas that answers like one. */
export type Looked = { readonly currentTime: number; readonly readyState: number; readonly seeking: boolean; readonly videoWidth?: number; readonly videoHeight?: number; readonly frame?: HTMLCanvasElement | null };

export interface BarStats {
  bars: Bars;
  looks: number;
  /** Milliseconds this page spent on the slowest look, and on the average one. */
  worstMs: number;
  avgMs: number;
}

export class BarWatch {
  /** The one at work: for the checks. */
  static now: BarWatch | null = null;
  private readonly video: Looked;
  private readonly changed: (bars: Bars) => void;
  private finder: BarFinder | null = null;
  private shape = 0;
  private gl: WebGL2RenderingContext | null = null;
  private timer = 0;
  private at = -1;
  private stopped = false;
  private looks = 0;
  private spent = 0;
  private worst = 0;

  constructor(video: Looked, changed: (bars: Bars) => void) {
    this.video = video;
    this.changed = changed;
    BarWatch.now = this;
    this.later();
  }

  get bars(): Bars {
    return this.finder?.bars ?? NO_BARS;
  }

  stats(): BarStats {
    return { bars: this.bars, looks: this.looks, worstMs: Math.round(this.worst * 10) / 10, avgMs: this.looks ? Math.round((this.spent / this.looks) * 100) / 100 : 0 };
  }

  stop(): void {
    this.stopped = true;
    if (BarWatch.now === this) BarWatch.now = null;
    clearTimeout(this.timer);
    this.gl?.getExtension('WEBGL_lose_context')?.loseContext();
    this.gl = null;
  }

  private later(ms = this.bars !== NO_BARS ? AGAIN_MS : this.looks < SEARCH_LOOKS ? LOOK_MS : SELDOM_MS): void {
    if (!this.stopped) this.timer = window.setTimeout(() => this.look(), ms);
  }

  private look(): void {
    const { video } = this;
    const source = video instanceof HTMLVideoElement ? video : video.frame;
    const shape = (video.videoWidth ?? 0) / (video.videoHeight || 1);
    // The same frame again proves nothing, and nobody sees a hidden page.
    if (!source || !shape || document.hidden || video.seeking || video.readyState < 2 || video.currentTime === this.at) return this.later();
    if (shape !== this.shape) {
      const had = this.bars !== NO_BARS;
      this.shape = shape;
      this.finder = new BarFinder(shape);
      if (had) this.changed(NO_BARS);
    }
    this.at = video.currentTime;
    const t = performance.now();
    const gl = (this.gl ??= prepare());
    if (!gl || gl.isContextLost()) return; // the bars stay as they are known
    const read = shrink(gl, source);
    this.count(performance.now() - t);
    this.looks++;
    if (read) this.wait(gl, read);
    else this.later();
  }

  private wait(gl: WebGL2RenderingContext, read: WebGLSync): void {
    this.timer = window.setTimeout(() => {
      if (this.stopped || gl.isContextLost()) return;
      if (gl.getSyncParameter(read, gl.SYNC_STATUS) !== gl.SIGNALED) return this.wait(gl, read);
      const t = performance.now();
      gl.deleteSync(read);
      const pixels = new Uint8Array(COLUMNS * ROWS * 4);
      gl.getBufferSubData(gl.PIXEL_PACK_BUFFER, 0, pixels);
      const changed = this.finder!.add(edgesOf(pixels), t);
      this.count(performance.now() - t);
      if (changed) this.changed(this.bars);
      this.later();
    }, READY_MS);
  }

  private count(ms: number): void {
    this.spent += ms;
    this.worst = Math.max(this.worst, ms);
  }
}

function prepare(): WebGL2RenderingContext | null {
  const gl = document.createElement('canvas').getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
  if (!gl) return null;
  const program = gl.createProgram()!;
  for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
    const shader = gl.createShader(type)!;
    gl.shaderSource(shader, source);
    gl.compileShader(shader);
    gl.attachShader(program, shader);
  }
  gl.linkProgram(program);
  if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return null;
  gl.useProgram(program);
  gl.bindRenderbuffer(gl.RENDERBUFFER, gl.createRenderbuffer());
  gl.renderbufferStorage(gl.RENDERBUFFER, gl.RGBA8, COLUMNS, ROWS);
  gl.bindFramebuffer(gl.FRAMEBUFFER, gl.createFramebuffer());
  gl.framebufferRenderbuffer(gl.FRAMEBUFFER, gl.COLOR_ATTACHMENT0, gl.RENDERBUFFER, gl.getParameter(gl.RENDERBUFFER_BINDING));
  gl.bindBuffer(gl.PIXEL_PACK_BUFFER, gl.createBuffer());
  gl.bufferData(gl.PIXEL_PACK_BUFFER, COLUMNS * ROWS * 4, gl.STREAM_READ);
  gl.viewport(0, 0, COLUMNS, ROWS);
  return gl;
}

/** Null: this frame can't be read. */
function shrink(gl: WebGL2RenderingContext, source: TexImageSource): WebGLSync | null {
  const texture = gl.createTexture();
  gl.bindTexture(gl.TEXTURE_2D, texture);
  for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
  try {
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, source);
  } catch {
    gl.deleteTexture(texture);
    return null;
  }
  gl.drawArrays(gl.TRIANGLES, 0, 3);
  gl.readPixels(0, 0, COLUMNS, ROWS, gl.RGBA, gl.UNSIGNED_BYTE, 0);
  const done = gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE, 0);
  gl.deleteTexture(texture); // a whole 4K frame: not kept between two looks
  gl.flush();
  return done;
}
