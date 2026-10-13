/**
 * Node-side renderer: loads assets with @napi-rs/canvas and runs the shared
 * compositor core (compose.ts). The browser editor uses the same core with an
 * HTMLCanvasElement platform, so editor preview and this render agree.
 */
import { deflateSync } from 'node:zlib';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { resolve } from 'node:path';
import { compose, type AssetMap } from './compose.js';
import type { Manifest } from './types.js';
import type { LoadedProject } from './loader.js';

const platform = { createCanvas };

async function preloadAssets(project: LoadedProject): Promise<AssetMap> {
  const wanted = new Set<string>();
  for (const layer of project.manifest.layers) {
    if (layer.kind === 'image' && layer.imageFile) wanted.add(layer.imageFile);
    if (layer.mask?.enabled && layer.mask.file) wanted.add(layer.mask.file);
    if (layer.effects?.patternOverlay?.patternFile) wanted.add(layer.effects.patternOverlay.patternFile);
  }
  const map: AssetMap = new Map();
  for (const file of wanted) {
    map.set(file, await loadImage(resolve(project.root, file)));
  }
  return map;
}

/** Renders to a live canvas (probe/stats callers want pixels, not PNG). */
export async function renderProjectCanvas(project: LoadedProject): Promise<Canvas> {
  const assets = await preloadAssets(project);
  return compose(project.manifest, assets, platform) as Canvas;
}

/** Renders and encodes to PNG bytes. */
export async function renderProjectPng(project: LoadedProject): Promise<Buffer> {
  const canvas = await renderProjectCanvas(project);
  return await canvas.encode('png');
}

/** Renders and encodes as a one-page PDF (pixels → points, 72 dpi). */
export async function renderProjectPdf(project: LoadedProject): Promise<Buffer> {
  const canvas = await renderProjectCanvas(project);
  const { encodePdf } = await import('./pdf.js');
  const data = canvas.getContext('2d').getImageData(0, 0, canvas.width, canvas.height).data;
  const bytes = await encodePdf(data, canvas.width, canvas.height, async (u8) =>
    new Uint8Array(deflateSync(u8)));
  return Buffer.from(bytes);
}

export type { Manifest };
