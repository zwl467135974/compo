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
import { readFileSync, statSync } from 'node:fs';
import { resolve } from 'node:path';
import { compose, TreeRenderer, type AssetMap, type DrawableImage } from './compose.js';
import { assertNoTimelineDeep } from './timeline.js';
import { throwIfCancelled } from './cancel.js';
import { composeDeep, planeToLinearFloat, planeToUint16, type DeepAsset } from './deepcompose.js';
import { decodePng16, encodePng16, pngInfo } from './png16.js';
import { readExr, writeExr } from './exr.js';
import { readDpx, writeDpx } from './dpx.js';
import { readHdr, writeHdr } from './hdr.js';
import { ditherQuantize, srgbEncoded } from './deepcore.js';
import type { Manifest } from './types.js';
import type { LoadedProject } from './loader.js';

const platform = { createCanvas };

/** PNG bytes → deep asset (straight sRGB float). */
async function png16ToAsset(png: Uint8Array, rows?: { rowStart: number; rowEnd: number }): Promise<DeepAsset> {
  const { rgba16, width, height, rowStart, virtualHeight } = await decodePng16(png, rows);
  const rgba = new Float32Array(rgba16.length);
  for (let i = 0; i < rgba16.length; i++) rgba[i] = rgba16[i] / 65535;
  return { width, height, rgba, rowStart, virtualHeight };
}

/** EXR bytes → deep asset: linear-light half floats → extended sRGB. */
async function exrToAsset(bytes: Uint8Array): Promise<DeepAsset> {
  const { rgba, width, height } = await readExr(bytes);
  const out = new Float32Array(rgba.length);
  for (let i = 0; i < rgba.length; i++) out[i] = srgbEncoded(rgba[i]);
  return { width, height, rgba: out };
}

