/**
 * PSD import — converts an ag-psd document into .compo layers. Dual-target:
 * the caller decodes rasters (browser: layer canvases; node: napi canvases
 * via ag-psd's initializeCanvas). The conversion report records everything
 * that did not map 1:1 — the report is part of the contract.
 */
import { readPsd, type Psd, type Layer as PsdLayer, type BlendMode, type AdjustmentLayer as PsdAdjustment } from 'ag-psd';
import type { Adjustment, Layer, LayerShape, Manifest } from './types.js';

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

const BLEND_MAP: Partial<Record<BlendMode, string>> = {
  normal: 'normal',
  multiply: 'multiply',
  screen: 'screen',
  overlay: 'overlay',
  darken: 'darken',
  lighten: 'lighten',
  difference: 'difference',
  'color dodge': 'color-dodge',
  'color burn': 'color-burn',
};

export function parsePsd(buffer: ArrayBuffer | Uint8Array): Psd {
  return readPsd(buffer, { skipLayerImageData: false, skipThumbnail: true });
}

/** Maps an ag-psd adjustment (levl/curv/hue2/… descriptors) onto the compo
 *  adjustment kinds, or null with a note when there is no equivalent.
 *  Units come from ag-psd's own readers: levels gamma is /100, color balance
 *  is −100..100 ints, gradient-map stop locations are already 0..1. */
function mapPsdAdjustment(adj: PsdAdjustment, name: string, notes: string[]): Adjustment | null {
  const rgbOf = (c: { r?: number; g?: number; b?: number } | undefined): [number, number, number] | null =>
    c && c.r !== undefined && c.g !== undefined && c.b !== undefined
      ? [Math.round(c.r), Math.round(c.g), Math.round(c.b)]
      : null;
  switch (adj.type) {
    case 'levels': {
      const ch = adj.rgb;
      if (!ch) return null;
      const result: Adjustment = {
        type: 'levels',
        inBlack: Math.max(0, Math.min(254, ch.shadowInput)),
        inWhite: Math.max(ch.shadowInput + 1, Math.min(255, ch.highlightInput)),
        gamma: Math.max(0.01, Math.min(10, ch.midtoneInput || 1)),
        outBlack: Math.max(0, Math.min(255, ch.shadowOutput)),
        outWhite: Math.max(0, Math.min(255, ch.highlightOutput)),
      };
      if (adj.red || adj.green || adj.blue) notes.push(`调整层 "${name}"：色阶的逐通道设置未导入（仅 RGB 主通道）`);
      return result;
    }
    case 'curves': {
      const ch = adj.rgb;
      if (!ch || ch.length < 2) return null;
      const points = [...ch]
        .sort((a, b) => a.input - b.input)
        .map((p) => ({ x: Math.max(0, Math.min(255, p.input)), y: Math.max(0, Math.min(255, p.output)) }));
      const deduped = points.filter((p, i) => i === 0 || p.x !== points[i - 1].x);
      if (deduped.length < 2) return null;
      if (adj.red || adj.green || adj.blue) notes.push(`调整层 "${name}"：曲线的逐通道设置未导入（仅 RGB 主通道）`);
      return { type: 'curves', points: deduped.slice(0, 32) };
    }
    case 'exposure': {
      if (adj.offset || (adj.gamma && adj.gamma !== 1)) {
        notes.push(`调整层 "${name}"：曝光的偏移/灰度系数未导入（仅曝光档位）`);
      }
      return { type: 'exposure', exposure: Math.max(-10, Math.min(10, adj.exposure ?? 0)) };
    }
    case 'invert':
      return { type: 'invert' };
    case 'hue/saturation': {
      const m = adj.master;
      if (!m) return null;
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
      if ((adj.yellows ?? 0) || (adj.cyans ?? 0) || (adj.magentas ?? 0) || adj.useTint) {
        notes.push(`调整层 "${name}"：黑白调整的副色（黄/青/洋红）与色调未导入`);
      }
      // PS 的百分数权重归一化为和 1（compo 的黑白是加权和；PS 默认
      // reds 40/greens 60/blues 20 ≈ 0.33/0.5/0.17，接近亮度权重）
      const reds = adj.reds ?? 40;
      const greens = adj.greens ?? 60;
      const blues = adj.blues ?? 20;
      const sum = reds + greens + blues;
      const [r, g, b] = sum > 0 ? [reds / sum, greens / sum, blues / sum] : [0.3, 0.59, 0.11];
      return { type: 'black-white', red: r, green: g, blue: b };
    }
    case 'gradient map': {
      if (adj.gradientType === 'noise') {
        notes.push(`调整层 "${name}"：杂色渐变映射未导入（仅实色渐变）`);
        return null;
      }
      const stops = (adj.colorStops ?? [])
        .map((s) => ({ pos: Math.max(0, Math.min(1, s.location)), color: rgbOf(s.color as { r?: number; g?: number; b?: number }) }))
        .filter((s): s is { pos: number; color: [number, number, number] } => s.color !== null)
        .sort((a, b) => a.pos - b.pos)
        .filter((s, i, arr) => i === 0 || s.pos !== arr[i - 1].pos);
      if (stops.length < 2) return null;
      return { type: 'gradient-map', stops, reversed: adj.reverse || undefined };
    }
    default:
      return null; // caller notes the unmapped type
  }
}

