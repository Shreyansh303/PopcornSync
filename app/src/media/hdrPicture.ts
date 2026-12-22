// An HDR10 movie on an ordinary screen: the page does the conversion that Chrome does too literally
// (tone.ts says why). The video gets a plain label (plainVideo.ts), so its frames arrive as the numbers in
// the file, and each new frame is drawn converted on a canvas that lies over the <video>. The video
// element itself plays as ever: sound, seeking, sync and dropped frames are its own.
//
// Where any of this is not possible the video keeps its HDR label and Chrome converts, as before: no
// WebGL 2, a screen that shows HDR itself, or a decoder that goes by the label in the picture data.
import { plainInit } from './plainVideo.ts';
import type { StreamHeader } from './streamHeader.ts';
import { GAMMA, lift, peakOf, TO_P3, TO_SRGB, toCode, TONE_GLSL, WHITE_NITS } from './tone.ts';

const PQ = 16;
const pictures = new WeakMap<object, HdrPicture>();

const VERTEX = `#version 300 es
out vec2 at;
void main() { vec2 p = vec2(gl_VertexID == 1 ? 3.0 : -1.0, gl_VertexID == 2 ? 3.0 : -1.0); at = vec2(p.x + 1.0, 1.0 - p.y) / 2.0; gl_Position = vec4(p, 0, 1); }`;

// Four samples a pixel: a 4K frame on a smaller screen is averaged, not skipped through. That also gives
// back steps between the 8-bit ones, and the noise (under one step) keeps them from showing in a sky.
const FRAGMENT = `#version 300 es
precision highp float;
uniform highp sampler2D frame;
uniform vec2 tap;
uniform vec2 tone; // the movie's peak (lifted) as a PQ code, and white as a share of it
uniform mat3 gamut;
in vec2 at;
out vec4 color;
${TONE_GLSL}
float noise(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))) - 0.5; }
void main() {
  vec3 code = (texture(frame, at + tap).rgb + texture(frame, at - tap).rgb + texture(frame, at + vec2(tap.x, -tap.y)).rgb + texture(frame, at + vec2(-tap.x, tap.y)).rgb) / 4.0;
  // By the brightest of the three, and the same factor for all: the hue stays.
  vec3 nits = toNits(code);
  float top = max(nits.r, max(nits.g, nits.b));
  if (top <= 0.0) { color = vec4(0, 0, 0, 1); return; }
  float to = toNits(vec3(rollOff(toCode(lift(top)), tone.x, tone.y))).r;
  vec3 light = nits * (to / top / ${WHITE_NITS.toFixed(1)});
  vec3 shown = pow(clamp(gamut * light, 0.0, 1.0), vec3(1.0 / ${GAMMA.toFixed(1)}));
  color = vec4(shown + noise(gl_FragCoord.xy) / 255.0, 1);
}`;

const matches = (q: string) => typeof matchMedia === 'function' && matchMedia(q).matches;

/**
 * Whether the page converts on this screen. Not on one that shows HDR itself. A Mac says it does as soon
 * as its screen has some brightness to spare, also a MacBook Air; there dark scenes are as dark as anywhere.
 */
function wanted(): boolean {
  return /Mac/.test(navigator.userAgent) || !matches('(dynamic-range: high)');
}

interface Drawing {
  gl: WebGL2RenderingContext;
  tap: WebGLUniformLocation | null;
}

export interface HdrPictureStats {
  /** 'converting', or why Chrome does it. */
  state: string;
  peakNits: number;
  drawn: number;
  /** Frames Chrome showed that this page was too late for. */
  missed: number;
  /** Milliseconds this page spent on the slowest and on the average frame. */
  worstMs: number;
  avgMs: number;
}

