/**
 * PSD import — converts an ag-psd document into .compo layers. Dual-target:
 * the caller decodes rasters (browser: layer canvases; node: napi canvases
 * via ag-psd's initializeCanvas). The conversion report records everything
 * that did not map 1:1 — the report is part of the contract.
 */
import { readPsd, type Psd, type Layer as PsdLayer, type BlendMode, type AdjustmentLayer as PsdAdjustment } from 'ag-psd';
import { throwIfCancelled } from './cancel.js';
// deep import is deliberate: the allowlist lives on the reader module and the
// root package re-exports only a subset of it. No "exports" map on ag-psd, so
// Node and vite both resolve this to the SAME module instance the root uses.
import { supportedColorModes as agColorModes } from 'ag-psd/dist/psdReader.js';
import { gradientInterpolationMethodType as agGradientMethod } from 'ag-psd/dist/descriptor.js';
import type { Adjustment, BlendMode as CompoBlend, Layer, LayerEffects, LayerShape, Manifest } from './types.js';
import { rasterizeVectorMask, rasterizeLinearGradient, rasterizePatternTiles, type MaskPath, type GradientStopLike } from './vectormask.js';
import { readFilterEffectMasks, readPsdPlanes, type FilterEffectMask } from './psd-planes.js';
import { parseWarpMesh, bakeWarpMesh } from './psd-warp.js';
import { parsePsb } from './psb.js';
export { parsePsb };
import { labD50ToSrgb } from './cmyk.js';

/** Sample a sorted (pos, a) opacity ramp at pos — v11 gradient alpha. */
function sampleOpacityRamp(ramp: Array<{ pos: number; a: number }>, pos: number): number {
  if (ramp.length === 0) return 1;
  if (pos <= ramp[0].pos) return ramp[0].a;
  const last = ramp[ramp.length - 1];
  if (pos >= last.pos) return last.a;
  for (let i = 1; i < ramp.length; i++) {
    if (pos <= ramp[i].pos) {
      const A = ramp[i - 1], B = ramp[i];
      const k = B.pos === A.pos ? 0 : (pos - A.pos) / (B.pos - A.pos);
      return A.a + (B.a - A.a) * k;
    }
  }
  return last.a;
}

export interface ConvertedRaster {
  dataUrl: string;
  width: number;
  height: number;
  /** mask raster (grayscale PNG) when the psd layer carries one */
  maskDataUrl?: string;
}

export interface ConversionReport {
  file: string;
  layersCreated: number;
  groupsCreated: number;
  masksImported: number;
  notes: string[];
}

/** Exported for src/asl.ts — the PSD blend-mode signature → compo blend map. */
export const BLEND_MAP: Record<string, string> = {
  normal: 'normal',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  difference: 'difference',
  exclusion: 'exclusion',
  'color dodge': 'color-dodge',
  'color burn': 'color-burn',
  'linear dodge': 'linear-dodge',
  'linear burn': 'linear-burn',
  'soft light': 'soft-light',
  'hard light': 'hard-light',
  'vivid light': 'vivid-light',
  'linear light': 'linear-light',
  'pin light': 'pin-light',
  'hard mix': 'hard-mix',
  subtract: 'subtract',
  divide: 'divide',
  hue: 'hue',
  saturation: 'saturation',
  color: 'color',
  luminosity: 'luminosity',
};

/** ag-psd effect record → compo LayerEffects (format v2). Only visually
 *  meaningful, exactly-mappable effects convert; unmappable ones are counted
 *  so the report can summarize what was dropped. */
/** Exported for the .asl style-library reader (src/asl.ts): the same
 *  corpus-verified ag-psd-effects → compo-effects mapping the PSD import
 *  rides. */
export function mapEffects(child: PsdLayer, dropped: { count: number }): LayerEffects | undefined {
  const e = (child as { effects?: Record<string, unknown> }).effects;
  if (!e) return undefined;
  const out: LayerEffects = {};
  const rgb = (c: unknown): [number, number, number] => {
    const k = c as { r?: number; g?: number; b?: number } | undefined;
    return [Math.round(k?.r ?? 0), Math.round(k?.g ?? 0), Math.round(k?.b ?? 0)];
  };
  const uv = (v: unknown): number => (typeof v === 'number' ? v : ((v as { value?: number })?.value ?? 0));
  const clamp = (v: number, lo: number, hi: number): number => Math.max(lo, Math.min(hi, v));
  // sample a sorted (pos, a) ramp at pos — the opacityStops reconstruction
  const opacityAt = (ramp: Array<{ pos: number; a: number }>, pos: number): number => {
    if (ramp.length === 0) return 1;
    if (pos <= ramp[0].pos) return ramp[0].a;
    const last = ramp[ramp.length - 1];
    if (pos >= last.pos) return last.a;
    for (let i = 1; i < ramp.length; i++) {
      if (pos <= ramp[i].pos) {
        const A = ramp[i - 1], B = ramp[i];
        const k = B.pos === A.pos ? 0 : (pos - A.pos) / (B.pos - A.pos);
        return A.a + (B.a - A.a) * k;
      }
    }
    return last.a;
  };
  const first = <T,>(a: unknown): T | undefined => {
    const arr = a as Array<T & { enabled?: boolean }> | undefined;
    if (!Array.isArray(arr) || arr.length === 0) return undefined;
    return arr.find((x) => x.enabled !== false) ?? arr[0];
  };
  interface ShadowLike { enabled?: boolean; size?: unknown; angle?: number; distance?: unknown; color?: unknown; opacity?: number }
  const shadowOf = (s: ShadowLike | undefined, kind: 'shadow' | 'innerShadow'): void => {
    if (!s || s.enabled === false) return;
    if (s.size === undefined && s.distance === undefined) return;
    out[kind] = {
      angle: Math.round(s.angle ?? 90),
      distance: clamp(uv(s.distance), 0, 5000),
      blur: clamp(uv(s.size), 0, 5000),
      color: rgb(s.color),
      opacity: s.opacity ?? 1,
    };
  };
  shadowOf(first<ShadowLike>(e.dropShadow), 'shadow');
  shadowOf(first<ShadowLike>(e.innerShadow), 'innerShadow');
  const st = first<{ enabled?: boolean; size?: unknown; position?: string; fillType?: string; color?: unknown; opacity?: number }>(e.stroke);
  if (st && st.enabled !== false && uv(st.size) > 0) {
    if (st.fillType && st.fillType !== 'color') dropped.count++;
    const position = st.position === 'inside' ? 'inside' : st.position === 'center' ? 'center' : 'outside';
    out.stroke = {
      size: clamp(uv(st.size), 0, 500),
      color: rgb(st.color),
      opacity: st.opacity ?? 1,
      inside: position === 'inside',
      position,
    };
  }
  // PS allows SEVERAL colour overlays on one layer (this file's smart-object
  // glow carries two); ag-psd hands them over as an array. They paint in
  // order onto each other, so they fold into one equivalent overlay:
  // orig → c1@o1 → c2@o2 gives C·O + orig·(1−O) with O = o2+O₁(1−o2).
  const fills = (Array.isArray(e.solidFill) ? e.solidFill : e.solidFill ? [e.solidFill] : []) as Array<{ enabled?: boolean; color?: unknown; opacity?: number }>;
  const active = fills.filter(f => f.enabled !== false && f.color);
  if (active.length > 0) {
    let color = rgb(active[0].color);
    let op = active[0].opacity ?? 1;
    for (const f of active.slice(1)) {
      const o = f.opacity ?? 1;
      const c = rgb(f.color);
      const nextOp = o + op * (1 - o);
      if (nextOp > 0) {
        for (let k = 0; k < 3; k++) color[k] = Math.round((c[k] * o + color[k] * op * (1 - o)) / nextOp);
        op = nextOp;
      }
    }
    out.colorOverlay = { color, opacity: op };
  }
  // curves arrive as {curve: [{x,y} in 0..255]} — 2-point linear = absent
  const curveOf = (c: { curve?: Array<{ x?: number; y?: number }> } | null | undefined): Array<{ x: number; y: number }> | undefined => {
    const pts = (c?.curve ?? [])
      .map(pt => ({ x: Math.max(0, Math.min(255, Math.round(pt.x ?? 0))), y: Math.max(0, Math.min(255, Math.round(pt.y ?? 0))) }))
      .sort((a, b) => a.x - b.x);
    if (pts.length < 2) return undefined;
    if (pts.length === 2 && pts[0].x === 0 && pts[0].y === 0 && pts[1].x === 255 && pts[1].y === 255) return undefined;
    return pts;
  };
  const glowOf = (
    g: {
      enabled?: boolean; size?: unknown; color?: unknown; opacity?: number; technique?: string;
      choke?: { value?: unknown }; range?: number; contour?: { curve?: Array<{ x?: number; y?: number }> } | null;
      gradient?: { colorStops?: Array<{ color?: unknown; location?: number }> }; blendMode?: string; source?: string;
    } | undefined,
    kind: 'outerGlow' | 'innerGlow',
  ): void => {
    if (!g || g.enabled === false) return;
    if (uv(g.size) <= 0 && g.opacity === undefined) return;
    // stop locations come 0..1 from effect gradients (Grdn colorStops) — unlike
    // gradientOverlay's, which are 0..4096
    const stops = (g.gradient?.colorStops ?? [])
      .map(s => ({ pos: clamp(uv(s.location), 0, 1), color: rgb(s.color) }))
      .sort((a, b) => a.pos - b.pos);
    out[kind] = {
      size: clamp(uv(g.size), 0, 500),
      color: rgb(g.color),
      opacity: g.opacity ?? 1,
      technique: g.technique === 'precise' ? 'precise' : 'softer',
      spread: clamp(uv(g.choke?.value) / 100, 0, 1),
      range: clamp(g.range ?? 0.5, 0.01, 1),
      contour: curveOf(g.contour),
      gradient: stops.length >= 2 ? { stops } : undefined,
      blend: g.blendMode === 'normal' ? 'normal' : 'screen',
      ...(kind === 'innerGlow' ? { source: g.source === 'center' ? 'center' as const : 'edge' as const } : {}),
    };
  };
  glowOf(e.outerGlow as never, 'outerGlow');
  glowOf(e.innerGlow as never, 'innerGlow');
  const go = first<{ enabled?: boolean; angle?: number; opacity?: number; gradient?: { colorStops?: Array<{ color?: unknown; location?: number }>; opacityStops?: Array<{ opacity?: number; location?: unknown }> } }>(e.gradientOverlay);
  if (go && go.enabled !== false && (go.gradient?.colorStops?.length ?? 0) >= 2) {
    const stops: Array<{ pos: number; color: [number, number, number]; a?: number }> = go.gradient!.colorStops!
      .map((s) => ({ pos: clamp(uv(s.location), 0, 1), color: rgb(s.color) }))
      .sort((a, b) => a.pos - b.pos);
    // v11: the gradient's opacityStops ride the same locations — a color
    // stop's `a` samples the opacity ramp there (PS renders per-pixel alpha
    // along the whole ramp; the per-stop samples reconstruct it exactly for
    // linear opacity ramps, which is what every real file carries)
    const opStops = (go.gradient!.opacityStops ?? [])
      .map((s) => ({ pos: clamp(uv(s.location), 0, 1), a: clamp(s.opacity ?? 1, 0, 1) }))
      .sort((a, b) => a.pos - b.pos);
    if (opStops.length >= 1 && opStops.some((o) => o.a < 1)) {
      for (const st of stops) st.a = opacityAt(opStops, st.pos);
    }
    out.gradientOverlay = { angle: Math.round(go.angle ?? 0), stops, opacity: go.opacity ?? 1 };
  }
  const sat = e.satin as {
    enabled?: boolean; color?: unknown; opacity?: number; angle?: number; distance?: unknown; size?: unknown;
    invert?: boolean; blendMode?: string; contour?: { curve?: Array<{ x?: number; y?: number }> } | null;
  } | undefined;
  if (sat && sat.enabled !== false && sat.color) {
    out.satin = {
      color: rgb(sat.color), opacity: sat.opacity ?? 1, angle: Math.round(sat.angle ?? 0),
      distance: clamp(uv(sat.distance), 0, 5000), blur: clamp(uv(sat.size), 0, 5000),
      contour: curveOf(sat.contour),
      invert: sat.invert || undefined,
      blend: sat.blendMode === 'screen' ? 'screen' : sat.blendMode === 'normal' ? 'normal' : 'multiply',
    };
  }
  const bev = e.bevel as {
    enabled?: boolean; size?: unknown; angle?: number; strength?: number; style?: string;
    highlightColor?: unknown; shadowColor?: unknown; highlightOpacity?: number; shadowOpacity?: number;
    highlightBlendMode?: string; shadowBlendMode?: string;
    altitude?: number; technique?: string; direction?: string; soften?: unknown;
    contour?: { curve?: Array<{ x?: number; y?: number }> } | null;
    range?: number;
    useShape?: boolean;
  } | undefined;
  if (bev && bev.enabled !== false) {
    // ag-psd merges both curve locations into bevel.contour: useShape=true
    // marks the Contour element (height profile); otherwise the curve is the
    // Shading section's gloss contour
    const curve = curveOf(bev.contour);
    const hiBlend = (BLEND_MAP[(bev.highlightBlendMode ?? 'screen') as CompoBlend] ?? 'screen') as CompoBlend;
    const shBlend = (BLEND_MAP[(bev.shadowBlendMode ?? 'multiply') as CompoBlend] ?? 'multiply') as CompoBlend;
    out.bevelEmboss = {
      style: bev.style === 'outer bevel' ? 'outer'
        : bev.style === 'pillow emboss' ? 'pillow'
        : bev.style === 'stroke emboss' ? 'stroke'
        : bev.style === 'emboss' ? 'emboss' : 'inner',
      size: clamp(uv(bev.size), 0, 500),
      depth: clamp((bev.strength ?? 0.5) * 100, 0, 1000), // ag-psd strength is a FRACTION (1 = 100%)
      angle: Math.round(bev.angle ?? 90),
      altitude: Math.max(0, Math.min(90, bev.altitude ?? 30)),
      technique: bev.technique === 'chisel hard' ? 'chiselHard' : bev.technique === 'chisel soft' ? 'chiselSoft' : 'smooth',
      direction: bev.direction === 'down' ? 'down' : 'up',
      soften: clamp(uv(bev.soften), 0, 100),
      contour: bev.useShape ? curve : undefined,
      ...(bev.useShape && bev.range !== undefined && bev.range !== 0.5 ? { contourRange: Math.max(0.01, Math.min(1, bev.range)) } : {}),
      glossContour: bev.useShape ? undefined : curve,
      highlightColor: rgb(bev.highlightColor),
      shadowColor: rgb(bev.shadowColor),
      opacity: Math.max(bev.highlightOpacity ?? 1, bev.shadowOpacity ?? 1),
      ...(hiBlend !== 'screen' ? { highlightBlend: hiBlend } : {}),
      ...(shBlend !== 'multiply' ? { shadowBlend: shBlend } : {}),
      ...(bev.highlightOpacity !== undefined ? { highlightOpacity: bev.highlightOpacity } : {}),
      ...(bev.shadowOpacity !== undefined ? { shadowOpacity: bev.shadowOpacity } : {}),
    };
  }
  // patternOverlay is mapped separately by attachPatternOverlay (needs pattern pixels)
  return Object.keys(out).length ? out : undefined;
}