/** Flattens an ag-psd tree into compo layers (bottom-to-top flat array with
 *  parentId links). psd layer pixels are canvas-sized with offsets — the
 *  offset becomes the compo transform. */
export function convertPsd(
  psd: Psd,
  fileName: string,
  rasterOf: (layer: PsdLayer) => ConvertedRaster | null,
  shapeRasterOf?: (shape: LayerShape, width: number, height: number) => string,
  maskOf?: (layer: PsdLayer) => string | null,
): {
  manifest: Manifest;
  layerAssets: Array<{ id: string; dataUrl?: string; maskDataUrl?: string }>;
  report: ConversionReport;
} {
  const report: ConversionReport = { file: fileName, layersCreated: 0, groupsCreated: 0, masksImported: 0, notes: [] };
  const layerAssets: Array<{ id: string; dataUrl?: string; maskDataUrl?: string }> = [];
  const layers: Layer[] = [];
  let counter = 0;

  const walk = (children: PsdLayer[], parentId: string | null): void => {
    // ag-psd trees are top-first; compo is bottom-to-top → reverse
    for (const child of [...children].reverse()) {
      const id = `psd${String(counter++).padStart(3, '0')}`;
      if (child.children !== undefined) {
        layers.push({ id, name: child.name || `组 ${id}`, kind: 'image', isGroup: true, parentId: parentId ?? undefined });
        report.groupsCreated++;
        walk(child.children, id);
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
        const mapped = mapPsdAdjustment(adj, child.name ?? id, report.notes);
        if (mapped) {
          const layer: Layer = {
            id,
            name: child.name || `调整 ${id}`,
            kind: 'adjustment',
            adjustment: mapped,
            visible: child.hidden !== true,
            // adjustment-layer opacity is the adjustment strength
            opacity: child.opacity ?? 1,
            parentId: parentId ?? undefined,
          };
          const maskDataUrl = maskOf?.(child) ?? null;
          if (maskDataUrl) {
            layer.mask = { file: `images/${id}.mask.png`, enabled: true, linked: true };
            report.masksImported++;
          } else if (child.mask && !maskOf) {
            report.notes.push(`调整层 "${child.name}" 的蒙版未导入`);
          }
          layers.push(layer);
          layerAssets.push({ id, ...(maskDataUrl ? { maskDataUrl } : {}) });
          report.layersCreated++;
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
        const shape: LayerShape = { kind: 'rect', x0: 0, y0: 0, x1: w, y1: h, color };
        layers.push({
          id,
          name: child.name || `填充 ${id}`,
          kind: 'image',
          imageFile: `images/${id}.png`,
          visible: child.hidden !== true,
          opacity: child.opacity ?? 1,
          transform: { x: left, y: top, width: w, height: h },
          shape,
          parentId: parentId ?? undefined,
        });
        layerAssets.push({ id, dataUrl: shapeRasterOf(shape, w, h) });
        report.layersCreated++;
        report.notes.push(`填充层 "${child.name}" → 可编辑形状图层`);
        continue;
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
        parentId: parentId ?? undefined,
      };
      const blend = BLEND_MAP[child.blendMode ?? 'normal'];
      if (blend && blend !== 'normal') layer.blendMode = blend as never;
      else if (child.blendMode && !blend) report.notes.push(`图层 "${child.name}" 的混合模式 "${child.blendMode}" 映射为 normal`);
      const left = child.left ?? 0;
      const top = child.top ?? 0;
      if (left !== 0 || top !== 0 || raster.width !== psd.width || raster.height !== psd.height) {
        layer.transform = { x: left, y: top, width: raster.width, height: raster.height };
      }
      if (raster.maskDataUrl) {
        layer.mask = { file: `images/${id}.mask.png`, enabled: true, linked: true };
        report.masksImported++;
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
      report.layersCreated++;
    }
  };
  walk(psd.children ?? [], null);

  const manifest: Manifest = {
    format: 'compo-project',
    version: 2,
    canvas: { width: psd.width, height: psd.height },
    layers,
  };
  return { manifest, layerAssets, report };
}
