/**
 * Node-side renderer: loads assets with @napi-rs/canvas and runs the shared
 * compositor core (compose.ts). The browser editor uses the same core with an
 * HTMLCanvasElement platform, so editor preview and this render agree.
 *
 * Deep color (v5): a document whose layer images include 16-bit PNGs or EXR
 * files composites through the pure-TS float pipeline (deepcompose.ts). The
 * 8-bit canvas path — and its cross-target parity — is untouched; the deep
 * path is identical code on both targets by construction.
 */
import { deflateSync } from 'node:zlib';
import { createCanvas, loadImage, type Canvas } from '@napi-rs/canvas';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { compose, type AssetMap } from './compose.js';
import { composeDeep, planeToLinearFloat, planeToUint16, type DeepAsset } from './deepcompose.js';
import { decodePng16, encodePng16, pngInfo } from './png16.js';
import { readExr, writeExr } from './exr.js';
import { readHdr, writeHdr } from './hdr.js';
import { ditherQuantize, srgbEncoded } from './deepcore.js';
import type { Manifest } from './types.js';
import type { LoadedProject } from './loader.js';

const platform = { createCanvas };

/** PNG bytes → deep asset (straight sRGB float). */
async function png16ToAsset(png: Uint8Array): Promise<DeepAsset> {
  const { rgba16, width, height } = await decodePng16(png);
  const rgba = new Float32Array(rgba16.length);
  for (let i = 0; i < rgba16.length; i++) rgba[i] = rgba16[i] / 65535;
  return { width, height, rgba };
}

/** EXR bytes → deep asset: linear-light half floats → extended sRGB. */
async function exrToAsset(bytes: Uint8Array): Promise<DeepAsset> {
  const { rgba, width, height } = await readExr(bytes);
  const out = new Float32Array(rgba.length);
  for (let i = 0; i < rgba.length; i++) out[i] = srgbEncoded(rgba[i]);
  return { width, height, rgba: out };
}

/** Radiance .hdr bytes → deep asset: linear RGBE → extended sRGB. */
function hdrToAsset(bytes: Uint8Array): DeepAsset {
  const { rgba, width, height } = readHdr(bytes);
  const out = new Float32Array(rgba.length);
  for (let i = 0; i < rgba.length; i++) out[i] = srgbEncoded(rgba[i]);
  return { width, height, rgba: out };
}

/** Loads 8-bit drawables plus any deep layer planes for a project. */
export async function preloadAssetsDeep(project: LoadedProject): Promise<{ assets: AssetMap; deepAssets: Map<string, DeepAsset> }> {
  const wanted = new Set<string>();
  for (const layer of project.manifest.layers) {
    if (layer.kind === 'image' && layer.imageFile) wanted.add(layer.imageFile);
    if (layer.mask?.enabled && layer.mask.file) wanted.add(layer.mask.file);
    if (layer.effects?.patternOverlay?.patternFile) wanted.add(layer.effects.patternOverlay.patternFile);
  }
  const assets: AssetMap = new Map();
  const deepAssets = new Map<string, DeepAsset>();
  for (const file of wanted) {
    const bytes = readFileSync(resolve(project.root, file));
    const info = pngInfo(new Uint8Array(bytes));
    if (info && info.bitDepth === 16) {
      deepAssets.set(file, await png16ToAsset(new Uint8Array(bytes)));
      continue;
    }
    if (file.toLowerCase().endsWith('.exr')) {
      deepAssets.set(file, await exrToAsset(new Uint8Array(bytes)));
      continue;
    }
    if (file.toLowerCase().endsWith('.hdr')) {
      deepAssets.set(file, hdrToAsset(new Uint8Array(bytes)));
      continue;
    }
    assets.set(file, await loadImage(bytes));
  }
  return { assets, deepAssets };
}

/** Loads the Camera Raw measured tables when the document uses them (the
 *  8-bit path's adjustment kernel reads them synchronously). */
async function ensureCrt(manifest: Manifest): Promise<void> {
  if (!manifest.layers.some((l) => l.kind === 'adjustment' && l.adjustment?.type === 'camera-raw')) return;
  const { ensureCrtTables } = await import('./crt-node.js');
  ensureCrtTables();
}

/** Renders to a live canvas (probe/stats callers want pixels, not PNG).
 *  Deep documents land on the canvas through the dithered quantizer — the
 *  8-bit view of the float composite. */
export async function renderProjectCanvas(project: LoadedProject): Promise<Canvas> {
  await ensureCrt(project.manifest);
  const { assets, deepAssets } = await preloadAssetsDeep(project);
  if (deepAssets.size > 0) {
    const plane = composeDeep(project.manifest, assets, deepAssets, platform);
    const cv = createCanvas(project.manifest.canvas.width, project.manifest.canvas.height);
    const ctx = cv.getContext('2d');
    const id = ctx.createImageData(cv.width, cv.height);
    id.data.set(ditherQuantize(plane, cv.width, cv.height));
    ctx.putImageData(id as never, 0, 0);
    return cv;
  }
  return compose(project.manifest, assets, platform) as Canvas;
}

/** The full-precision float composite of a deep document (premultiplied,
 *  sRGB-encoded, HDR > 1) — probe's deep readout and deep export read here. */
export async function renderProjectDeep(project: LoadedProject): Promise<Float32Array> {
  await ensureCrt(project.manifest);
  const { assets, deepAssets } = await preloadAssetsDeep(project);
  return composeDeep(project.manifest, assets, deepAssets, platform);
}

/** Renders and encodes to PNG bytes. depth 8 (default) dithers; depth 16
 *  writes a 16-bit PNG (HDR clips to white). */
export async function renderProjectPng(project: LoadedProject, depth: 8 | 16 = 8): Promise<Buffer> {
  if (depth === 16) {
    const plane = await renderProjectDeep(project);
    return Buffer.from(await encodePng16(planeToUint16(plane), project.manifest.canvas.width, project.manifest.canvas.height));
  }
  const canvas = await renderProjectCanvas(project);
  return await canvas.encode('png');
}

/** Renders and encodes as linear-light half-float EXR (HDR preserved). */
export async function renderProjectExr(project: LoadedProject): Promise<Buffer> {
  const plane = await renderProjectDeep(project);
  return Buffer.from(await writeExr(planeToLinearFloat(plane), project.manifest.canvas.width, project.manifest.canvas.height));
}

/** Renders and encodes as Radiance .hdr (linear RGBE, HDR preserved). */
export async function renderProjectHdr(project: LoadedProject): Promise<Buffer> {
  const plane = await renderProjectDeep(project);
  return Buffer.from(writeHdr(planeToLinearFloat(plane), project.manifest.canvas.width, project.manifest.canvas.height));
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
