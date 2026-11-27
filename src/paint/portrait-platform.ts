/**
 * The 2D surface the portrait drawing kernels paint on (the iteration list's
 * §5) — a structural Canvas2D dialect, as `compose.ts` types the
 * compositor's: the same features kernel draws through Skia in the CLI and
 * MCP (`src/portrait-node.ts`) and through HTMLCanvasElement in the editor.
 * The kernels themselves import neither, so what the one draws the other
 * draws too.
 */

export interface PortraitGradient {
  addColorStop(offset: number, color: string): void;
}

export interface PortraitPath {
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  closePath(): void;
  addPath(path: PortraitPath): void;
}

export interface PortraitCtx {
  canvas: { width: number; height: number };
  createImageData(w: number, h: number): { data: Uint8ClampedArray };
  getImageData(x: number, y: number, w: number, h: number): { data: Uint8ClampedArray };
  putImageData(imageData: { data: Uint8ClampedArray }, x: number, y: number): void;
  drawImage(image: PortraitSurface, dx: number, dy: number): void;
  save(): void;
  restore(): void;
  translate(x: number, y: number): void;
  rotate(angle: number): void;
  scale(x: number, y: number): void;
  clip(path?: PortraitPath): void;
  beginPath(): void;
  closePath(): void;
  fill(path?: PortraitPath): void;
  stroke(path?: PortraitPath): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  bezierCurveTo(c1x: number, c1y: number, c2x: number, c2y: number, x: number, y: number): void;
  quadraticCurveTo(cx: number, cy: number, x: number, y: number): void;
  arc(x: number, y: number, r: number, a0: number, a1: number): void;
  ellipse(x: number, y: number, rx: number, ry: number, rot: number, a0: number, a1: number): void;
  createRadialGradient(x0: number, y0: number, r0: number, x1: number, y1: number, r1: number): PortraitGradient;
  createLinearGradient(x0: number, y0: number, x1: number, y1: number): PortraitGradient;
  fillStyle: string | PortraitGradient;
  strokeStyle: string | PortraitGradient;
  globalAlpha: number;
  lineWidth: number;
  lineCap: string;
  lineJoin: string;
  /** a CSS filter (`blur(0.7px)`); the empty string is none */
  filter: string;
  imageSmoothingEnabled: boolean;
}

export interface PortraitSurface {
  width: number;
  height: number;
  getContext(type: '2d'): PortraitCtx;
}

export interface PortraitPlatform {
  createCanvas(width: number, height: number): PortraitSurface;
  createPath(): PortraitPath;
}

/** A local scratch surface addressed in picture coordinates (draw at x/y;
 *  `commit` blits it back onto a picture-sized context, optionally blurred). */
export class PortraitPad {
  readonly surface: PortraitSurface;
  readonly ctx: PortraitCtx;
  constructor(
    private readonly platform: PortraitPlatform,
    readonly x0: number,
    readonly y0: number,
    readonly w: number,
    readonly h: number,
  ) {
    this.surface = platform.createCanvas(w, h);
    this.ctx = this.surface.getContext('2d');
    this.ctx.translate(-x0, -y0);
  }
  commit(target: PortraitCtx, opts: { blur?: number; alpha?: number } = {}): void {
    target.save();
    if (opts.blur) target.filter = `blur(${opts.blur}px)`;
    target.globalAlpha = opts.alpha ?? 1;
    target.imageSmoothingEnabled = true;
    target.drawImage(this.surface, this.x0, this.y0);
    target.restore();
  }
}

/** Bezier subpaths (a traced mask) as one path. */
export function pathOfSubpaths(platform: PortraitPlatform, subs: Array<{ points: Array<{ x: number; y: number; h1?: { x: number; y: number } | null; h2?: { x: number; y: number } | null }> }>): PortraitPath {
  const p = platform.createPath();
  for (const s of subs) {
    const a = s.points;
    if (a.length < 2) continue;
    p.moveTo(a[0].x, a[0].y);
    for (let i = 1; i <= a.length; i++) {
      const prev = a[i - 1], cur = a[i % a.length];
      if (prev.h2 && cur.h1) p.bezierCurveTo(prev.h2.x, prev.h2.y, cur.h1.x, cur.h1.y, cur.x, cur.y);
      else p.lineTo(cur.x, cur.y);
    }
    p.closePath();
  }
  return p;
}

/** A polyline as a smooth open run (quadratic through the midpoints). */
export function polylinePath(platform: PortraitPlatform, pts: Array<[number, number]>): PortraitPath {
  const p = platform.createPath();
  if (pts.length < 2) return p;
  p.moveTo(pts[0][0], pts[0][1]);
  for (let i = 1; i < pts.length - 1; i++) {
    const mx = (pts[i][0] + pts[i + 1][0]) / 2, my = (pts[i][1] + pts[i + 1][1]) / 2;
    p.quadraticCurveTo(pts[i][0], pts[i][1], mx, my);
  }
  p.lineTo(pts[pts.length - 1][0], pts[pts.length - 1][1]);
  return p;
}
