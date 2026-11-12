/**
 * Round-trip helper for scripts/rust-export-parity.mjs: imports a PSD
 * through the TS engine (ag-psd reader + convertPsd), materializes the
 * project, renders it, prints the render path.
 * Run: npx tsx scripts/export-roundtrip.ts <in.psd> <outDir> <render.png>
 */
import { mkdirSync, writeFileSync } from 'node:fs';
import { createCanvas } from '@napi-rs/canvas';
import { initializeCanvas, readPsd } from 'ag-psd';
initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);
import '../src/psd.js';
import { convertPsd } from '../src/psd.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { readFileSync } from 'node:fs';

const [, , inPsd, outDir, renderPath] = process.argv;
const buf = new Uint8Array(readFileSync(inPsd));
const psd = readPsd(buf, { skipLayerImageData: false, skipThumbnail: true, skipCompositeImageData: true, skipLinkedFilesData: false });
const toPng = (cv: { toDataURL: (f: string) => string }): string => cv.toDataURL('image/png');
const { manifest, layerAssets } = await convertPsd(psd as never, inPsd, (layer: { canvas?: unknown; mask?: { canvas?: unknown } }) => {
  const cv = layer.canvas as { width: number; height: number; toDataURL: (t: string) => string } | null;
  if (!cv) return null;
  const maskCanvas = layer.mask?.canvas as { toDataURL: (t: string) => string } | undefined;
  return {
    dataUrl: toPng(cv), width: cv.width, height: cv.height,
    maskDataUrl: maskCanvas ? toPng(maskCanvas) : undefined,
  };
}, (shape: { color?: number[] }, w: number, h: number) => {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  x.fillStyle = `rgb(${shape.color?.[0] ?? 0},${shape.color?.[1] ?? 0},${shape.color?.[2] ?? 0})`;
  x.fillRect(0, 0, w, h);
  return cv.toDataURL('image/png');
}, (layer: { mask?: { canvas?: unknown } }) => {
  const maskCanvas = layer.mask?.canvas as { toDataURL: (t: string) => string } | undefined;
  return maskCanvas ? toPng(maskCanvas) : null;
}, (rgba: Uint8ClampedArray, w: number, h: number) => {
  const cv = createCanvas(w, h);
  const ctx = cv.getContext('2d');
  const id = ctx.createImageData(w, h);
  id.data.set(rgba);
  ctx.putImageData(id, 0, 0);
  return cv.toDataURL('image/png');
}, buf);
mkdirSync(`${outDir}/images`, { recursive: true });
for (const a of layerAssets) {
  if (a.dataUrl) writeFileSync(`${outDir}/images/${a.id}.png`, Buffer.from(a.dataUrl.split(',')[1], 'base64'));
  if (a.maskDataUrl) writeFileSync(`${outDir}/images/${a.id}.mask.png`, Buffer.from(a.maskDataUrl.split(',')[1], 'base64'));
}
writeFileSync(`${outDir}/manifest.json`, JSON.stringify(manifest));
const rendered = await renderProjectPng(loadProject(outDir));
writeFileSync(renderPath, rendered);
console.log(renderPath);