/** DPX bytes → deep asset: printing-density log → linear → extended sRGB. */
function dpxToAsset(bytes: Uint8Array): DeepAsset {
  const { rgba, width, height } = readDpx(bytes);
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

/** Cross-render decode cache (mtime+size stamped, FIFO-evicted at ~512MB of
 *  file bytes): the watch loop stops re-decoding unchanged files across
 *  re-renders; one-shot renders are unaffected (they decode once anyway).
 *  Loaded assets are read-only downstream (compose draws them; the deep
 *  planes are copied out), so sharing them is pixel-neutral. */
const assetCache = new Map<string, { stamp: string; budgetBytes: number; deep: boolean; asset: unknown }>();
const ASSET_CACHE_BUDGET = 512 * 1024 * 1024;

async function loadAssetCached<T>(
  abs: string, deep: boolean, decode: (bytes: Uint8Array) => T | Promise<T>,
): Promise<T> {
  // bigint stat: ns-resolution stamps — an op that rewrites an asset twice
  // in one tick at the same byte size (setMask replacing a mask PNG) must
  // not collide into a stale cached plane
  const st = statSync(abs, { bigint: true });
  const stamp = `${st.mtimeMs}:${st.size}`;
  const hit = assetCache.get(abs);
  if (hit && hit.stamp === stamp) {
    assetCache.delete(abs);
    assetCache.set(abs, hit); // refresh the FIFO position
    return hit.asset as T;
  }
  const bytes = readFileSync(abs);
  // deep planes are up to ×8 the file bytes (16-bit RGBA vs compressed);
  // the budget is approximate — FIFO keeps the ceiling soft
  const asset = await decode(new Uint8Array(bytes));
  assetCache.set(abs, { stamp, budgetBytes: Number(st.size) * (deep ? 8 : 1), deep, asset });
  let total = 0;
  for (const v of assetCache.values()) total += v.budgetBytes;
  while (total > ASSET_CACHE_BUDGET && assetCache.size > 1) {
    const oldest = assetCache.keys().next().value as string;
    total -= assetCache.get(oldest)!.budgetBytes;
    assetCache.delete(oldest);
  }
  return asset;
}

/** Every manifest-referenced file the composites read (image files, masks,
 *  animation frames, pattern tiles). preloadAssetsDeep loads exactly this
 *  set; the probe cache keys its content stamps on it. */
export function renderInputFiles(manifest: Manifest): string[] {
  const wanted = new Set<string>();
  for (const layer of manifest.layers) {
    if (layer.kind === 'image' && layer.imageFile) wanted.add(layer.imageFile);
    // every animation frame must prewarm — playback and export pick any of them
    if (layer.kind === 'image' && layer.animation) for (const f of layer.animation.frames) wanted.add(f.file);
    if (layer.mask?.enabled && layer.mask.file) wanted.add(layer.mask.file);
    if (layer.effects?.patternOverlay?.patternFile) wanted.add(layer.effects.patternOverlay.patternFile);
  }
  // the spot channels' gray planes ride the composite as overprints — the
  // render inputs (and the probe cache's key) cover them
  for (const spot of manifest.spotChannels ?? []) wanted.add(spot.file);
  return [...wanted];
}

/** Loads 8-bit drawables plus any deep layer planes for a project. Decodes
 *  run sequentially: concurrent streaming inflates measured no wall-clock
 *  win on this stack (bench4 — the main-thread chunk dispatch serializes
 *  what the threadpool parallelizes), so the simplicity stays.
 *  `rowRanges` (file → [rowStart, rowEnd)) crops 16-bit PNG decodes to the
 *  rows a region probe actually samples — the streaming inflate aborts
 *  once the range is out and the rest of the image costs nothing. */
export async function preloadAssetsDeep(project: LoadedProject, rowRanges?: Map<string, { rowStart: number; rowEnd: number }>): Promise<{ assets: AssetMap; deepAssets: Map<string, DeepAsset> }> {
  const wanted = renderInputFiles(project.manifest);
  const assets: AssetMap = new Map();
  const deepAssets = new Map<string, DeepAsset>();
  for (const file of wanted) {
    await loadOneAsset(file, project.root, assets, deepAssets, rowRanges);
  }
  return { assets, deepAssets };
}

async function loadOneAsset(file: string, root: string, assets: AssetMap, deepAssets: Map<string, DeepAsset>, rowRanges?: Map<string, { rowStart: number; rowEnd: number }>): Promise<void> {
  throwIfCancelled();
  const abs = resolve(root, file);
  const lower = file.toLowerCase();
  if (lower.endsWith('.exr')) {
    deepAssets.set(file, await loadAssetCached(abs, true, (b) => exrToAsset(b)));
    return;
  }
  if (lower.endsWith('.hdr')) {
    deepAssets.set(file, await loadAssetCached(abs, true, (b) => hdrToAsset(b)));
    return;
  }
  if (lower.endsWith('.dpx')) {
    deepAssets.set(file, await loadAssetCached(abs, true, (b) => dpxToAsset(b)));
    return;
  }
  // the 16-bit sniff needs the bytes — a stamp-matching cached entry skips
  // even that read by remembering which kind it decoded into
  const st = statSync(abs, { bigint: true });
  const stamp = `${st.mtimeMs}:${st.size}`;
  const cached = assetCache.get(abs);
  if (cached?.stamp === stamp) {
    if (cached.deep) deepAssets.set(file, cached.asset as DeepAsset);
    else assets.set(file, cached.asset as DrawableImage);
    return;
  }
  const info = pngInfo(new Uint8Array(readFileSync(abs)));
  if (info && info.bitDepth === 16) {
    deepAssets.set(file, await loadAssetCached(abs, true, (b) => png16ToAsset(b, rowRanges?.get(file))));
    return;
  }
  assets.set(file, await loadAssetCached(abs, false, (b) => loadImage(b)));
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
export async function renderProjectCanvas(project: LoadedProject, frame?: number): Promise<Canvas> {
  await ensureCrt(project.manifest);
  if (project.manifest.timeline) {
    const { assertNoTimelineDeep, applyTimelineFrame, pathSamplerOf } = await import('./timeline.js');
    assertNoTimelineDeep(project.manifest, 'still render');
    // the v7 determinism convention: stills pose frame 0 unless asked
    applyTimelineFrame(project.manifest, frame ?? 0, pathSamplerOf(project.manifest.paths));
  }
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
export async function renderProjectPng(project: LoadedProject, depth: 8 | 16 = 8, frame?: number): Promise<Buffer> {
  if (depth === 16) {
    const plane = await renderProjectDeep(project);
    return Buffer.from(await encodePng16(planeToUint16(plane), project.manifest.canvas.width, project.manifest.canvas.height));
  }
  const canvas = await renderProjectCanvas(project, frame);
  return await canvas.encode('png');
}

/** Renders and encodes as an RGB JPEG (the 白底图 listing-deliverable
 *  format). JPEG has no alpha, so the composite flattens over white — the
 *  Photoshop save-a-JPG habit — with --quality 1-100. */
export async function renderProjectJpg(project: LoadedProject, quality = 90, frame?: number): Promise<Buffer> {
  const src = await renderProjectCanvas(project, frame);
  const flat = createCanvas(src.width, src.height);
  const fx = flat.getContext('2d');
  fx.fillStyle = '#ffffff';
  fx.fillRect(0, 0, src.width, src.height);
  fx.drawImage(src, 0, 0);
  return Buffer.from(await flat.encode('jpeg', quality));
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

/** Renders and encodes as a DPX (10-bit printing-density log — the film
 *  exchange framing the real scans carry). */
export async function renderProjectDpx(project: LoadedProject): Promise<Buffer> {
  const plane = await renderProjectDeep(project);
  return Buffer.from(writeDpx(planeToLinearFloat(plane), project.manifest.canvas.width, project.manifest.canvas.height));
}

/** Renders the document's animation to a GIF. The timeline is the topmost
 *  visible animated layer; every other animated layer holds `picks` (its
 *  playhead — 0 for the CLI). Frames are the 8-bit composite; deep
 *  documents composite each frame through the float walk (the cloned
 *  manifest pins every animated layer to its picked frame's file) and
 *  dither to the frame's 8-bit view — the deep PNG export's own path. */
export async function renderProjectGif(project: LoadedProject, picks?: Map<string, number>): Promise<Buffer> {
  const m = project.manifest;
  // v12 document timeline first: keyframe layers pose per frame, v7
  // frame-swap layers ride along at t
  if (m.timeline) {
    assertNoTimelineDeep(m, 'GIF export');
    await ensureCrt(m);
    const { assets, deepAssets } = await preloadAssetsDeep(project);
    if (deepAssets.size > 0) throw new Error('GIF export: the v12 timeline is not supported on deep documents yet');
    const { encodeGif } = await import('./gif.js');
    const { applyTimelineFrame, pathSamplerOf, frameT, timelineFramePick } = await import('./timeline.js');
    const samplePath = pathSamplerOf(m.paths);
    const n = m.timeline.frameCount;
    const delayMs = Math.min(655350, Math.max(20, Math.round(1000 / m.timeline.fps)));
    const allPicks = new Map<string, number>();
    let curFrame = 0;
    const renderer = new TreeRenderer(m, assets, platform, {
      animationFrame: (l) => (l.animation && m.timeline ? timelineFramePick(l, frameT(m, curFrame)) : allPicks.get(l.id) ?? 0),
    });
    const cv = createCanvas(m.canvas.width, m.canvas.height);
    const ctx = cv.getContext('2d');
    const out: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
    for (let k = 0; k < n; k++) {
      curFrame = k;
      const t = frameT(m, k);
      const touched = applyTimelineFrame(m, k, samplePath);
      for (const id of touched) renderer.invalidate(id);
      for (const l of m.layers) if (l.animation) renderer.invalidate(l.id);
      ctx.clearRect(0, 0, cv.width, cv.height);
      renderer.renderTo(ctx as never);
      out.push({ rgba: new Uint8ClampedArray(ctx.getImageData(0, 0, cv.width, cv.height).data), delayMs });
    }
    return Buffer.from(encodeGif(cv.width, cv.height, out, { loopCount: m.timeline.loopCount }));
  }
  const timeline = [...m.layers].reverse().find((l) => l.animation && l.visible !== false);
  if (!timeline?.animation) throw new Error('GIF 导出需要动画图层（先导入一个 GIF）');
  await ensureCrt(m);
  const { assets, deepAssets } = await preloadAssetsDeep(project);
  const { encodeGif } = await import('./gif.js');
  const allPicks = picks ?? new Map<string, number>();
  const out: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
  const W = m.canvas.width;
  const H = m.canvas.height;
  if (deepAssets.size > 0) {
    for (let k = 0; k < timeline.animation.frames.length; k++) {
      const frame = structuredClone(m);
      for (const l of frame.layers) {
        if (l.kind === 'image' && l.animation) {
          const pick = Math.min(l.animation.frames.length - 1, allPicks.get(l.id) ?? (l.id === timeline.id ? k : 0));
          l.imageFile = l.animation.frames[pick].file;
        }
      }
      const plane = composeDeep(frame, assets, deepAssets, platform);
      out.push({ rgba: new Uint8ClampedArray(ditherQuantize(plane, W, H)), delayMs: timeline.animation.frames[k].delayMs });
    }
    return Buffer.from(encodeGif(W, H, out, { loopCount: timeline.animation.loopCount }));
  }
  const renderer = new TreeRenderer(m, assets, platform, {
    animationFrame: (l) => allPicks.get(l.id) ?? 0,
  });
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  for (let k = 0; k < timeline.animation.frames.length; k++) {
    allPicks.set(timeline.id, k);
    for (const l of m.layers) if (l.animation) renderer.invalidate(l.id);
    ctx.clearRect(0, 0, cv.width, cv.height);
    renderer.renderTo(ctx as never);
    out.push({ rgba: new Uint8ClampedArray(ctx.getImageData(0, 0, cv.width, cv.height).data), delayMs: timeline.animation.frames[k].delayMs });
  }
  return Buffer.from(encodeGif(cv.width, cv.height, out, { loopCount: timeline.animation.loopCount }));
}

/** Renders the document's animation to APNG — the same frames the GIF path
 *  assembles (v12 timeline first, else the topmost v7 frame-swap layer), in
 *  full-color RGBA instead of the GIF's 256-color palette. */
export async function renderProjectApng(project: LoadedProject): Promise<Buffer> {
  const m = project.manifest;
  const { encodeApng } = await import('./apng.js');
  if (m.timeline) {
    assertNoTimelineDeep(m, 'APNG export');
    await ensureCrt(m);
    const { assets, deepAssets } = await preloadAssetsDeep(project);
    if (deepAssets.size > 0) throw new Error('APNG export: the v12 timeline is not supported on deep documents yet');
    const { applyTimelineFrame, pathSamplerOf, frameT, timelineFramePick } = await import('./timeline.js');
    const samplePath = pathSamplerOf(m.paths);
    const n = m.timeline.frameCount;
    const delayMs = Math.min(65535, Math.max(20, Math.round(1000 / m.timeline.fps)));
    const allPicks = new Map<string, number>();
    let curFrame = 0;
    const renderer = new TreeRenderer(m, assets, platform, {
      animationFrame: (l) => (l.animation && m.timeline ? timelineFramePick(l, frameT(m, curFrame)) : allPicks.get(l.id) ?? 0),
    });
    const cv = createCanvas(m.canvas.width, m.canvas.height);
    const ctx = cv.getContext('2d');
    const out: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
    for (let k = 0; k < n; k++) {
      curFrame = k;
      const touched = applyTimelineFrame(m, k, samplePath);
      for (const id of touched) renderer.invalidate(id);
      for (const l of m.layers) if (l.animation) renderer.invalidate(l.id);
      ctx.clearRect(0, 0, cv.width, cv.height);
      renderer.renderTo(ctx as never);
      out.push({ rgba: new Uint8ClampedArray(ctx.getImageData(0, 0, cv.width, cv.height).data), delayMs });
    }
    return Buffer.from(encodeApng(cv.width, cv.height, out, { loopCount: m.timeline.loopCount }));
  }
  // the v7 frame-swap path
  const timeline = [...m.layers].reverse().find((l) => l.animation && l.visible !== false);
  if (!timeline?.animation) throw new Error('APNG 导出需要动画（v12 timeline 或 v7 帧动画图层）');
  await ensureCrt(m);
  const { assets, deepAssets } = await preloadAssetsDeep(project);
  if (deepAssets.size > 0) throw new Error('APNG export: deep documents ride the GIF path (dithered) for now');
  const allPicks = new Map<string, number>();
  const renderer = new TreeRenderer(m, assets, platform, {
    animationFrame: (l) => allPicks.get(l.id) ?? 0,
  });
  const cv = createCanvas(m.canvas.width, m.canvas.height);
  const ctx = cv.getContext('2d');
  const out: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
  for (let k = 0; k < timeline.animation.frames.length; k++) {
    allPicks.set(timeline.id, k);
    for (const l of m.layers) if (l.animation) renderer.invalidate(l.id);
    ctx.clearRect(0, 0, cv.width, cv.height);
    renderer.renderTo(ctx as never);
    out.push({ rgba: new Uint8ClampedArray(ctx.getImageData(0, 0, cv.width, cv.height).data), delayMs: timeline.animation.frames[k].delayMs });
  }
  return Buffer.from(encodeApng(cv.width, cv.height, out, { loopCount: timeline.animation.loopCount }));
}

/** Renders flattened (over white) and separates to ink bytes (4 per pixel,
 *  0 = no ink) — the shared step of every CMYK export. */
export async function separateCmykInks(project: LoadedProject, profilePathOrName: string): Promise<{ inks: Uint8Array; w: number; h: number; profile: string }> {
  const { loadCmykProfile } = await import('./cmyk-node.js');
  const { rgbToInks } = await import('./cmyk.js');
  const { name, profile } = loadCmykProfile(profilePathOrName);
  const canvas = await renderProjectCanvas(project);
  const w = canvas.width, h = canvas.height;
  const ctx = canvas.getContext('2d');
  const d = ctx.getImageData(0, 0, w, h).data;
  const inks = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) {
    // flatten over paper white: ink has no transparency
    const a = d[i * 4 + 3] / 255;
    const r = d[i * 4] * a + 255 * (1 - a);
    const g = d[i * 4 + 1] * a + 255 * (1 - a);
    const b = d[i * 4 + 2] * a + 255 * (1 - a);
    const [c, m, y, k] = rgbToInks(profile, r, g, b);
    inks[i * 4] = Math.round(c * 2.55);
    inks[i * 4 + 1] = Math.round(m * 2.55);
    inks[i * 4 + 2] = Math.round(y * 2.55);
    inks[i * 4 + 3] = Math.round(k * 2.55);
  }
  return { inks, w, h, profile: name };
}

/** Renders flattened (over white) and separates to CMYK ink percentages
 *  through the profile — the print export (relative colorimetric). */
export async function renderProjectCmyk(project: LoadedProject, profilePathOrName: string): Promise<{ bytes: Buffer; profile: string; inks: Uint8Array }> {
  const { writeTiffCmyk } = await import('./tiff.js');
  const { inks, w, h, profile } = await separateCmykInks(project, profilePathOrName);
  return { bytes: Buffer.from(writeTiffCmyk(inks, w, h)), profile, inks };
}

/** The CMYK JPEG export: ink bytes through the Adobe CMYK encoder. */
export async function renderProjectCmykJpeg(project: LoadedProject, profilePathOrName: string, quality = 90): Promise<{ bytes: Buffer; profile: string }> {
  const { encodeCmykJpeg } = await import('./jpeg.js');
  const { inks, w, h, profile } = await separateCmykInks(project, profilePathOrName);
  return { bytes: Buffer.from(encodeCmykJpeg(inks, w, h, quality)), profile };
}

/** The print PDF: one page holding the separated image as a DCTDecode
 *  DeviceCMYK JPEG, exactly the bytes `render --cmyk-jpeg` writes. */
export async function renderProjectPdfCmyk(project: LoadedProject, profilePathOrName: string, quality = 90): Promise<{ bytes: Buffer; profile: string }> {
  const { encodeCmykJpeg } = await import('./jpeg.js');
  const { encodePdfDct } = await import('./pdf.js');
  const { inks, w, h, profile } = await separateCmykInks(project, profilePathOrName);
  return { bytes: Buffer.from(encodePdfDct(encodeCmykJpeg(inks, w, h, quality), w, h, true)), profile };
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