export class HdrPicture {
  /** Lies over the video. In the page as long as the page converts. */
  readonly canvas = document.createElement('canvas');
  private readonly video: HTMLVideoElement;
  private drawing: Drawing | null = null;
  private state = 'no HDR movie';
  private opened: Uint8Array<ArrayBuffer> | null = null;
  /** The video has its plain label: the canvas belongs over it, also while the graphics card is away. */
  private plain = false;
  private peak = 0;
  private frame = 0;
  private size = [0, 0];
  private checked = false;
  private disposed = false;
  private drawn = 0;
  private missed = 0;
  private shown = 0;
  private spent = 0;
  private worst = 0;
  private readonly resized: ResizeObserver;

  constructor(video: HTMLVideoElement) {
    this.video = video;
    pictures.set(video, this);
    this.canvas.setAttribute('aria-hidden', 'true');
    this.canvas.style.cssText = 'position:absolute;inset:0;width:100%;height:100%;pointer-events:none';
    this.canvas.addEventListener('webglcontextlost', (e) => {
      e.preventDefault(); // so that it can come back
      this.drawing = null;
      this.uncover('lost');
    });
    this.canvas.addEventListener('webglcontextrestored', () => {
      if (this.disposed || !this.prepare()) return;
      this.state = 'converting';
      this.canvas.style.visibility = '';
      this.video.style.filter = '';
      this.draw();
    });
    // Also when it comes into the page: a paused movie has no new frame to tell of.
    this.resized = new ResizeObserver(() => this.draw());
  }

  /** The init segment to open the video with. The sink asks before any picture data, and again if that failed. */
  init(header: Pick<StreamHeader, 'initVideo' | 'colour'>): Uint8Array<ArrayBuffer> {
    return (this.opened ??= this.open(header));
  }

  private open(header: Pick<StreamHeader, 'initVideo' | 'colour'>): Uint8Array<ArrayBuffer> {
    const { initVideo, colour } = header;
    if (colour?.transfer !== PQ) return initVideo;
    if (!wanted()) return this.leave('the screen shows HDR', initVideo);
    try {
      const plain = plainInit(initVideo);
      this.peak = peakOf(initVideo);
      if (!('requestVideoFrameCallback' in this.video) || !this.prepare()) return this.leave('no WebGL 2', initVideo);
      this.state = 'converting';
      this.plain = true;
      this.resized.observe(this.canvas);
      this.next();
      return plain;
    } catch (e) {
      return this.leave(`failed: ${(e as Error).message}`, initVideo);
    }
  }

  /** What has to be in the page: the video, and the canvas over it when the page converts. */
  get nodes(): HTMLElement[] {
    return this.plain ? [this.video, this.canvas] : [this.video];
  }

  stats(): HdrPictureStats {
    return { state: this.state, peakNits: this.peak, drawn: this.drawn, missed: this.missed, worstMs: Math.round(this.worst * 10) / 10, avgMs: this.drawn ? Math.round((this.spent / this.drawn) * 100) / 100 : 0 };
  }

  dispose(): void {
    if (this.disposed) return;
    this.disposed = true;
    this.video.cancelVideoFrameCallback?.(this.frame);
    this.resized.disconnect();
    this.canvas.remove();
    this.drawing?.gl.getExtension('WEBGL_lose_context')?.loseContext(); // its memory now, not at the next clean-up
    this.drawing = null;
  }

  private leave(why: string, init: Uint8Array<ArrayBuffer>): Uint8Array<ArrayBuffer> {
    this.state = why;
    return init;
  }

  /**
   * The graphics card dropped the canvas while the video has its plain label: the bare numbers show, a
   * grey picture. A filter brings it near enough to watch until the canvas is back.
   */
  private uncover(state: string): void {
    if (this.disposed) return;
    this.state = state;
    this.canvas.style.visibility = 'hidden';
    this.video.style.filter = 'saturate(1.5) brightness(1.7)';
  }

