/**
 * PSD export — writes a compo project back to a Photoshop-readable PSD
 * through ag-psd's writer. The trust gate is round-trip: what Photoshop (or
 * our own importer) reads back must composite identically.
 *
 * Mapping model:
 * - image layers export as flattened pixel layers (transform, raster mask,
 *   clip chain and effects baked into the pixels — the layer's `full`
 *   flatten unit), cropped to their ink bounds, with the project's own
 *   opacity, blend mode and name;
 * - groups export as real PSD groups (open section dividers);
 * - adjustment layers export as LIVE Photoshop adjustment records for the
 *   types PSD itself has (exposure/levels/curves/hue-sat/vibrance/
 *   brightness-contrast/invert/threshold/posterize/channel-mixer/photo-
 *   filter/selective-color); engine-only effects (blurs, grain, bloom...)
 *   still bake into the composite and are reported;
 * - the merged composite is our own render, so even a reader that ignores
 *   layers shows the exact document;
 * - text layers ALSO carry a live Photoshop text record (content, PS font
 *   name, size, fill color, justification, leading, tracking, per-run
 *   styles, paragraph-box bounds) next to our rendered pixels — Photoshop
 *   may prompt to redraw them, but the type stays editable there.
 */
import { writePsdUint8Array, type Psd, type Layer as AgLayer } from 'ag-psd';
import type { Layer, TextSpec } from './types.js';
import type { AssetMap } from './compose.js';
import { throwIfCancelled } from './cancel.js';
import type { Manifest } from './types.js';
import { TreeRenderer, flattenLayer, renderMaskPlane, type ComposePlatform, type Surface } from './compose.js';

/** compo blend names → Photoshop blend keys (the subset both sides share). */
const BLEND_TO_PS: Record<string, string> = {
  normal: 'norm', multiply: 'mul', screen: 'scrn', overlay: 'over',
  darken: 'dark', lighten: 'lite', 'soft-light': 'sLit', 'hard-light': 'hLit',
  'color-dodge': 'divi', 'color-burn': 'divd', 'darken-color': 'dark',
  'lighten-color': 'lite', difference: 'diff', exclusion: 'smud',
  dissolve: 'diss', 'darker-color': 'dkClr', 'lighter-color': 'lgClr',
  'linear-dodge': 'lddg', 'linear-burn': 'lbrn',
  'vivid-light': 'vLit', 'linear-light': 'lLgt', 'pin-light': 'pLit',
  'hard-mix': 'hMix', hue: 'hue', saturation: 'sat', color: 'colr',
  luminosity: 'lum',
};

export interface PsdExportReport {
  /** layers written as pixel records */
  layersWritten: number;
  /** adjustments baked into the composite only (not live in the PSD) */
  bakedAdjustments: string[];
  /** layers skipped entirely (empty bounds) */
  skipped: string[];
  /** 真 mask 通道 (T20): layers exported with a real PSD mask channel */
  masksWritten: number;
}

/** Alpha bounds of a surface — PSD layer rects stay tight, files stay small. */
function inkBounds(surf: Surface): { left: number; top: number; right: number; bottom: number } | null {
  const ctx = surf.getContext('2d');
  const { width: W, height: H } = surf;
  const d = ctx.getImageData(0, 0, W, H).data;
  let left = W, top = H, right = -1, bottom = -1;
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      if (d[(y * W + x) * 4 + 3] > 0) {
        if (x < left) left = x;
        if (x > right) right = x;
        if (y < top) top = y;
        if (y > bottom) bottom = y;
      }
    }
  }
  if (right < 0) return null;
  return { left, top, right: right + 1, bottom: bottom + 1 };
}

/** Crops a surface to a rect (fresh canvas via the platform). */
function cropTo(surf: Surface, r: { left: number; top: number; right: number; bottom: number }, platform: ComposePlatform): Surface {
  const w = r.right - r.left, h = r.bottom - r.top;
  const out = platform.createCanvas(w, h);
  out.getContext('2d').drawImage(surf as never, -r.left, -r.top);
  return out;
}

