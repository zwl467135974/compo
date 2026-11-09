/**
 * 清理蒙版 (matte cleanup) — the editor's one-click entry for the cleanMatte
 * capability: kills desaturated dark semi-transparent residue and defringes
 * the rest from the nearest opaque color. The algorithm is the shared
 * cleanMattePixels (the cleanMatte op runs the identical function), baked
 * into the layer's raster in place with one history entry.
 */
import { cleanMattePixels, type CleanMatteOptions } from '../../src/paint/clean-matte.js';
import type { DocumentModel } from './document.js';

export async function applyCleanMatte(
  doc: DocumentModel,
  layerId: string,
  label = '清理蒙版',
  opts: CleanMatteOptions = {},
): Promise<boolean> {
  const layer = doc.layers.find((l) => l.id === layerId);
  const store = doc.getRaster(layerId);
  if (!layer || layer.kind !== 'image' || !store) return false;
  const before = doc.snapshot();
  const W = store.width;
  const H = store.height;
  const buf = new Uint8ClampedArray(W * H * 4);
  store.exportTo(buf, W);
  const res = cleanMattePixels(buf, W, H, opts);
  if (!res.killed && !res.defringed) return false; // nothing to clean — no history entry
  doc.pushManifestHistory(before, label);
  const cv = document.createElement('canvas');
  cv.width = W;
  cv.height = H;
  cv.getContext('2d')!.putImageData(new ImageData(buf, W, H), 0, 0);
  await doc.writeLayerPixels(layerId, cv.toDataURL('image/png'));
  doc.live.invalidateAll();
  doc.recompose();
  doc.notify();
  return true;
}
