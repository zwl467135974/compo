/**
 * PSD import — converts an ag-psd document into .compo layers. Dual-target:
 * the caller decodes rasters (browser: layer canvases; node: napi canvases
 * via ag-psd's initializeCanvas). The conversion report records everything
 * that did not map 1:1 — the report is part of the contract.
 */
import { readPsd, type Psd, type Layer as PsdLayer, type BlendMode } from 'ag-psd';
import type { Layer, LayerShape, Manifest } from './types.js';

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

/** Flattens an ag-psd tree into compo layers (bottom-to-top flat array with
 *  parentId links). psd layer pixels are canvas-sized with offsets — the
 *  offset becomes the compo transform. */
export function convertPsd(
  psd: Psd,
  fileName: string,
  rasterOf: (layer: PsdLayer) => ConvertedRaster | null,
  shapeRasterOf?: (shape: LayerShape, width: number, height: number) => string,
): { manifest: Manifest; layerAssets: Array<{ id: string; dataUrl: string; maskDataUrl?: string }>; report: ConversionReport } {
  const report: ConversionReport = { file: fileName, layersCreated: 0, groupsCreated: 0, masksImported: 0, notes: [] };
  const layerAssets: Array<{ id: string; dataUrl: string; maskDataUrl?: string }> = [];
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