/** compo adjustment → ag-psd adjustment record. Returns null for engine-only
 *  effects that PSD has no adjustment-layer representation for (those bake).
 *  Units follow PSD storage: levels/curves 0..255, hue in degrees,
 *  saturation/lightness in PS percent. */
function toAgAdjustment(adj: Layer['adjustment']): import('ag-psd').AdjustmentLayer | null {
  switch (adj?.type) {
    case 'exposure':
      return { type: 'exposure', exposure: adj.exposure, offset: adj.offset ?? 0, gamma: adj.gamma ?? 1 };
    case 'levels':
      return { type: 'levels', rgb: {
        shadowInput: adj.inBlack,
        highlightInput: adj.inWhite,
        shadowOutput: adj.outBlack,
        highlightOutput: adj.outWhite,
        // ag-psd scales ×100 on write (int16 fixed point): pass gamma itself
        midtoneInput: 1 / Math.max(adj.gamma, 0.001),
      } };
    case 'curves': {
      const curve = adj.points.map((p) => ({ input: p.x, output: p.y }));
      return {
        type: 'curves',
        rgb: curve,
        ...(adj.channels?.red ? { red: adj.channels.red.map((p) => ({ input: p.x, output: p.y })) } : {}),
        ...(adj.channels?.green ? { green: adj.channels.green.map((p) => ({ input: p.x, output: p.y })) } : {}),
        ...(adj.channels?.blue ? { blue: adj.channels.blue.map((p) => ({ input: p.x, output: p.y })) } : {}),
      };
    }
    case 'hue-saturation':
      return { type: 'hue/saturation', master: { a: -1, b: 0, c: 0, d: 0, hue: adj.hue, saturation: adj.saturation, lightness: adj.lightness } };
    case 'vibrance':
      return { type: 'vibrance', vibrance: adj.vibrance, saturation: adj.saturation ?? 0 };
    case 'brightness-contrast':
      return { type: 'brightness/contrast', brightness: adj.brightness, contrast: adj.contrast, useLegacy: adj.legacy === true };
    case 'invert':
      return { type: 'invert' };
    case 'threshold':
      return { type: 'threshold', level: adj.level };
    case 'posterize':
      return { type: 'posterize', levels: adj.levels };
    case 'channel-mixer':
      return {
        type: 'channel mixer',
        monochrome: adj.monochrome === true,
        ...(adj.red ? { red: { ...adj.red, constant: adj.red.const } } : {}),
        ...(adj.green ? { green: { ...adj.green, constant: adj.green.const } } : {}),
        ...(adj.blue ? { blue: { ...adj.blue, constant: adj.blue.const } } : {}),
        ...(adj.gray ? { gray: { ...adj.gray, constant: adj.gray.const } } : {}),
      };
    case 'photo-filter':
      return { type: 'photo filter', color: { r: adj.color[0], g: adj.color[1], b: adj.color[2] }, density: adj.density, preserveLuminosity: adj.preserveLuminosity === true };
    case 'selective-color': {
      const cmyk = (v: [number, number, number, number]) => ({ c: v[0], m: v[1], y: v[2], k: v[3] });
      return {
        type: 'selective color',
        mode: adj.relative ? 'relative' : 'absolute',
        reds: cmyk(adj.ranges.reds), yellows: cmyk(adj.ranges.yellows), greens: cmyk(adj.ranges.greens),
        cyans: cmyk(adj.ranges.cyans), blues: cmyk(adj.ranges.blues), magentas: cmyk(adj.ranges.magentas),
        whites: cmyk(adj.ranges.whites), neutrals: cmyk(adj.ranges.neutrals), blacks: cmyk(adj.ranges.blacks),
      };
    }
    default:
      return null; // gradient-map / blurs / grain / bloom / ... bake for now
  }
}

/** The canvas type ag-psd accepts (napi or DOM — both duck-type fine). */
type AgCanvas = { width: number; height: number; toDataURL?: (t: string) => string };

/** Best-effort CSS family → PostScript full name (ag-psd wants the PS name;
 * unknown families pass through de-spaced — Photoshop substitutes gracefully). */