export function parsePsd(buffer: ArrayBuffer | Uint8Array): Psd {
  return readPsd(buffer, {
    skipLayerImageData: false,
    skipThumbnail: true,
    // we compose layers ourselves — the embedded composite would be one
    // more full-size canvas in memory, which is what tips huge files over
    skipCompositeImageData: true,
    // smart-object originals ride linkedFiles.data — the import stages them
    skipLinkedFilesData: false,
  });
}

/** Flattened composite read (oracle side + no-layer-section files): skip
 *  every layer's pixels and keep the flattened composite — one canvas
 *  instead of dozens. */
export function parsePsdFlattened(buffer: ArrayBuffer | Uint8Array): Psd {
  return readPsd(buffer, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
}

/** ag-psd hard-rejects CMYK/Multichannel/Lab at the header via its exported
 *  allowlist, but its channel decode + cmyk/lab→rgb conversion actually
 *  handle them (verified on the photocraft-corpus CMYK/Lab files). Widen the
 *  list once at module load — the conversion is naive vs Photoshop's profile
 *  pipeline, which the oracle gate measures separately. */
for (const mode of [4, 7, 9] as const) {
  if (!(agColorModes as number[]).includes(mode)) (agColorModes as number[]).push(mode);
}

/** ag-psd's enum decoder looks the code up in the wrong variable (`value`,
 *  the dotted suffix, instead of `val`), so every historical 4-char code falls
 *  back to the enum's DEFAULT — gradient maps then always report "perceptual"
 *  no matter what the file stores ("Gcls"/"Perc"/"Lnr "/"Smoo"). Patch the one
 *  enum we consume; the rest of ag-psd is unaffected. */
{
  const table = agGradientMethod as unknown as { decode: (v: string) => string };
  const orig = table.decode.bind(table);
  const codes: Record<string, string> = { Gcls: 'classic', Perc: 'perceptual', 'Lnr ': 'linear', Smoo: 'smooth' };
  table.decode = (v: string) => codes[v] ?? orig(v);
}

/**
 * Photoshop's text-raster alpha → effective coverage curve, measured on the
 * oracle corpus (all antialias modes share it; the stored alpha is a coarse
 * ~16-level grid and the composite applies this non-linear mapping). Without
 * the remap, every AA edge pixel lands 23-40/255 off (51 corpus files).
 */
/** the smart-object originals worth staging verbatim (loader IMAGE_EXTS
 *  raster formats) — the dataUrl carries the file's own mime */
// dual-target: the editor's import worker bundles this module — no `process` in browsers
const PO_DEBUG = typeof process !== 'undefined' && !!process.env.COMPO_PO_DEBUG;
const SMART_ORIGINAL_MIME: Record<string, string> = {
  png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', webp: 'image/webp',
};

const TEXT_COVERAGE: Array<[number, number]> = [
  [0, 0], [16, 0.039], [32, 0.082], [48, 0.125], [64, 0.169], [80, 0.216],
  [96, 0.263], [112, 0.310], [128, 0.361], [144, 0.414], [160, 0.473],
  [176, 0.531], [192, 0.598], [208, 0.673], [224, 0.757], [240, 0.861], [255, 1],
];
export function remapTextCoverage(canvas: { width: number; height: number; getContext: (id: '2d') => CanvasRenderingContext2D | null }): void {
  const ctx = canvas.getContext('2d')!;
  const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
  const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    if (d[i + 3] === 0 || d[i + 3] === 255) continue;
    const a = d[i + 3];
    let j = 1;
    while (j < TEXT_COVERAGE.length - 1 && TEXT_COVERAGE[j][0] < a) j++;
    const [a0, f0] = TEXT_COVERAGE[j - 1];
    const [a1, f1] = TEXT_COVERAGE[j];
    const t = (a - a0) / Math.max(1, a1 - a0);
    d[i + 3] = Math.round((f0 + (f1 - f0) * t) * 255);
  }
  ctx.putImageData(img, 0, 0);
}

/** Coverage remap gate: styled text (any ENABLED layer effect) composites
 *  through Photoshop's layer-style pipeline, where the stored grid alpha
 *  already matches the composite — the curve applies to unstyled text only
 *  (styled real file measured: identity beats the curve by 0.5 mean). */
export function remapTextCoverageForLayer(
  layer: { text?: unknown; effects?: unknown; blendMode?: string; opacity?: number },
  canvas: { width: number; height: number; getContext: (id: '2d') => CanvasRenderingContext2D | null },
): void {
  if ((layer as { text?: unknown }).text === undefined) return;
  const e = (layer as { effects?: Record<string, unknown> }).effects;
  if (e) {
    const enabled = Object.values(e).some(v =>
      Array.isArray(v) ? v.some(x => x && (x as { enabled?: boolean }).enabled !== false)
        : v != null && (v as { enabled?: boolean }).enabled !== false);
    if (enabled) return;
  }
  // Non-normal blend or partial opacity uses exact gamma-1.45 blending in the
  // compositor (`blendTextGamma`), so skip the 1D alpha-remap approximation.
  const mode = layer.blendMode ?? 'normal';
  const op = layer.opacity ?? 1;
  if (mode !== 'normal' || op < 1) return;
  remapTextCoverage(canvas);
}

