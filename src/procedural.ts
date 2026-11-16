/**
 * Procedural asset paints (Genesis track gap 3, docs/genesis.zh-CN.md):
 * zero-dependency in-engine backgrounds — grain, fbm clouds, patterns and a
 * soft glow — the offline fallback and texture bed next to the web-asset
 * pipeline. The pixel math is deliberately transcendental-free (integer hash
 * via imul, IEEE f64 + - * / and sqrt, polynomial smoothsteps) so the Rust
 * mirror in engine-rs/src/procedural.rs is bit-identical by construction —
 * sin/cos/exp/pow differ across libms and are DO-NOT-USE here.
 *
 * Buffers are straight (non-premultiplied) RGBA over opaque/transparent —
 * the caller puts them through the same canvas store boundary as
 * paintGradient's getImageData/putImageData pair.
 */

export type ProceduralKind = 'grain' | 'clouds' | 'checker' | 'stripes' | 'dots' | 'glow';

/** [r, g, b] each 0..255, optional [3] alpha 0..1 (default 1). */
export type ProceduralColor = [number, number, number, number?];

export interface ProceduralSpec {
  kind: ProceduralKind;
  /** integer seed, |seed| < 2^31; default 0 */
  seed?: number;
  /** cell size in px, 2..4096 (clouds/patterns); glow: falloff radius */
  scale?: number;
  /** clouds only, 1..8; default 4 */
  octaves?: number;
  /** the two ramp ends; defaults opaque black → opaque white */
  colorA?: ProceduralColor;
  colorB?: ProceduralColor;
  /** stripes only: band axis; default 'x' */
  direction?: 'x' | 'y';
  /** glow only: center in layer-local px; defaults to the layer center */
  cx?: number;
  cy?: number;
  /** 'paint' (default) composites the ramp OVER the existing pixels
   *  (straight-space source-over — a subtle grain keeps the paper opaque);
   *  'replace' overwrites, the gradient-tool's semantics. */
  /** P0.3 (field-knight F3): 'preserve' (default) masks the pass by the
   *  destination layer's existing alpha — procedural pixels land only
   *  inside the subject; 'overwrite' is the pre-P0 whole-rect behavior. */
  alpha?: 'preserve' | 'overwrite';
  blend?: 'paint' | 'replace';
}

/** u32 xorshift-ish mix — Math.imul keeps every multiply inside 32 bits so
 *  Rust's wrapping_mul lands on the same bits; `>>> 13/16` are logical
 *  shifts of the same u32 pattern. Returns [0, 1). */
export function hash2(ix: number, iy: number, seed: number): number {
  let h = Math.imul(ix | 0, 374761393) + Math.imul(iy | 0, 668265263) + Math.imul(seed | 0, 2246822519);
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  h ^= h >>> 16;
  return (h >>> 0) / 4294967296;
}

function smooth(u: number): number {
  return u * u * (3 - 2 * u);
}

function clamp01(u: number): number {
  return u < 0 ? 0 : u > 1 ? 1 : u;
}

/** value noise: bilinear over hashed lattice corners with smoothstep fade */
function vnoise(fx: number, fy: number, seed: number): number {
  const x0 = Math.floor(fx);
  const y0 = Math.floor(fy);
  const su = smooth(fx - x0);
  const sv = smooth(fy - y0);
  const a = hash2(x0, y0, seed);
  const b = hash2(x0 + 1, y0, seed);
  const c = hash2(x0, y0 + 1, seed);
  const d = hash2(x0 + 1, y0 + 1, seed);
  const top = a + (b - a) * su;
  const bot = c + (d - c) * su;
  return top + (bot - top) * sv;
}

function parseColor(c: ProceduralColor | undefined, fallback: [number, number, number]): [number, number, number, number] {
  if (!c) return [fallback[0], fallback[1], fallback[2], 1];
  return [c[0], c[1], c[2], c.length > 3 && typeof c[3] === 'number' ? c[3] : 1];
}

/** channel ramp end → byte with the paintGradient rounding (values ≥ 0) */
function rampByte(a: number, b: number, v: number): number {
  return Math.min(255, Math.max(0, Math.round(a + (b - a) * v)));
}

/** alpha ramp end (0..1) → byte, same rounding */
function rampAlpha(a: number, b: number, v: number): number {
  return Math.min(255, Math.max(0, Math.round((a + (b - a) * v) * 255)));
}