const PS_FONT_NAMES: Record<string, string> = {
  'microsoft yahei': 'MicrosoftYaHei',
  simsun: 'SimSun',
  simhei: 'SimHei',
  kaiti: 'KaiTi',
  fangsong: 'FangSong',
  arial: 'ArialMT',
  georgia: 'Georgia',
  'times new roman': 'TimesNewRomanPSMT',
  'courier new': 'CourierNewPSMT',
};

function psFontName(cssFamily: string): string {
  const first = cssFamily.split(',')[0].trim().replace(/^["']|["']$/g, '');
  return PS_FONT_NAMES[first.toLowerCase()] ?? first.replace(/\s+/g, '');
}

/** compo TextSpec → ag-psd live text record (writes \r line breaks, the
 *  engine's convention). */
function toAgText(spec: TextSpec): NonNullable<AgLayer['text']> {
  const style: Record<string, unknown> = {
    font: { name: psFontName(spec.font) },
    fontSize: spec.size,
    fillColor: { r: spec.color[0], g: spec.color[1], b: spec.color[2] },
  };
  if (spec.bold === true) style.fauxBold = true;
  if (spec.italic === true) style.fauxItalic = true;
  if (spec.lineHeight !== undefined) {
    style.leading = spec.size * spec.lineHeight;
    style.autoLeading = false;
  }
  if (spec.letterSpacing !== undefined) {
    // engine tracking is per-mille of the em
    style.tracking = Math.round((spec.letterSpacing / spec.size) * 1000);
  }
  const rec: Record<string, unknown> = {
    text: spec.content.replace(/\n/g, '\r'),
    transform: [1, 0, 0, 1, spec.originX ?? 32, spec.originY ?? 32],
    style,
    paragraphStyle: { justification: spec.align },
  };
  if (spec.direction === 'vertical') rec.orientation = 'vertical';
  if (spec.runs?.length) {
    rec.styleRuns = spec.runs.map((run) => ({
      length: run.text.length,
      style: {
        font: { name: psFontName(run.font ?? spec.font) },
        fontSize: run.size ?? spec.size,
        ...(run.color ? { fillColor: { r: run.color[0], g: run.color[1], b: run.color[2] } } : {}),
      },
    }));
  }
  if (spec.boxW !== undefined) {
    rec.shapeType = 'box';
    const x0 = spec.originX ?? 32;
    const y0 = spec.originY ?? 32;
    rec.boxBounds = [y0, x0, y0 + (spec.boxH ?? spec.size * 1.25), x0 + spec.boxW];
  }
  return rec as unknown as NonNullable<AgLayer['text']>;
}

/** Builds the ag-psd layer tree from the manifest (bottom-first, as stored). */
function buildTree(
  manifest: Manifest,
  renderer: TreeRenderer,
  assets: AssetMap,
  platform: ComposePlatform,
  report: PsdExportReport,
): AgLayer[] {
  const byParent = new Map<string | null, Layer[]>();
  for (const layer of manifest.layers) {
    throwIfCancelled();
    const key = layer.parentId ?? null;
    const list = byParent.get(key);
    if (list) list.push(layer);
    else byParent.set(key, [layer]);
  }
  const toAgLayers = (parentId: string | null, inheritedHidden: boolean): AgLayer[] => {
    const layers = byParent.get(parentId) ?? [];
    const out: AgLayer[] = [];
    for (const layer of layers) {
      throwIfCancelled();
      const hidden = inheritedHidden || layer.visible === false;
      if (layer.isGroup === true) {
        out.push({
          name: layer.name,
          isOpen: true,
          hidden,
          opacity: layer.opacity ?? 1,
          blendMode: BLEND_TO_PS[layer.blendMode ?? 'normal'] ?? 'norm',
          children: toAgLayers(layer.id, hidden),
        } as AgLayer);
        continue;
      }
      if (layer.kind === 'adjustment') {
        const adjustment = layer.adjustment ? toAgAdjustment(layer.adjustment) : null;
        if (!adjustment) {
          report.bakedAdjustments.push(layer.name ?? layer.id);
          continue;
        }
        out.push({
          name: layer.name,
          opacity: layer.opacity ?? 1,
          blendMode: BLEND_TO_PS[layer.blendMode ?? 'normal'] ?? 'norm',
          hidden,
          clipping: layer.clipTo !== undefined,
          adjustment,
        } as AgLayer);
        continue;
      }
      // a solid layer is written as the pixels it stands for
      if (layer.kind !== 'image' && layer.kind !== 'solid') continue;
      const unit = renderer.flattenedUnit(layer.id);
      if (!unit) continue;
      const bounds = inkBounds(unit);
      if (!bounds) {
        report.skipped.push(layer.name ?? layer.id);
        continue;
      }
      const canvas = cropTo(unit, bounds, platform) as unknown as AgCanvas;
      // 剪贴链 (T20): an image layer clipped to the one below writes the
      // PSD clipping flag, same as adjustment layers already do
      const ag: AgLayer & { canvas: unknown; left: number; top: number; right: number; bottom: number; mask?: unknown; clipping?: boolean } = {
        name: layer.name,
        left: bounds.left,
        top: bounds.top,
        right: bounds.right,
        bottom: bounds.bottom,
        opacity: layer.opacity ?? 1,
        blendMode: BLEND_TO_PS[layer.blendMode ?? 'normal'] ?? 'norm',
        hidden,
        canvas,
        ...(layer.clipTo !== undefined ? { clipping: true } : {}),
        ...(layer.text ? { text: toAgText(layer.text) } : {}),
      } as never;
      // 真 mask 通道 (T20): the layer's own mask ships as a REAL PSD mask
      // channel (a grayscale canvas over the same bounds) instead of being
      // flattened into the pixels — editable in Photoshop after the export
      if (layer.mask?.enabled) {
        const full = renderMaskPlane(layer, assets, platform, { x: 0, y: 0, w: manifest.canvas.width, h: manifest.canvas.height });
        if (full) {
          const mw = bounds.right - bounds.left;
          const mh = bounds.bottom - bounds.top;
          const mcv = platform.createCanvas(mw, mh);
          const mctx = mcv.getContext('2d')!;
          const img = mctx.createImageData(mw, mh);
          for (let y = 0; y < mh; y++) {
            const fy = bounds.top - full.rect.y + y;
            for (let x = 0; x < mw; x++) {
              const fx = bounds.left - full.rect.x + x;
              const v = fx >= 0 && fy >= 0 && fx < full.rect.w && fy < full.rect.h
                ? full.plane[fy * full.rect.w + fx]
                : 0;
              const q = (y * mw + x) * 4;
              img.data[q] = v;
              img.data[q + 1] = v;
              img.data[q + 2] = v;
              img.data[q + 3] = 255;
            }
          }
          mctx.putImageData(img, 0, 0);
          ag.mask = {
            top: bounds.top,
            left: bounds.left,
            bottom: bounds.bottom,
            right: bounds.right,
            canvas: mcv as unknown as HTMLCanvasElement,
            defaultColor: 255,
          };
          report.masksWritten = (report.masksWritten ?? 0) + 1;
        }
      }
      out.push(ag);
      report.layersWritten++;
    }
    return out;
  };
  return toAgLayers(null, false);
}

/**
 * Exports a loaded project as a Photoshop PSD. `composite` is the project's
 * own full render (the caller usually has it); rendered here when omitted.
 */
export function exportPsd(
  manifest: Manifest,
  assets: AssetMap,
  platform: ComposePlatform,
  composite?: Surface,
): { bytes: Uint8Array; report: PsdExportReport } {
  const renderer = new TreeRenderer(manifest, assets, platform);
  const report: PsdExportReport = { layersWritten: 0, bakedAdjustments: [], skipped: [], masksWritten: 0 };
  const children = buildTree(manifest, renderer, assets, platform, report);
  let merged = composite;
  if (!merged) {
    // renderTo paints into a context and returns nothing — keep the surface
    merged = platform.createCanvas(manifest.canvas.width, manifest.canvas.height);
    renderer.renderTo(merged.getContext('2d'));
  }
  const psd: Psd = {
    width: manifest.canvas.width,
    height: manifest.canvas.height,
    channels: 3,
    bitsPerChannel: 8,
    colorMode: 3 as never,
    canvas: merged as never,
    children: children as never,
  };
  const bytes = writePsdUint8Array(psd, { generateThumbnail: false });
  return { bytes, report };
}