/** Maps PSD `blendingRanges` onto compo's `layer.blendIf` when non-default. */
function mapBlendingRanges(child: PsdLayer): Layer['blendIf'] | undefined {
  const br = (child as {
    blendingRanges?: {
      compositeGrayBlendSource?: number[];
      compositeGraphBlendDestinationRange?: number[];
      ranges?: Array<{ sourceRange?: number[]; destRange?: number[] }>;
    };
  }).blendingRanges;
  if (!br) return undefined;
  const isDefault = (r?: number[]): boolean =>
    !r || r.length < 4 || (r[0] === 0 && r[1] === 0 && r[2] === 255 && r[3] === 255);
  const toRange = (r?: number[]): { black?: number; white?: number; feather?: number } | undefined => {
    if (isDefault(r)) return undefined;
    const b0 = Math.min(250, Math.max(0, Math.round(r![0])));
    const b1 = Math.min(255, Math.max(b0, Math.round(r![1])));
    const w1 = Math.min(255, Math.max(5, Math.round(r![3])));
    const w0 = Math.min(w1, Math.max(0, Math.round(r![2])));
    const feather = Math.max(b1 - b0, w1 - w0);
    const out: { black?: number; white?: number; feather?: number } = {};
    if (b0 > 0) out.black = b0;
    if (w1 < 255) out.white = w1;
    if (feather > 0) out.feather = Math.min(255, feather);
    return Object.keys(out).length ? out : undefined;
  };
  const gThis = toRange(br.compositeGrayBlendSource);
  const gUnder = toRange(br.compositeGraphBlendDestinationRange);
  if (gThis || gUnder) {
    return { ...(gThis ? { this: gThis } : {}), ...(gUnder ? { under: gUnder } : {}) };
  }
  const chNames = ['red', 'green', 'blue'] as const;
  for (let i = 0; i < 3; i++) {
    const cr = br.ranges?.[i];
    if (!cr) continue;
    const cThis = toRange(cr.sourceRange);
    const cUnder = toRange(cr.destRange);
    if (cThis || cUnder) {
      return { channel: chNames[i], ...(cThis ? { this: cThis } : {}), ...(cUnder ? { under: cUnder } : {}) };
    }
  }
  return undefined;
}

/** Maps an ag-psd adjustment (levl/curv/hue2/… descriptors) onto the compo
 *  adjustment kinds, or null with a note when there is no equivalent.
 *  Units come from ag-psd's own readers: levels gamma is /100, color balance
 *  is −100..100 ints, gradient-map stop locations are already 0..1. */
/** Raw ag-psd adjustment record → compo Adjustment. Exported for the PSD
 *  oracle's ink-space bakes, which need the mapped kind before conversion. */
export function mapPsdAdjustment(adj: PsdAdjustment, name: string, notes: string[], grayDoc = false): Adjustment | null {
  const rgbOf = (c: { r?: number; g?: number; b?: number; k?: number } | undefined): [number, number, number] | null =>
    c && c.r !== undefined && c.g !== undefined && c.b !== undefined
      ? [Math.round(c.r), Math.round(c.g), Math.round(c.b)]
      : c && c.k !== undefined // gray documents: gradient stops come as 'Gry ', stored inverted (255-k)
        ? [Math.round(255 - c.k), Math.round(255 - c.k), Math.round(255 - c.k)]
        : null;
  switch (adj.type) {
    case 'levels': {
      // grayscale documents carry their single channel record in the RED slot
      const ch = grayDoc && adj.red ? adj.red : adj.rgb;
      if (!ch) return null;
      const result: Adjustment = {
        type: 'levels',
        inBlack: Math.max(0, Math.min(254, ch.shadowInput)),
        inWhite: Math.max(ch.shadowInput + 1, Math.min(255, ch.highlightInput)),
        gamma: Math.max(0.01, Math.min(10, ch.midtoneInput || 1)),
        outBlack: Math.max(0, Math.min(255, ch.shadowOutput)),
        outWhite: Math.max(0, Math.min(255, ch.highlightOutput)),
      };
      if (!grayDoc && (adj.red || adj.green || adj.blue)) notes.push(`调整层 "${name}"：色阶的逐通道设置未导入（仅 RGB 主通道）`);
      return result;
    }
    case 'curves': {
      const norm = (ch: Array<{ input: number; output: number }> | undefined) => {
        if (!ch || ch.length < 2) return undefined;
        const points = [...ch]
          .sort((a, b) => a.input - b.input)
          .map((p) => ({ x: Math.max(0, Math.min(255, p.input)), y: Math.max(0, Math.min(255, p.output)) }));
        const deduped = points.filter((p, i) => i === 0 || p.x !== points[i - 1].x);
        return deduped.length >= 2 ? deduped.slice(0, 32) : undefined;
      };
      const ch = grayDoc && adj.red ? adj.red : adj.rgb;
      // per-channel curves (PS stores them alongside the composite one)
      const channels = grayDoc ? undefined : {
        red: norm(adj.red), green: norm(adj.green), blue: norm(adj.blue),
      };
      const hasChannels = !!(channels && (channels.red || channels.green || channels.blue));
      const master = norm(ch);
      if (!master && !hasChannels) return null;
      const identity = [{ x: 0, y: 0 }, { x: 255, y: 255 }];
      return {
        type: 'curves',
        points: master ?? identity,
        channels: hasChannels ? channels : undefined,
      };
    }
    case 'exposure': {
      const offset = (adj as { offset?: number }).offset;
      const gamma = (adj as { gamma?: number }).gamma;
      return {
        type: 'exposure',
        exposure: Math.max(-10, Math.min(10, adj.exposure ?? 0)),
        offset: offset ? Math.max(-0.5, Math.min(0.5, offset)) : undefined,
        gamma: gamma && gamma !== 1 ? Math.max(0.1, Math.min(9.99, gamma)) : undefined,
      };
    }
    case 'invert':
      return { type: 'invert' };
    case 'hue/saturation': {
      const m = adj.master;
      if (!m) return null;
      // colorize mode: Photoshop parks the flag in master.a (=256) and the
      // params in b/c/d — hue stored in the -180..180 convention (>180 wraps
      // negative), H/S/L fields left at zero (verified against the corpus
      // generator's Clrz/H/Strt/Lght values)
      if (m.a === 256) {
        // the colorize kernel reads negative hue as +360 (absolute 0..360)
        return {
          type: 'hue-saturation',
          hue: Math.max(-180, Math.min(180, m.b)),
          saturation: Math.max(-100, Math.min(100, m.c)),
          lightness: Math.max(-100, Math.min(100, m.d)),
          colorize: true,
        };
      }
      if (adj.reds || adj.yellows || adj.greens || adj.cyans || adj.blues || adj.magentas) {
        notes.push(`调整层 "${name}"：色相/饱和度的按色相范围设置未导入（仅主通道）`);
      }
      return {
        type: 'hue-saturation',
        hue: Math.max(-180, Math.min(180, m.hue)),
        saturation: Math.max(-100, Math.min(100, m.saturation)),
        lightness: Math.max(-100, Math.min(100, m.lightness)),
      };
    }
    case 'color balance': {
      const band = (v: { cyanRed: number; magentaGreen: number; yellowBlue: number } | undefined): [number, number, number] =>
        [v?.cyanRed ?? 0, v?.magentaGreen ?? 0, v?.yellowBlue ?? 0];
      return {
        type: 'color-balance',
        shadow: band(adj.shadows),
        mid: band(adj.midtones),
        highlight: band(adj.highlights),
        preserveLuminosity: adj.preserveLuminosity,
      };
    }
    case 'black & white': {
      // PS's six hue-band weights import verbatim (the 6-band kernel); the
      // legacy 3-weight form stays for hand-made compo layers
      const tint = adj.useTint ? (adj as { tintColor?: { r?: number; g?: number; b?: number } }).tintColor : undefined;
      return {
        type: 'black-white',
        red: (adj.reds ?? 40) / 100, green: (adj.greens ?? 60) / 100, blue: (adj.blues ?? 20) / 100,
        reds: adj.reds, yellows: adj.yellows, greens: adj.greens,
        cyans: adj.cyans, blues: adj.blues, magentas: adj.magentas,
        tintColor: tint && tint.r !== undefined ? [Math.round(tint.r), Math.round(tint.g ?? 0), Math.round(tint.b ?? 0)] : undefined,
      };
    }
    case 'selective color': {
      // nine ranges, each with cyan/magenta/yellow/black percentages
      const band = (v: unknown): [number, number, number, number] => {
        const k = v as { c?: number; m?: number; y?: number; k?: number } | undefined;
        return [k?.c ?? 0, k?.m ?? 0, k?.y ?? 0, k?.k ?? 0];
      };
      const a = adj as unknown as Record<string, unknown>;
      return {
        type: 'selective-color',
        relative: (a.mode as string | undefined) !== 'absolute',
        ranges: {
          reds: band(a.reds), yellows: band(a.yellows), greens: band(a.greens),
          cyans: band(a.cyans), blues: band(a.blues), magentas: band(a.magentas),
          whites: band(a.whites), neutrals: band(a.neutrals), blacks: band(a.blacks),
        },
      };
    }
    case 'threshold':
      return { type: 'threshold', level: Math.max(1, Math.min(255, Math.round(adj.level ?? 128))) };
    case 'posterize':
      return { type: 'posterize', levels: Math.max(2, Math.min(255, Math.round(adj.levels ?? 4))) };
    case 'channel mixer': {
      const row = (r: { red?: number; green?: number; blue?: number; constant?: number } | undefined) =>
        r ? { red: r.red ?? 0, green: r.green ?? 0, blue: r.blue ?? 0, const: r.constant ?? 0 } : undefined;
      return {
        type: 'channel-mixer',
        monochrome: adj.monochrome || undefined,
        red: row(adj.red), green: row(adj.green), blue: row(adj.blue), gray: row(adj.gray),
      };
    }
    case 'photo filter': {
      // ag-psd gives the filter colour in the document's own model: RGB for
      // RGB documents, Lab for others. The Lab descriptor stores L in 1/100
      // units and a/b in 1/100 units too, but the reader divides a/b by 12700
      // (not 10000) — so the a*/b* pair is recovered by multiplying by 127,
      // NOT by the usual (a - 0.5) * 255 neutral-centred mapping. Verified
      // against the raw descriptor bytes of a Warm Filter (75) layer:
      // L=6719 a=3314 b=7279 -> L*=67.19 a*=33.14 b*=72.79.
      const c = (adj as { color?: { r?: number; g?: number; b?: number; l?: number; a?: number } & { b?: number } }).color;
      let rgb: [number, number, number] | null = null;
      if (c && c.r !== undefined && c.g !== undefined && c.b !== undefined) rgb = [Math.round(c.r), Math.round(c.g), Math.round(c.b)];
      else if (c && c.l !== undefined && c.a !== undefined && c.b !== undefined) {
        const [r2, g2, b2] = labD50ToSrgb(c.l * 100, c.a * 127, c.b * 127);
        rgb = [Math.round(r2 * 255), Math.round(g2 * 255), Math.round(b2 * 255)];
      }
      if (!rgb) return null;
      // density is stored 0..1 (the UI's 0..100 %)
      const density = adj.density ?? 0.25;
      return {
        type: 'photo-filter',
        color: rgb,
        density: Math.max(0, Math.min(100, density <= 1 ? density * 100 : density)),
        preserveLuminosity: adj.preserveLuminosity,
      };
    }
    case 'vibrance':
      return {
        type: 'vibrance',
        vibrance: Math.max(-100, Math.min(100, adj.vibrance ?? 0)),
        saturation: adj.saturation ? Math.max(-100, Math.min(100, adj.saturation)) : undefined,
      };
    case 'brightness/contrast':
      return {
        type: 'brightness-contrast',
        brightness: Math.max(-255, Math.min(255, Math.round(adj.brightness ?? 0))),
        contrast: Math.max(-100, Math.min(100, Math.round(adj.contrast ?? 0))),
        legacy: ((adj as { useLegacy?: boolean }).useLegacy) || undefined,
      };
    case 'gradient map': {
      if (adj.gradientType === 'noise') {
        notes.push(`调整层 "${name}"：杂色渐变映射未导入（仅实色渐变）`);
        return null;
      }
      const stops = (adj.colorStops ?? [])
        .map((s) => ({ pos: Math.max(0, Math.min(1, s.location)), color: rgbOf(s.color as { r?: number; g?: number; b?: number; k?: number }) }))
        .filter((s): s is { pos: number; color: [number, number, number] } => s.color !== null)
        .sort((a, b) => a.pos - b.pos)
        .filter((s, i, arr) => i === 0 || s.pos !== arr[i - 1].pos);
      if (stops.length < 2) return null;
      // interpolation: Photoshop stores midpoints per stop and a smoothness
      // 0..1 (its gradient editor's default is 100% = fully splined)
      const midpoints = (adj.colorStops ?? [])
        .slice()
        .sort((a, b) => (a.location ?? 0) - (b.location ?? 0))
        .slice(0, -1)
        .map((s) => clamp01((s.midpoint ?? 0.5)));
      const smoothness = adj.smoothness === undefined ? 0 : clamp01(adj.smoothness);
      const method = (adj.method as 'classic' | 'perceptual' | 'linear' | 'smooth' | undefined) ?? 'classic';
      const interpolation = smoothness > 0 || method !== 'classic' || midpoints.some((m) => Math.abs(m - 0.5) > 1e-3)
        ? { midpoints, smoothness, method }
        : undefined;
      return { type: 'gradient-map', stops, reversed: adj.reverse || undefined, ...interpolation };
    }
    default:
      return null; // caller notes the unmapped type
  }
}