/** The [0,1) field each kind reduces to, over layer-local pixel centers. */
function field(kind: ProceduralSpec['kind'], spec: ProceduralSpec, w: number, h: number): (x: number, y: number) => number {
  const seed = spec.seed ?? 0;
  const scale = spec.scale ?? 64;
  switch (kind) {
    case 'grain':
      return (x, y) => hash2(x, y, seed);
    case 'clouds': {
      const octaves = spec.octaves ?? 4;
      return (x, y) => {
        const fx = (x + 0.5) / scale;
        const fy = (y + 0.5) / scale;
        let amp = 1;
        let norm = 0;
        let sum = 0;
        let f = 1;
        for (let o = 0; o < octaves; o++) {
          sum += vnoise(fx * f, fy * f, seed + o * 101) * amp;
          norm += amp;
          amp *= 0.5;
          f *= 2;
        }
        return sum / norm;
      };
    }
    case 'checker':
      return (x, y) => {
        const c = Math.floor((x + 0.5) / scale) + Math.floor((y + 0.5) / scale);
        return ((c % 2) + 2) % 2;
      };
    case 'stripes':
      return spec.direction === 'y'
        ? (x, y) => {
          const c = Math.floor((y + 0.5) / scale);
          return ((c % 2) + 2) % 2;
        }
        : (x, y) => {
          const c = Math.floor((x + 0.5) / scale);
          return ((c % 2) + 2) % 2;
        };
    case 'dots': {
      // disc of 0.28·scale hard to 0.36·scale feathered, centered per cell —
      // 0 at the disc center (colorA) rising to 1 at the rim (colorB)
      const inner = scale * 0.28;
      const outer = scale * 0.36;
      return (x, y) => {
        const cx = (Math.floor((x + 0.5) / scale) + 0.5) * scale;
        const cy = (Math.floor((y + 0.5) / scale) + 0.5) * scale;
        const d = Math.sqrt((x + 0.5 - cx) * (x + 0.5 - cx) + (y + 0.5 - cy) * (y + 0.5 - cy));
        return smooth(clamp01((d - inner) / (outer - inner)));
      };
    }
    case 'glow': {
      const cx = spec.cx ?? w / 2;
      const cy = spec.cy ?? h / 2;
      const radius = Math.max(2, scale);
      return (x, y) => {
        const d = Math.sqrt((x + 0.5 - cx) * (x + 0.5 - cx) + (y + 0.5 - cy) * (y + 0.5 - cy));
        return smooth(clamp01(d / radius));
      };
    }
  }
}

/** The straight-RGBA ramp buffer for a full layer-local frame (the
 *  'replace' semantics; paint-mode compositing happens in compositeInto). */
export function proceduralRgba(w: number, h: number, spec: ProceduralSpec): { rgba: Uint8ClampedArray; } {
  const a = parseColor(spec.colorA, [0, 0, 0]);
  const b = parseColor(spec.colorB, [255, 255, 255]);
  const f = field(spec.kind, spec, w, h);
  const rgba = new Uint8ClampedArray(w * h * 4);
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      const i = (y * w + x) * 4;
      const v = f(x, y);
      rgba[i] = rampByte(a[0], b[0], v);
      rgba[i + 1] = rampByte(a[1], b[1], v);
      rgba[i + 2] = rampByte(a[2], b[2], v);
      rgba[i + 3] = rampAlpha(a[3], b[3], v);
    }
  }
  return { rgba };
}

/** Paint-mode source-over of the procedural ramp INTO the layer's existing
 *  straight pixels, over the given layer-local rect (default whole frame).
 *  Field defaults (glow center) resolve against the FULL layer dims.
 *  f64 exact — the Rust mirror (engine-rs procedural.rs) lands bit-identical. */
export function compositeInto(d: Uint8ClampedArray, dstW: number, dstH: number, spec: ProceduralSpec, rect?: { x: number; y: number; w: number; h: number }): void {
  const rx = rect ? Math.max(0, rect.x) : 0;
  const ry = rect ? Math.max(0, rect.y) : 0;
  const rw = rect ? rect.w : dstW;
  const rh = rect ? rect.h : dstH;
  const a = parseColor(spec.colorA, [0, 0, 0]);
  const b = parseColor(spec.colorB, [255, 255, 255]);
  const f = field(spec.kind, spec, dstW, dstH);
  // P0.3: 'preserve' keeps the destination's silhouette — the pass paints
  // INSIDE the existing alpha (a live mask sampling dst alpha), so
  // transparent background never picks up procedural pixels.
  const preserve = (spec.alpha ?? 'preserve') === 'preserve';
  for (let y = 0; y < rh; y++) {
    for (let x = 0; x < rw; x++) {
      const di = ((y + ry) * dstW + (x + rx)) * 4;
      const v = f(x, y);
      const pa = (a[3] + (b[3] - a[3]) * v);
      const da = d[di + 3] / 255;
      if (preserve) {
        // inside-silhouette paint: alpha stays da; color lerps to the proc
        // colour by pa within that coverage; fully transparent stays put
        if (da <= 0) continue;
        for (let c = 0; c < 3; c++) {
          const pc = (a[c] + (b[c] - a[c]) * v) / 255;
          const dc = d[di + c] / 255;
          const oc = pa * pc + (1 - pa) * dc;
          d[di + c] = Math.min(255, Math.max(0, Math.round(oc * 255)));
        }
        continue;
      }
      const oa = pa + (1 - pa) * da;
      if (oa <= 0) {
        d[di] = 0;
        d[di + 1] = 0;
        d[di + 2] = 0;
        d[di + 3] = 0;
        continue;
      }
      for (let c = 0; c < 3; c++) {
        const pc = (a[c] + (b[c] - a[c]) * v) / 255;
        const dc = d[di + c] / 255;
        const oc = (pc * pa + dc * da * (1 - pa)) / oa;
        d[di + c] = Math.min(255, Math.max(0, Math.round(oc * 255)));
      }
      d[di + 3] = Math.min(255, Math.max(0, Math.round(oa * 255)));
    }
  }
}