  private prepare(): boolean {
    const gl = this.canvas.getContext('webgl2', { alpha: false, antialias: false, depth: false, stencil: false });
    if (!gl) return false;
    const program = gl.createProgram()!;
    for (const [type, source] of [[gl.VERTEX_SHADER, VERTEX], [gl.FRAGMENT_SHADER, FRAGMENT]] as const) {
      const shader = gl.createShader(type)!;
      gl.shaderSource(shader, source);
      gl.compileShader(shader);
      gl.attachShader(program, shader);
    }
    gl.linkProgram(program);
    if (!gl.getProgramParameter(program, gl.LINK_STATUS)) return false;
    gl.useProgram(program);
    const p3 = matches('(color-gamut: p3)') && 'drawingBufferColorSpace' in gl;
    if (p3) gl.drawingBufferColorSpace = 'display-p3';
    gl.uniformMatrix3fv(gl.getUniformLocation(program, 'gamut'), true, p3 ? TO_P3 : TO_SRGB);
    const peak = toCode(lift(this.peak));
    gl.uniform2f(gl.getUniformLocation(program, 'tone'), peak, toCode(WHITE_NITS) / peak);
    gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
    for (const [key, value] of [[gl.TEXTURE_MIN_FILTER, gl.LINEAR], [gl.TEXTURE_MAG_FILTER, gl.LINEAR], [gl.TEXTURE_WRAP_S, gl.CLAMP_TO_EDGE], [gl.TEXTURE_WRAP_T, gl.CLAMP_TO_EDGE]]) gl.texParameteri(gl.TEXTURE_2D, key, value);
    this.drawing = { gl, tap: gl.getUniformLocation(program, 'tap') };
    this.size = [0, 0];
    return true;
  }

  private next(): void {
    this.frame = this.video.requestVideoFrameCallback((_now, frame) => {
      if (this.disposed) return;
      this.next();
      if (this.shown) this.missed += Math.max(0, frame.presentedFrames - this.shown - 1);
      this.shown = frame.presentedFrames;
      const t = performance.now();
      if (!this.draw()) return;
      const ms = performance.now() - t;
      this.drawn++;
      this.spent += ms;
      if (this.drawn > 1) this.worst = Math.max(this.worst, ms);
    });
  }

  /** The first frame says whether the plain label arrived. If not, Chrome is converting: leave it to it. */
  private plainFrame(): boolean {
    this.checked = true;
    let transfer: string | null = null;
    try {
      const f = new VideoFrame(this.video);
      transfer = f.colorSpace.transfer;
      f.close();
    } catch {
      return true; // no such thing here: the label is all there is to go by
    }
    if (transfer !== 'pq') return true;
    this.state = 'the picture kept its HDR label';
    this.plain = false;
    this.dispose();
    return false;
  }

  /** Draws the frame the video is at. */
  private draw(): boolean {
    if (!this.drawing || this.disposed || this.video.readyState < 2) return false;
    if (!this.checked && !this.plainFrame()) return false;
    const { canvas, video } = this;
    const { gl, tap } = this.drawing;
    const [vw, vh] = [video.videoWidth, video.videoHeight];
    const [w, h] = [Math.round(canvas.clientWidth * devicePixelRatio), Math.round(canvas.clientHeight * devicePixelRatio)];
    if (!vw || !vh || !w || !h) return false;
    gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, video);
    if (canvas.width !== w || canvas.height !== h) {
      canvas.width = w;
      canvas.height = h;
    }
    // The picture as large as it fits, in the middle, like object-fit: contain.
    const scale = Math.min(w / vw, h / vh);
    const [pw, ph] = [Math.round(vw * scale), Math.round(vh * scale)];
    if (this.size[0] !== pw || this.size[1] !== ph) {
      this.size = [pw, ph];
      gl.uniform2f(tap, 1 / pw / 4, 1 / ph / 4);
    }
    gl.viewport(0, 0, w, h);
    gl.clear(gl.COLOR_BUFFER_BIT);
    gl.viewport((w - pw) >> 1, (h - ph) >> 1, pw, ph);
    gl.drawArrays(gl.TRIANGLES, 0, 3);
    return true;
  }
}

/** The picture of this video element, if the page looks after one. */
export const pictureOf = (video: object): HdrPicture | undefined => pictures.get(video);