const clamp01 = (v: number): number => Math.max(0, Math.min(1, v));

/** Flattens an ag-psd tree into compo layers (bottom-to-top flat array with
 *  parentId links). psd layer pixels are canvas-sized with offsets — the
 *  offset becomes the compo transform. */

/** A minimal in-memory canvas for parsePsb's pixel assembly — ag-psd's own
 *  canvas hook lives in a different module instance under the CJS/ESM duality
 *  and cannot be relied on here. Supports exactly what psb.ts uses. */
const shimCanvas = (w: number, h: number): unknown => {
  let data: Uint8ClampedArray | null = null;
  const size = (): number => w * h * 4;
  return {
    width: w,
    height: h,
    getContext: (): unknown => ({
      createImageData: (cw: number, ch: number): { data: Uint8ClampedArray; width: number; height: number } =>
        ({ data: new Uint8ClampedArray(cw * ch * 4), width: cw, height: ch }),
      putImageData: (img: { data: Uint8ClampedArray; width: number; height: number }): void => {
        if (!data || data.length !== size()) data = new Uint8ClampedArray(size());
        data.set(img.data.subarray(0, size()));
      },
      getImageData: (x: number, y: number, gw: number, gh: number): { data: Uint8ClampedArray; width: number; height: number } => {
        const out = new Uint8ClampedArray(gw * gh * 4);
        for (let row = 0; row < gh; row++) {
          const sy = y + row;
          if (sy < 0 || sy >= h) continue;
          for (let col = 0; col < gw * 4; col++) {
            const sx = x + ((col / 4) | 0);
            if (sx < 0 || sx >= w) continue;
            out[row * gw * 4 + col] = (data ?? new Uint8ClampedArray(size()))[(sy * w + sx) * 4 + (col % 4)];
          }
        }
        return { data: out, width: gw, height: gh };
      },
    }),
  };
};

/**
 * Smart-filter masks. Photoshop stores the layer's channel data ALREADY
 * FILTERED and keeps the original pixels inside the embedded linked file
 * (ag-psd exposes it when skipLinkedFilesData=false); the filter mask lives
 * in a file-level 'FEid' block keyed by the smart object's GUID. The stored
 * render = original + (filtered − original)·mask (measured against the
 * corpus to 1/255). Photoshop writes an EMPTY extra when a mask was never
 * painted — and, on at least one corpus file, when it was (a serialization
 * quirk we cannot recover from; the file-level scan is authoritative).
 * Needs createCanvas on the Psd document (initializeCanvas was called).
 */
function applySmartFilterMasks(psd: Psd, raw: Uint8Array | undefined): void {
  if (!raw || !(psd as { linkedFiles?: unknown }).linkedFiles) return;
  const anyPsd = psd as unknown as {
    width: number; height: number;
    linkedFiles?: Array<{ type?: string; data?: Uint8Array }>;
    children?: unknown[];
  };
  let masks: FilterEffectMask[] | null = null;
  const originalOf = (guid: string): { width: number; height: number; getContext: () => { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } } } | null => {
    if (!masks) masks = readFilterEffectMasks(raw);
    if (!masks.length) return null;
    const hit = masks.find(m => m.uuid === guid);
    if (!hit) return null;
    // the original: the embedded smart-object file (8BPB = PSB); with one
    // linked file per masked object the pairing is unambiguous
    const linked = anyPsd.linkedFiles?.find(f => f.type === '8BPB' && f.data);
    if (!linked) return null;
    try {
      // our own PSB reader: ag-psd's canvas building is off under the
      // RAW_IMAGE_DATA mode the Lab pipeline enables globally
      const inner = parsePsb(linked.data as Uint8Array, shimCanvas as never) as unknown as { children?: Array<{ canvas?: unknown }> };
      const leaf = (inner.children ?? []).find(l => l.canvas);
      return (leaf?.canvas as ReturnType<typeof originalOf>) ?? null;
    } catch { return null; }
  };
  const walk = (kids: unknown[]): void => {
    for (const l of kids as Array<Record<string, unknown>>) {
      if (Array.isArray(l.children)) { walk(l.children); continue; }
      const placed = l.placedLayer as { placed?: string; filter?: { maskEnabled?: boolean } } | undefined;
      if (!placed?.filter?.maskEnabled || !placed.placed) continue;
      const canvas = l.canvas as HTMLCanvasElement | undefined;
      if (!canvas) continue;
      const original = originalOf(placed.placed);
      if (!original) continue;
      let mask: FilterEffectMask | null = null;
      if (!masks) masks = readFilterEffectMasks(raw);
      mask = (masks ?? []).find(m => m.uuid === placed.placed) ?? null;
      if (!mask) continue;
      const ctx = canvas.getContext('2d') as CanvasRenderingContext2D;
      const img = ctx.getImageData(0, 0, canvas.width, canvas.height);
      const oimg = original.getContext().getImageData(0, 0, original.width, original.height);
      const d = img.data, o = oimg.data;
      const ow = original.width, oh = original.height;
      for (let y = 0; y < canvas.height; y++) {
        const my = y - mask.top;
        // the smart object's content may differ in size from the layer rect
        // (its own bounds + the placed transform) — nearest-sample into place
        const sy = y < oh ? y : -1;
        for (let x = 0; x < canvas.width; x++) {
          const i = (y * canvas.width + x) * 4;
          const mx = x - mask.left;
          const m = mx >= 0 && my >= 0 && mx < mask.width && my < mask.height ? mask.plane[my * mask.width + mx] / 255 : 1;
          if (m >= 1) continue;
          if (sy < 0 || x >= ow) continue; // outside the smart object's own bounds
          const j = (sy * ow + x) * 4;
          const la = d[i + 3] / 255, oa = o[j + 3] / 255;
          const ma = la * m + oa * (1 - m);
          if (ma <= 0) { d[i + 3] = 0; continue; }
          for (let c = 0; c < 3; c++) {
            d[i + c] = (d[i + c] * la * m + o[j + c] * oa * (1 - m)) / ma;
          }
          d[i + 3] = ma * 255;
        }
      }
      ctx.putImageData(img, 0, 0);
    }
  };
  walk((anyPsd.children ?? []) as unknown[]);
}