/** Validated spec from the op's raw JSON — throws with the op's voice. */
export function validateSpec(raw: {
  kind?: unknown; seed?: unknown; scale?: unknown; octaves?: unknown;
  colorA?: unknown; colorB?: unknown; direction?: unknown; cx?: unknown; cy?: unknown;
  blend?: unknown; alpha?: unknown;
}): ProceduralSpec {
  const kinds: ProceduralKind[] = ['grain', 'clouds', 'checker', 'stripes', 'dots', 'glow'];
  if (!kinds.includes(raw.kind as ProceduralKind)) {
    throw new Error(`paintProcedural: kind must be one of ${kinds.join('/')}`);
  }
  const seed = raw.seed ?? 0;
  if (seed !== undefined && (typeof seed !== 'number' || !Number.isInteger(seed) || Math.abs(seed) > 2147483647)) {
    throw new Error('paintProcedural: seed must be an integer within ±2^31-1');
  }
  const scale = raw.scale ?? 64;
  if (typeof scale !== 'number' || !(scale >= 2 && scale <= 4096)) {
    throw new Error('paintProcedural: scale must be 2..4096 (px)');
  }
  let octaves = raw.octaves ?? 4;
  if (typeof octaves !== 'number' || !Number.isInteger(octaves) || octaves < 1 || octaves > 8) {
    throw new Error('paintProcedural: octaves must be an integer 1..8');
  }
  const dir = raw.direction ?? 'x';
  if (dir !== 'x' && dir !== 'y') throw new Error('paintProcedural: direction must be "x" or "y"');
  const blend = raw.blend ?? 'paint';
  if (blend !== 'paint' && blend !== 'replace') throw new Error('paintProcedural: blend must be "paint" or "replace"');
  const alphaMode = raw.alpha ?? 'preserve';
  if (alphaMode !== 'preserve' && alphaMode !== 'overwrite') throw new Error('paintProcedural: alpha must be "preserve" or "overwrite"');
  const color = (v: unknown, name: string): ProceduralColor | undefined => {
    if (v === undefined) return undefined;
    if (!Array.isArray(v) || (v.length !== 3 && v.length !== 4)) {
      throw new Error(`paintProcedural: ${name} must be [r,g,b] or [r,g,b,a]`);
    }
    for (let k = 0; k < 3; k++) {
      if (typeof v[k] !== 'number' || v[k] < 0 || v[k] > 255) {
        throw new Error(`paintProcedural: ${name} channels must be 0..255`);
      }
    }
    if (v.length === 4 && (typeof v[3] !== 'number' || v[3] < 0 || v[3] > 1)) {
      throw new Error(`paintProcedural: ${name} alpha must be 0..1`);
    }
    return v as ProceduralColor;
  };
  const spec: ProceduralSpec = {
    kind: raw.kind as ProceduralKind,
    seed: seed as number,
    scale,
    colorA: color(raw.colorA, 'colorA'),
    colorB: color(raw.colorB, 'colorB'),
    direction: dir,
    blend: blend as 'paint' | 'replace',
    alpha: alphaMode as 'preserve' | 'overwrite',
  };
  if (spec.kind === 'clouds') spec.octaves = octaves;
  if (raw.cx !== undefined) {
    if (typeof raw.cx !== 'number' || !Number.isFinite(raw.cx)) throw new Error('paintProcedural: cx must be a number');
    spec.cx = raw.cx;
  }
  if (raw.cy !== undefined) {
    if (typeof raw.cy !== 'number' || !Number.isFinite(raw.cy)) throw new Error('paintProcedural: cy must be a number');
    spec.cy = raw.cy;
  }
  return spec;
}