export async function convertPsd(
  psd: Psd,
  fileName: string,
  rasterOf: (layer: PsdLayer) => ConvertedRaster | null,
  shapeRasterOf?: (shape: LayerShape, width: number, height: number) => string,
  maskOf?: (layer: PsdLayer) => string | null,
  assetOf?: (rgba: Uint8ClampedArray, w: number, h: number) => string | null,
  /** the file's own bytes: needed to decode smart-filter masks ('FEid'),
   *  which live at the file level outside every layer record */
  raw?: Uint8Array,
  /** encodes a spot channel's normalized plane as an opaque gray PNG
   *  data URL (caller-provided so psd.ts stays dual-target: Node uses
   *  @napi-rs/canvas, the worker uses OffscreenCanvas); absent -> spot
   *  channels are counted in the report but not staged */
  spotGrayOf?: (plane: Float32Array, w: number, h: number) => string | null,
): Promise<{
  manifest: Manifest;
  /** `dataUrl`/`maskDataUrl` carry the final PNG (Node path); the editor
   *  worker swaps them for `pngKey`/`maskKey` — ids into its streamed asset
   *  messages (PNG bytes + transferred ImageBitmap). */
  layerAssets: Array<{ id: string; dataUrl?: string; maskDataUrl?: string; pngKey?: string; maskKey?: string }>;
  /** the PSD/TIFF extra channels (spot inks): one gray PNG data URL per
   *  channel, written by the caller to manifest.spotChannels[i].file */
  spotAssets: Array<{ name: string; dataUrl: string }>;
  report: ConversionReport;
}> {
  const report: ConversionReport = { file: fileName, layersCreated: 0, groupsCreated: 0, masksImported: 0, notes: [] };
  applySmartFilterMasks(psd, raw);
  const layerAssets: Array<{ id: string; dataUrl?: string; maskDataUrl?: string }> = [];
  // spot channels: the composite's extra planes (after RGB + optional
  // transparency), named by the file's alphaChannelNames in id order. v1
  // preserves them as gray assets + manifest metadata - the composite does
  // not paint spot inks yet.
  const spotAssets: Array<{ name: string; dataUrl: string }> = [];
  {
    const extras: string[] = (psd as { imageResources?: { alphaChannelNames?: string[] } }).imageResources?.alphaChannelNames ?? [];
    if (extras.length > 0 && raw && spotGrayOf && (psd.channels ?? 0) >= 3 + extras.length) {
      try {
        const planes = readPsdPlanes(raw);
        // the extras are the LAST planes (any transparency plane sits at 3)
        const start = planes.composite.length - extras.length;
        if (start >= 3) {
          for (let i = 0; i < extras.length; i++) {
            const plane = planes.composite[start + i];
            if (!plane) continue;
            const dataUrl = spotGrayOf(plane, planes.width, planes.height);
            if (!dataUrl) continue;
            spotAssets.push({ name: extras[i], dataUrl });
          }
          if (spotAssets.length > 0) {
            report.notes.push('专色通道 ' + spotAssets.length + ' 个已保留（' + spotAssets.map((x) => x.name).join('、') + '）；v1 暂不参与合成');
          }
        }
      } catch (e) {
        report.notes.push('专色通道读取失败：' + (e instanceof Error ? e.message : String(e)));
      }
    }
  }
  const layers: Layer[] = [];
  let counter = 0;
  let yieldCounter = 0;
  const droppedEffects = { count: 0 };
  // PS clipping resolves on the flattened stack: a clipped layer attaches to
  // the nearest non-clipped pixel layer below it, THROUGH pass-through group
  // boundaries (component groups whose children are all clipped base on the
  // layer below the group — skipping them paints the whole canvas). One
  // shared cell across the walk reproduces that. Adjustments never serve as
  // bases (Compositor spec).
  const clipScope = { base: null as string | null };
  const noteClip = (child: PsdLayer, id: string, scope: { base: string | null }, canBeBase = true): void => {
    const layer = layers[layers.length - 1];
    if (!layer || layer.id !== id) return;
    if (child.clipping) {
      if (scope.base) {
        layer.clipTo = scope.base;
        // PSD clips fold the child into the base's source (the child's ink
        // replaces the base color inside the base's own alpha) — the plain
        // alpha multiply dilutes the ink where the base carries
        // under-effects; the render folds only the plain-image shape
        layer.clipFold = true;
      } else {
        report.notes.push(`图层 "${child.name}" 的剪贴蒙版基底不支持，已忽略`);
      }
    } else {
      scope.base = canBeBase ? id : null;
    }
  };

  // fill layers keep their real clipping in the LAYER mask (raster), not in
  // the vector mask — PS writes a full-canvas vector mask for "reveal all",
  // which attachVectorMask now treats as a no-op. Without this the fill
  // painted its whole bounds (a 40%-black plate covered the card grid).
  // ag-psd can hand us a mask that is not really a mask:
  //  - the canvas is fully transparent (its data channel was never decoded)
  //  - it is a FOLDER mask that is UNIFORM and disagrees with the record's
  //    `defaultColor` (this writer: defaultColor 255 "reveal all", pixels 0).
  //    Believing those pixels hid the whole card grid. A regular LAYER mask
  //    is a different story: a uniform black mask is how PS hides a layer
  //    outright, and this file uses exactly that.
  const maskIsUndecoded = (child: PsdLayer, isGroup: boolean): boolean => {
    const m = (child as { mask?: { defaultColor?: number; canvas?: { width: number; height: number; getContext?: (t: string) => unknown } } }).mask;
    const cv = m?.canvas;
    if (!cv || typeof cv.getContext !== 'function') return false;
    try {
      const ctx = cv.getContext('2d') as { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } };
      const d = ctx.getImageData(0, 0, cv.width, cv.height).data;
      let first = -1;
      let uniform = true;
      let opaque = false;
      for (let i = 0; i < d.length; i += 4) {
        if (d[i + 3] > 0) opaque = true;
        if (first < 0) first = d[i];
        else if (d[i] !== first) uniform = false;
      }
      if (!opaque) return true;
      return isGroup && uniform && m?.defaultColor !== undefined && first !== m.defaultColor;
    } catch {
      return false;
    }
  };

  /** Manifest mask for a layer whose mask PNG exists: unlinked placement when
   *  the mask has a rect of its own (it is not always the layer's bounds — a
   *  glow layer's mask can be a thin canvas-wide band), else linked. */
  const maskFieldFor = (child: PsdLayer, id: string): NonNullable<Layer['mask']> => {
    const m = (child as { mask?: { left?: number; top?: number; right?: number; bottom?: number } }).mask;
    const mw = (m?.right ?? 0) - (m?.left ?? 0);
    const mh = (m?.bottom ?? 0) - (m?.top ?? 0);
    return m && mw > 0 && mh > 0
      ? { file: `images/${id}.mask.png`, enabled: true, linked: true, maskLinked: false, maskPlacement: { x: m.left ?? 0, y: m.top ?? 0, width: mw, height: mh } }
      : { file: `images/${id}.mask.png`, enabled: true, linked: true };
  };

  /** Bakes the mask into a `w×h` grayscale asset with the mask pasted at
   *  (dx,dy) and the UNCOVERED surround in PS's defaultColor — the colour
   *  that applies OUTSIDE the mask's own rect (255 reveals there, 0 hides;
   *  a compositor that treats the surround as transparent kills everything
   *  outside the mask rect — this file's smart object loses a whole band
   *  that way). Null when the pixels can't be read or encoded; the caller
   *  falls back to the placement form. */
  const bakedMaskDataUrl = (child: PsdLayer, w: number, h: number, dx: number, dy: number): string | null => {
    const m = (child as { mask?: { canvas?: { width: number; height: number; getContext?: (t: string) => unknown }; defaultColor?: number } }).mask;
    const cv = m?.canvas;
    if (!cv || typeof cv.getContext !== 'function' || !assetOf) return null;
    try {
      const mctx = cv.getContext('2d') as { getImageData: (x: number, y: number, w: number, h: number) => { data: Uint8ClampedArray } };
      const mw = cv.width, mh = cv.height;
      const src = mctx.getImageData(0, 0, mw, mh).data;
      const fill = m.defaultColor ?? 255;
      const out = new Uint8ClampedArray(w * h * 4);
      for (let p = 0; p < w * h; p++) {
        out[p * 4] = out[p * 4 + 1] = out[p * 4 + 2] = fill;
        out[p * 4 + 3] = 255;
      }
      const x0 = Math.max(0, dx), y0 = Math.max(0, dy);
      const x1 = Math.min(w, dx + mw), y1 = Math.min(h, dy + mh);
      for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) {
        const s = ((y - dy) * mw + (x - dx)) * 4;
        const t = (y * w + x) * 4;
        out[t] = src[s]; out[t + 1] = src[s + 1]; out[t + 2] = src[s + 2];
      }
      return assetOf(out, w, h);
    } catch {
      return null;
    }
  };

  /** Attaches the layer's raster mask. The mask has a rect of its OWN (it is
   *  not always the layer's bounds — a glow layer can be a thin canvas-wide
   *  band), so it is placed, not stretched into the layer transform. */
  const attachPixelMask = (child: PsdLayer, id: string, isGroup = false): boolean => {
    if (maskIsUndecoded(child, isGroup)) {
      report.notes.push(`图层 "${child.name}" 的蒙版数据无法解码，已按无蒙版导入`);
      return false;
    }
    const dataUrl = maskOf?.(child) ?? null;
    if (!dataUrl) return false;
    const m = (child as { mask?: { disabled?: boolean } }).mask;
    if (m?.disabled) return false; // PS: a disabled mask is not applied at all
    const layer = layers[layers.length - 1];
    // bake when the mask has its own rect, so the defaultColor surround ships
    // inside the asset: image layers bake to the layer rect (linked — PS
    // masks travel with their layer), groups have no bounds so they bake to
    // the canvas, which the group path stretches to 1:1 anyway
    const mm = (child as { mask?: { left?: number; top?: number } }).mask;
    const lw = (child.right ?? 0) - (child.left ?? 0);
    const lh = (child.bottom ?? 0) - (child.top ?? 0);
    const baked = isGroup
      ? bakedMaskDataUrl(child, psd.width, psd.height, mm?.left ?? 0, mm?.top ?? 0)
      : lw > 0 && lh > 0 ? bakedMaskDataUrl(child, lw, lh, (mm?.left ?? 0) - (child.left ?? 0), (mm?.top ?? 0) - (child.top ?? 0)) : null;
    const useBaked = !!baked;
    layer.mask = useBaked
      ? { file: `images/${id}.mask.png`, enabled: true, linked: true }
      : maskFieldFor(child, id);
    const finalUrl = baked ?? dataUrl;
    const entry = layerAssets.find((a) => a.id === id);
    if (entry) entry.maskDataUrl = finalUrl;
    else layerAssets.push({ id, maskDataUrl: finalUrl });
    report.masksImported++;
    return true;
  };

  // PS "Fill Opacity" (ag-psd: 0..1). Only emitted when it actually differs
  // from 1 — it scales the layer's own pixels but not its effects, so a solid
  // fill at 0 is a shadow/glow carrier, not a missing layer.
  const fillOf = (child: PsdLayer): { fillOpacity?: number } => {
    const f = (child as { fillOpacity?: number }).fillOpacity;
    return typeof f === 'number' && f < 1 ? { fillOpacity: Math.max(0, f) } : {};
  };

  // pattern-overlay effect: the engine already tiles a project PNG
  // (patternFile, scale %, opacity) clipped to the layer's silhouette — this
  // maps the effect's pattern id to the document's decoded pattern pixels,
  // saved as one small asset per using layer
  const attachPatternOverlay = (child: PsdLayer, layer: Layer, id: string): void => {
    const dbgArr = (child as { effects?: { patternOverlay?: unknown } }).effects?.patternOverlay;
    if (PO_DEBUG && child.name && String(child.name).includes('矩形')) {
      console.log('PO-DBG', child.name, '| arr?', Array.isArray(dbgArr), '| present', JSON.stringify(dbgArr).slice(0, 120));
    }
    const arr = (child as { effects?: { patternOverlay?: unknown } }).effects?.patternOverlay;
    const list = Array.isArray(arr) ? arr : arr ? [arr] : [];
    const e = list.find(x => !!(x as { enabled?: boolean }).enabled) ?? list[0] as
      | { enabled?: boolean; scale?: unknown; opacity?: number; blendMode?: string; pattern?: { id?: string } }
      | undefined;
    const blend = (BLEND_MAP as Record<string, string | undefined>)[e?.blendMode ?? 'normal'];
    if (!e || e.enabled === false) return;
    const info = (psd as { patterns?: Array<{ id: string; data?: Uint8Array; bounds?: { w?: number; h?: number } }> }).patterns
      ?.find(p => p.id === e.pattern?.id);
    const pw = info?.bounds?.w ?? 0;
    const ph = info?.bounds?.h ?? 0;
    if (!assetOf || !info?.data || pw <= 0 || ph <= 0) {
      report.notes.push(`图层 "${child.name}" 的图案叠加缺少图案像素，已跳过`);
      return;
    }
    // ag-psd decodes pattern channel rows in file order without the bottom-up
    // reversal it applies to layer pixels, so the buffer reaches us mirrored
    // — Photoshop tiles it the other way (measured against psd-tools, which
    // agrees with PS's own stored preview). Flip the rows once, at the asset.
    const src = info.data as unknown as Uint8ClampedArray;
    const flipped = new Uint8ClampedArray(src.length);
    for (let y = 0; y < ph; y++) {
      flipped.set(src.subarray(y * pw * 4, (y + 1) * pw * 4), (ph - 1 - y) * pw * 4);
    }
    const dataUrl = assetOf(flipped, pw, ph);
    if (!dataUrl) return;
    layerAssets.push({ id: `${id}.pattern`, dataUrl });
    const rawScale = typeof e.scale === 'number' ? e.scale : ((e.scale as { value?: number } | undefined)?.value ?? 1);
    const scalePct = Math.round(rawScale * 100); // effect scale is a 0..1 fraction
    layer.effects = {
      ...(layer.effects ?? {}),
      patternOverlay: {
        patternFile: `images/${id}.pattern.png`,
        scale: Math.max(1, Math.min(1000, scalePct || 100)),
        opacity: e.opacity ?? 1,
        ...(blend && blend !== 'normal' ? { blend: blend as never } : {}),
      },
    };
  };

  // vector masks (vmsk/vsms) rasterize against the whole canvas — the loader
  // treats masks as document-space, and PSD paths are canvas-fractional
  const attachVectorMask = (child: PsdLayer, id: string): void => {
    const vm = (child as { vectorMask?: { disable?: boolean; paths?: MaskPath[] } }).vectorMask;
    if (!assetOf || !vm || vm.disable || !vm.paths || vm.paths.length === 0) return;
    const rgba = rasterizeVectorMask(vm.paths, psd.width, psd.height);
    if (!rgba) return;
    // a mask that covers the whole canvas carries no information — PS writes
    // one for "reveal all", and fill layers routinely pair it with a real
    // pixel mask. Attaching it would only shadow that pixel mask.
    let covered = 0;
    for (let i = 0; i < rgba.length; i += 4) if (rgba[i] > 8) covered++;
    if (covered >= psd.width * psd.height * 0.999) return;
    const dataUrl = assetOf(rgba, psd.width, psd.height);
    if (!dataUrl) return;
    const layer = layers[layers.length - 1];
    if (layer.mask) {
      // a pixel mask already imported on this layer — combining the two is
      // out of scope for import; the report says so instead of dropping it
      // silently
      report.notes.push(`图层 "${child.name}" 同时带有像素与矢量蒙版，仅导入像素蒙版`);
      return;
    }
    // the raster is already document-space (the paths were rasterized against
    // the canvas), so the mask must NOT follow the layer's transform — a
    // linked mask would squeeze the whole canvas into the layer's box
    layer.mask = {
      file: `images/${id}.mask.png`,
      enabled: true,
      linked: true,
      maskLinked: false,
      maskPlacement: { x: 0, y: 0, width: psd.width, height: psd.height },
    };
    const entry = layerAssets.find((a) => a.id === id);
    if (entry) entry.maskDataUrl = dataUrl;
    else layerAssets.push({ id, maskDataUrl: dataUrl });
    report.masksImported++;
    if ((child as { vectorStroke?: unknown }).vectorStroke) {
      report.notes.push(`图层 "${child.name}" 的矢量描边未随矢量蒙版导入`);
    }
  };

  const walk = async (children: PsdLayer[], parentId: string | null): Promise<void> => {
    // ag-psd trees are BOTTOM-first (its reader iterates the file's
    // bottom-to-top records in reverse, unshifting) and compo layers are
    // bottom-to-top too — keep the order. Reversing here inverted every
    // multi-layer stack (top layer sank under the background); the oracle
    // corpus caught it (adjustments/smart-filters/text all failed at once).
    for (const child of children) {
      throwIfCancelled();
      if (++yieldCounter % 50 === 0) await new Promise(r => setTimeout(r, 0));
      const id = `psd${String(counter++).padStart(3, '0')}`;
      if (child.children !== undefined) {
        layers.push({
          id,
          name: child.name || `组 ${id}`,
          kind: 'image',
          isGroup: true,
          parentId: parentId ?? undefined,
          // a hidden group hides its whole subtree (compositor skips it) —
          // dropping the flag here rendered 168 invisible layers
          visible: child.hidden !== true,
          opacity: child.opacity ?? 1,
        });
        // a group can carry its own mask (PS: "mask the folder") — dropping it
        // let the whole subtree spill past the folder's shape. Compo composites
        // a masked group on a scratch surface, so this is the exact analogue.
        attachPixelMask(child, id, true);
        attachVectorMask(child, id);
        report.groupsCreated++;
        // MUST be awaited: an un-awaited recursion let deep subtrees keep
        // mutating manifest/layerAssets AFTER convertPsd resolved — on large
        // files (multiple 50-layer yields) the asset writer then ran before
        // late layers landed, producing imageFiles that never got written
        await walk(child.children, id);
        // pass-through groups do not break the clip chain
        continue;
      }
      // solid fill layers: ag-psd exposes the SoCo color as vectorFill — map
      // to a compo SHAPE layer covering the layer's own bounds so dbl-click
      // re-colors it like a shape-tool layer. Presence of vectorFill drives
      // the mapping; the raster ag-psd synthesizes for canvas-less layers is
      // a transparent placeholder, not pixels worth keeping.
      // adjustment layers: ag-psd exposes the Photoshop record in
      // `adjustment` (levl/curv/hue2/…). Map onto compo's live adjustment
      // kinds; anything without an equivalent is noted and skipped.
      const adj = (child as { adjustment?: PsdAdjustment }).adjustment;
      if (adj) {
        const mapped = mapPsdAdjustment(adj, child.name ?? id, report.notes, psd.colorMode === 1);
        if (mapped) {
          const layer: Layer = {
            id,
            name: child.name || `调整 ${id}`,
            kind: 'adjustment',
            adjustment: mapped,
            visible: child.hidden !== true,
            // adjustment-layer opacity is the adjustment strength
            opacity: child.opacity ?? 1,
            ...fillOf(child),
            parentId: parentId ?? undefined,
          };
          const maskDataUrl = maskOf?.(child) ?? null;
          const adjBlend = BLEND_MAP[child.blendMode ?? 'normal'];
          if (adjBlend && adjBlend !== 'normal') layer.blendMode = adjBlend as never;
          else if (child.blendMode && !adjBlend) report.notes.push(`调整层 "${child.name}" 的混合模式 "${child.blendMode}" 映射为 normal`);
          if (maskDataUrl) {
            // bake to the canvas (adjustment masks stretch to the canvas at
            // composite time), so the defaultColor surround is in the asset
            const mm = (child as { mask?: { left?: number; top?: number } }).mask;
            layer.mask = { file: `images/${id}.mask.png`, enabled: true, linked: true };
            layerAssets.push({ id, maskDataUrl: bakedMaskDataUrl(child, psd.width, psd.height, mm?.left ?? 0, mm?.top ?? 0) ?? maskDataUrl });
            report.masksImported++;
          } else if (child.mask && !maskOf) {
            report.notes.push(`调整层 "${child.name}" 的蒙版未导入`);
          }
          layers.push(layer);
          report.layersCreated++;
          attachVectorMask(child, id);
          noteClip(child, id, clipScope, false); // adjustments never serve as clip bases
        } else {
          report.notes.push(`跳过调整层 "${child.name}"（类型 "${adj.type}" 无对应调整）`);
        }
        continue;
      }
      const vf = (child as { vectorFill?: { type?: string; color?: { r: number; g: number; b: number } } }).vectorFill;
      if (vf?.type === 'color' && shapeRasterOf) {
        const left = child.left ?? 0;
        const top = child.top ?? 0;
        // degenerate bounds (some writers collapse canvas-less layers) fall
        // back to covering the whole canvas
        const w = Math.max(1, (child.right ?? psd.width) - left) || psd.width;
        const h = Math.max(1, (child.bottom ?? psd.height) - top) || psd.height;
        const color: [number, number, number] = [Math.round(vf.color?.r ?? 0), Math.round(vf.color?.g ?? 0), Math.round(vf.color?.b ?? 0)];
        // geometry-aware (ISSUES #9): classify the path-backed outline —
        // 4 curved anchors = ellipse, 8 mixed = roundrect, else rect — so
        // the shape rasterizer draws the shape PS drew, not its bbox
        const vm = (child as { vectorMask?: { paths?: { knots?: { points?: number[] }[] }[] } }).vectorMask;
        const knots = vm?.paths?.[0]?.knots ?? [];
        const curved = knots.filter((k) => {
          const p = k.points ?? [];
          return p.length >= 6 && (p[0] !== p[2] || p[1] !== p[3] || p[4] !== p[2] || p[5] !== p[3]);
        }).length;
        // A fill with no path-backed outline is exactly a flat colour over
        // its own bounds: a number, not a full-size PNG (v25). Anything with
        // an outline stays a shape layer — the outline is what the shape draws.
        const outlined = knots.length > 0 || (vm?.paths?.length ?? 0) > 1;
        if (!outlined) {
          layers.push({
            id,
            name: child.name || `填充 ${id}`,
            kind: 'solid',
            solid: { color },
            visible: child.hidden !== true,
            opacity: child.opacity ?? 1,
            ...fillOf(child),
            transform: { x: left, y: top, width: w, height: h },
            parentId: parentId ?? undefined,
          });
          report.layersCreated++;
          report.notes.push(`填充层 "${child.name}" → 纯色图层`);
          layers[layers.length - 1].effects = mapEffects(child, droppedEffects);
          attachPixelMask(child, id);
          noteClip(child, id, clipScope);
          continue;
        }
        const kind: LayerShape['kind'] = knots.length === 4 && curved === 4 ? 'ellipse'
          : knots.length === 8 && curved >= 2 ? 'roundrect' : 'rect';
        const shape: LayerShape = { kind, x0: 0, y0: 0, x1: w, y1: h, color };
        layers.push({
          id,
          name: child.name || `填充 ${id}`,
          kind: 'image',
          imageFile: `images/${id}.png`,
          visible: child.hidden !== true,
          opacity: child.opacity ?? 1,
          ...fillOf(child),
          transform: { x: left, y: top, width: w, height: h },
          shape,
          parentId: parentId ?? undefined,
        });
        layerAssets.push({ id, dataUrl: shapeRasterOf(shape, w, h) });
        report.layersCreated++;
        report.notes.push(`填充层 "${child.name}" → 可编辑形状图层`);
        layers[layers.length - 1].effects = mapEffects(child, droppedEffects);
        attachPixelMask(child, id);
        attachVectorMask(child, id);
        noteClip(child, id, clipScope);
        continue;
      }
      // gradient (GdFl) and pattern (PtFl) fill layers: a bounds-sized rect
      // shape whose paint comes from an effect — gradientOverlay (same axis
      // convention: 0° left→right) or patternOverlay (the tile stored as a
      // project asset, flipped like the effect import — PS stores patterns
      // bottom-up). Falls back to rasterized pixels when the mapping can't
      // build (no stops / pattern missing from the file).
      if (PO_DEBUG && child.name && String(child.name).includes('矩形')) {
        console.log('VF-DBG', child.name, '| vf', JSON.stringify(vf).slice(0, 160), '| canvas?', !!child.canvas, '| vecMask?', !!(child as { vectorMask?: unknown }).vectorMask);
      }
      if (vf && vf.type !== 'color' && assetOf && shapeRasterOf) {
        const left = child.left ?? 0;
        const top = child.top ?? 0;
        const w = Math.max(1, (child.right ?? psd.width) - left) || psd.width;
        const h = Math.max(1, (child.bottom ?? psd.height) - top) || psd.height;
        let editable: { effects: NonNullable<Layer['effects']>; note: string } | null = null;
        if (vf.type === 'solid') {
          const g = child.vectorFill as { angle?: number; reverse?: boolean; colorStops?: GradientStopLike[]; opacityStops?: Array<{ opacity?: number; location?: number | null }> };
          const stops = (g.colorStops ?? [])
            .map((st) => ({
              pos: st.location === undefined ? 0 : st.location <= 1 ? st.location : st.location / 100,
              color: [Math.round(st.color?.r ?? 0), Math.round(st.color?.g ?? 0), Math.round(st.color?.b ?? 0)] as [number, number, number],
            }))
            .sort((a, b) => a.pos - b.pos)
            .filter((st, i, arr) => i === 0 || st.pos !== arr[i - 1].pos);
          if (g.reverse === true) stops.reverse();
          // v11: the fill's opacityStops ride the same locations (percent
          // scale like the fill's colorStops)
          const opStops = (g.opacityStops ?? [])
            .map((o) => {
              const loc = typeof o.location === 'number' ? o.location : 0;
              return { pos: loc <= 1 ? loc : loc / 100, a: Math.max(0, Math.min(1, o.opacity ?? 1)) };
            })
            .sort((a, b) => a.pos - b.pos);
          if (opStops.length >= 1 && opStops.some((o) => o.a < 1)) {
            for (const st of stops) (st as { a?: number }).a = sampleOpacityRamp(opStops, st.pos);
          }
          if (stops.length >= 2) {
            editable = {
              effects: { gradientOverlay: { angle: Math.round(g.angle ?? 0), stops, opacity: 1 } },
              note: '渐变填充 → 可编辑形状 + 渐变叠加',
            };
          }
        } else if (vf.type === 'pattern') {
          const p = child.vectorFill as { pattern?: { id?: string }; scale?: number };
          const info = (psd as { patterns?: Array<{ id: string; data: Uint8Array; bounds?: { w?: number; h?: number } }> }).patterns
            ?.find((pt) => pt.id === p.pattern?.id);
          const pw = info?.bounds?.w ?? 0;
          const ph = info?.bounds?.h ?? 0;
          if (info && pw > 0 && ph > 0) {
            // NOT flipped: the fill-raster path tiling this same data passes
            // the corpus oracle as stored (the effect-import flip is its own
            // measured convention — kept separate, not reconciled here)
            const tileUrl = assetOf(info.data as unknown as Uint8ClampedArray, pw, ph);
            if (tileUrl) {
              layerAssets.push({ id: `${id}.pattern`, dataUrl: tileUrl });
              const scalePct = Math.round(p.scale ?? 100);
              editable = {
                effects: {
                  patternOverlay: {
                    patternFile: `images/${id}.pattern.png`,
                    scale: Math.max(1, Math.min(1000, scalePct || 100)),
                    opacity: 1,
                  },
                },
                note: '图案填充 → 可编辑形状 + 图案叠加',
              };
            }
          }
        }
        if (editable) {
          // the base fill under the effect: the first gradient stop's colour
          // (what the artist sees with the overlay toggled off) / neutral for
          // patterns (the tile covers it fully)
          const baseColor = editable.effects.gradientOverlay
            ? editable.effects.gradientOverlay.stops[0].color
            : ([128, 128, 128] as [number, number, number]);
          const shape: LayerShape = { kind: 'rect', x0: 0, y0: 0, x1: w, y1: h, color: baseColor };
          layers.push({
            id,
            name: child.name || `填充 ${id}`,
            kind: 'image',
            imageFile: `images/${id}.png`,
            visible: child.hidden !== true,
            opacity: child.opacity ?? 1,
            ...fillOf(child),
            transform: { x: left, y: top, width: w, height: h },
            shape,
            parentId: parentId ?? undefined,
          });
          layerAssets.push({ id, dataUrl: shapeRasterOf(shape, w, h) });
          report.layersCreated++;
          report.notes.push(`填充层 "${child.name}" → ${editable.note}`);
          layers[layers.length - 1].effects = { ...editable.effects, ...mapEffects(child, droppedEffects) };
          attachPatternOverlay(child, layers[layers.length - 1], id);
          attachPixelMask(child, id);
          attachVectorMask(child, id);
          noteClip(child, id, clipScope);
          continue;
        }
        let rgba: Uint8ClampedArray | null = null;
        let kindNote = '';
        if (vf.type === 'solid') {
          const g = child.vectorFill as { angle?: number; reverse?: boolean; colorStops?: GradientStopLike[] };
          rgba = rasterizeLinearGradient(g.colorStops ?? [], g.angle ?? 0, g.reverse === true, w, h);
          kindNote = '渐变';
        } else if (vf.type === 'pattern') {
          const p = child.vectorFill as { pattern?: { id?: string }; scale?: number };
          const info = (psd as { patterns?: Array<{ id: string; data: Uint8Array; bounds?: { w?: number; h?: number } }> }).patterns
            ?.find((pt) => pt.id === p.pattern?.id);
          const pw = info?.bounds?.w ?? 0;
          const ph = info?.bounds?.h ?? 0;
          if (info && pw > 0 && ph > 0) {
            rgba = rasterizePatternTiles(info.data, pw, ph, p.scale ?? 100, w, h);
            kindNote = '图案';
          }
        }
        const dataUrl = rgba ? assetOf(rgba, w, h) : null;
        if (dataUrl) {
          const pushed: Layer = {
            id,
            name: child.name || `填充 ${id}`,
            kind: 'image',
            imageFile: `images/${id}.png`,
            visible: child.hidden !== true,
            opacity: child.opacity ?? 1,
            ...fillOf(child),
            transform: { x: left, y: top, width: w, height: h },
            parentId: parentId ?? undefined,
          };
          layers.push(pushed);
          layerAssets.push({ id, dataUrl });
          report.layersCreated++;
          report.notes.push(`填充层 "${child.name}" → ${kindNote}栅格化像素图层`);
          attachPatternOverlay(child, pushed, id);
          attachPixelMask(child, id);
          attachVectorMask(child, id);
          noteClip(child, id, clipScope);
          continue;
        }
        if (rgba) report.notes.push(`填充层 "${child.name}" 的${kindNote}无法编码，已跳过`);
      }
      const raster = child.canvas ? rasterOf(child) : null;
      if (!raster) {
        report.notes.push(`跳过空图层 "${child.name}"`);
        continue;
      }
      const layer: Layer = {
        id,
        name: child.name || `图层 ${id}`,
        kind: 'image',
        imageFile: `images/${id}.png`,
        visible: child.hidden !== true,
        // ag-psd normalizes opacity to 0..1
        opacity: child.opacity ?? 1,
        ...fillOf(child),
        parentId: parentId ?? undefined,
      };
      const blend = BLEND_MAP[child.blendMode ?? 'normal'];
      if (blend && blend !== 'normal') layer.blendMode = blend as never;
      else if (child.blendMode && !blend) report.notes.push(`图层 "${child.name}" 的混合模式 "${child.blendMode}" 映射为 normal`);
      layer.effects = mapEffects(child, droppedEffects);
      attachPatternOverlay(child, layer, id);
      if (!layer.effects) {
        const bi = mapBlendingRanges(child);
        if (bi) layer.blendIf = bi;
      }
      const left = child.left ?? 0;
      const top = child.top ?? 0;
      if (left !== 0 || top !== 0 || raster.width !== psd.width || raster.height !== psd.height) {
        layer.transform = { x: left, y: top, width: raster.width, height: raster.height };
      }
      if (raster.maskDataUrl) {
        const m = (child as { mask?: { disabled?: boolean; left?: number; top?: number } }).mask;
        if (m?.disabled) raster.maskDataUrl = undefined; // PS: a disabled mask is not applied
        else {
          // bake to the layer rect so the defaultColor surround travels in
          // the asset (linked — PS masks move with their layer)
          const baked = bakedMaskDataUrl(child, raster.width, raster.height, (m?.left ?? 0) - left, (m?.top ?? 0) - top);
          if (baked) raster.maskDataUrl = baked;
          layer.mask = baked
            ? { file: `images/${id}.mask.png`, enabled: true, linked: true }
            : maskFieldFor(child, id);
          report.masksImported++;
        }
      }
      // text layers keep their spec: content/font/size/color/origin map into
      // TextSpec so the layer re-opens in our type editor (pixels stay the
      // PSD's own rasterization until re-edited)
      const td = (child as { text?: { text?: string; left?: number; top?: number; style?: { font?: { name?: string }; fontSize?: number; fillColor?: { r?: number; g?: number; b?: number } } } }).text;
      if (td && typeof td.text === 'string') {
        const st = td.style ?? {};
        const fill = st.fillColor;
        layer.text = {
          content: td.text,
          font: st.font?.name ? `"${st.font.name}", system-ui, sans-serif` : '"Microsoft YaHei", system-ui, sans-serif',
          size: Math.min(1000, Math.max(1, Math.round(st.fontSize ?? 48))),
          color: [
            Math.round(fill?.r ?? 0),
            Math.round(fill?.g ?? 0),
            Math.round(fill?.b ?? 0),
          ],
          align: 'left',
          originX: td.left ?? left,
          originY: td.top ?? top,
        };
        report.notes.push(`文本层 "${child.name}" 已映射为可编辑 TextSpec`);
      }
      layers.push(layer);
      layerAssets.push({ id, dataUrl: raster.dataUrl, maskDataUrl: raster.maskDataUrl });
      // smart-object originals: the embedded source rides the layer's
      // placedLayer id back to psd.linkedFiles — a raster original (png/jpg/
      // webp) stages verbatim as `images/<id>.original.<ext>` with its own
      // mime (a mismatched dataUrl label would fail the decode downstream)
      // and the layer records it (additive field `smartSource`); non-raster
      // originals (embedded PSD/AI) note and skip
      const placed = (child as { placedLayer?: { id?: string } }).placedLayer;
      if (placed?.id) {
        const linked = (psd as { linkedFiles?: Array<{ id?: string; name?: string; type?: string; data?: Uint8Array }> }).linkedFiles?.find((f) => f.id === placed.id);
        const ext = ((linked?.name?.match(/\.([a-z0-9]+)$/i)?.[1]) ?? linked?.type ?? '').toLowerCase();
        const mime = SMART_ORIGINAL_MIME[ext];
        if (linked?.data?.length && mime) {
          layerAssets.push({ id: `${id}.original`, dataUrl: `data:${mime};base64,${Buffer.from(linked.data).toString('base64')}` });
          layer.smartSource = `images/${id}.original.${ext}`;
          report.notes.push(`智能对象 "${child.name}" 的内嵌原件已保存（${linked.name ?? linked.id}）`);
        } else if (linked) {
          report.notes.push(`智能对象 "${child.name}" 的原件不是受支持的位图（${linked.type ?? '未知'}），未保存`);
        }
      }
      report.layersCreated++;
      attachVectorMask(child, id);
      noteClip(child, id, clipScope);
    }
  };
  await walk(psd.children ?? [], null);
  // ag-psd DROPS the layers of warp smart objects (its descriptor walker
  // chokes on the custom envelope, the whole layer set falls back to the
  // composite) — the raw-record fallback rebuilds them from readPsdPlanes,
  // baking warpCustom mesh layers into their bounds (bake-on-import: the
  // composite is the truth; smartSource keeps nothing for PSB originals,
  // noted). Records are file-ordered top-first; compo walks bottom-first.
  if (layers.length === 0 && raw) {
    try {
      const rawPlanes = readPsdPlanes(raw);
      // readPsdPlanes preserves the file's bottom-first record order
      const records = rawPlanes.layerRecords;
      for (const rec of records) {
        const rw = rec.right - rec.left;
        const rh = rec.bottom - rec.top;
        if (rw <= 0 || rh <= 0) continue;
        const id = `l${counter++}`;
        let dataUrl: string | null = null;
        let bx = rec.left, by = rec.top, bw = rw, bh = rh;
        const rgba = new Uint8ClampedArray(rw * rh * 4);
        const hasPlanes = rec.planes.length >= 3;
        for (let p = 0; p < rw * rh; p++) {
          const a = rec.alpha ? Math.min(255, Math.max(0, Math.round(rec.alpha[p] * 255))) : 255;
          rgba[p * 4] = hasPlanes ? Math.min(255, Math.max(0, Math.round(rec.planes[0][p] * 255))) : 0;
          rgba[p * 4 + 1] = hasPlanes ? Math.min(255, Math.max(0, Math.round(rec.planes[1][p] * 255))) : 0;
          rgba[p * 4 + 2] = hasPlanes ? Math.min(255, Math.max(0, Math.round(rec.planes[2][p] * 255))) : 0;
          rgba[p * 4 + 3] = a;
        }
        const mesh = rec.sold ? parseWarpMesh(rec.sold) : null;
        if (mesh) {
          const baked = bakeWarpMesh(rgba, rw, rh, mesh);
          bx = baked.left; by = baked.top; bw = baked.width; bh = baked.height;
          dataUrl = assetOf?.(baked.rgba, bw, bh) ?? null;
          report.notes.push(`智能对象 "${rec.name}" 的变形网格（${mesh.style}）已烘焙（warpCustom）`);
        } else {
          dataUrl = assetOf?.(rgba, rw, rh) ?? null;
        }
        if (!dataUrl) continue;
        layerAssets.push({ id, dataUrl });
        layers.push({
          id, name: rec.name || '图层', kind: 'image', visible: true, opacity: 1, blendMode: 'normal',
          imageFile: `images/${id}.png`,
          transform: { x: bx, y: by, width: bw, height: bh },
        } as Layer);
        report.layersCreated++;
      }
      if (layers.length > 0) {
        report.notes.push(`ag-psd 丢弃了变形智能对象的图层，已从原始记录重建 ${layers.length} 层`);
      }
    } catch (e) {
      report.notes.push(`原始图层重建失败：${e instanceof Error ? e.message : String(e)}`);
    }
  }
  if (droppedEffects.count > 0) {
    report.notes.push(`${droppedEffects.count} 处图层样式（图案叠加/渐变描边等）暂不支持，已跳过`);
  }

  // folder masks are the v3 addition — only claim 3 when the file actually
  // uses one, so a v2-only project stays readable by a v2 reader
  const needsV3 = layers.some((l) => l.isGroup === true && l.mask !== undefined);
  // per-stop gradient alpha is the v11 form — claim it only when a stop
  // actually carries one
  const needsV11 = layers.some((l) =>
    (l.effects?.gradientOverlay?.stops ?? []).some((st) => st.a !== undefined && st.a < 1));
  // a solid layer is the v25 kind — a reader that does not know it drops the layer
  const needsV25 = layers.some((l) => l.kind === 'solid');
  const manifest: Manifest = {
    format: 'compo-project',
    version: needsV25 ? 25 : needsV11 ? 11 : needsV3 ? 3 : 2,
    // 32-bit documents keep linear samples: Photoshop evaluates their
    // adjustments in linear light (unclipped), and so do we
    canvas: {
      width: psd.width,
      height: psd.height,
      ...(psd.bitsPerChannel === 32 ? { linear: true } : {}),
      ...(psd.colorMode === 1 ? { gray: true } : {}),
    },
    layers,
  };
  if (spotAssets.length > 0) {
    manifest.spotChannels = spotAssets.map((sa, i) => ({
      name: sa.name,
      file: 'images/spot-' + (i + 1) + '.png',
      color: [0, 0, 0] as [number, number, number], // the ink paints black until a color is set (PSD spot colors are a later read)
    }));
  }
  return { manifest, layerAssets, spotAssets, report };
}
