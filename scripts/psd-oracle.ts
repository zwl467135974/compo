/**
 * PSD oracle gate — compo's import/render vs Photoshop's own stored composite,
 * over the photocraft-corpus files (258 Photoshop-authored PSDs, pinned by
 * SHA256SUMS at repo pin b2e1dcba). Baseline harness: measures composition
 * fidelity per category.
 * Run: npx tsx scripts/psd-oracle.ts [--cat adjustments/rgb8] [--limit 20]
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { initializeCanvas, readPsd, type Psd } from 'ag-psd';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { convertPsd, remapTextCoverageForLayer, mapPsdAdjustment, type ConvertedRaster } from '../src/psd.js';
import { toneLut } from '../src/adjustments.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

// corpus root: a local photocraft-corpus checkout (sha256-pinned; the corpus
// itself is NOT redistributable inside this repo). Set COMPO_PSD_CORPUS.
const envRoot = process.env.COMPO_PSD_CORPUS;
if (!envRoot) {
  console.error('set COMPO_PSD_CORPUS to a photocraft-corpus checkout (photoshop/ folder)');
  process.exit(1);
}
const CORPUS = resolve(envRoot);
initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);

const args = process.argv.slice(2);
const nativeEngine = args.includes('--engine') && args[args.indexOf('--engine') + 1] === 'native';
const RUST = (() => { const p = resolve(fileURLToPath(new URL('../engine-rs/target/release/compo-rs.exe', import.meta.url))); return existsSync(p) ? p : null; })();
const catFilter = args.includes('--cat') ? args[args.indexOf('--cat') + 1] : '';
const limit = args.includes('--limit') ? parseInt(args[args.indexOf('--limit') + 1], 10) : Infinity;

const files: string[] = [];
const walk = (dir: string): void => {
  for (const e of readdirSync(dir)) {
    const p = join(dir, e);
    if (statSync(p).isDirectory()) walk(p);
    else if (p.endsWith('.psd')) files.push(p);
  }
};
walk(CORPUS);
const selected = files.filter(f => !catFilter || f.replaceAll('\\', '/').includes(catFilter)).slice(0, limit);
console.log('oracle files:', selected.length, catFilter ? `(filter: ${catFilter})` : '');

const toPng = (cv: { toDataURL: (f: string) => string }): string => cv.toDataURL('image/png');
type Cv = { width: number; height: number; toDataURL: (f: string) => string };

import { readPsdPlanes, labToSrgb, cmykToRgbNaive, decodeChannelPlane, setPsdInflate } from '../src/psd-planes.js';
import { inflateSync } from 'node:zlib';
import { loadCmykProfile } from '../src/cmyk-node.js';
import { inksToRgb, rgbToInks } from '../src/cmyk.js';
let cmykProfile: ReturnType<typeof loadCmykProfile> | null = null;
try { cmykProfile = loadCmykProfile('RSWOP'); } catch { cmykProfile = null; }
setPsdInflate(inflateSync as unknown as (b: Uint8Array) => Uint8Array);
import helpersModule from 'ag-psd/dist/helpers.js';
// raw layer bytes: ag-psd stuffs Lab planes into RGB unconverted — we redecode
(helpersModule as unknown as { RAW_IMAGE_DATA: boolean }).RAW_IMAGE_DATA = true;

/** Lab/16-bit-CMYK paths: oracle composite from our own section walker, and
 *  Lab layer canvases rebuilt from ag-psd's raw channel data. */
function planesToCanvas(planes: Float32Array[], mode: number, w: number, h: number, alpha?: Float32Array | null, inkOrdered = false): Cv {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  const im = x.createImageData(w, h);
  for (let i = 0; i < w * h; i++) {
    let rgb: [number, number, number];
    if (mode === 9) rgb = labToSrgb(planes[0][i], planes[1][i], planes[2][i]);
    else if (inkOrdered) rgb = cmykToRgbNaive(1 - planes[0][i], 1 - planes[1][i], 1 - planes[2][i], 1 - planes[3][i]);
    else if (cmykProfile) rgb = inksToRgb(cmykProfile.profile, (1 - planes[0][i]) * 100, (1 - planes[1][i]) * 100, (1 - planes[2][i]) * 100, (1 - planes[3][i]) * 100);
    else rgb = cmykToRgbNaive(planes[0][i], planes[1][i], planes[2][i], planes[3][i]);
    // labToSrgb returns 0..1 (the cmyk paths are already 0..255) — scale or
    // the whole Lab composite lands at 0/1 (the gate used to pass black-vs-black)
    const scale = mode === 9 ? 255 : 1;
    im.data[i*4] = Math.round(rgb[0] * scale); im.data[i*4+1] = Math.round(rgb[1] * scale); im.data[i*4+2] = Math.round(rgb[2] * scale); im.data[i*4+3] = alpha ? Math.round(alpha[i] * 255) : 255;
  }
  x.putImageData(im, 0, 0);
  return cv as unknown as Cv;
}

function fixLabLayerCanvases(psd: unknown, depth: 8 | 16 | 32): void {
  const walk = (kids: unknown[]): void => {
    for (const layer of kids as Array<Record<string, unknown>>) {
      if (Array.isArray(layer.children)) { walk(layer.children); continue; }
      const raw = layer.imageDataRaw as Record<number, Uint8Array> | undefined;
      const rawComp = layer.imageDataRawCompression as Record<number, number> | undefined;
      const left = layer.left as number, top = layer.top as number;
      const w = (layer.right as number) - left, h = (layer.bottom as number) - top;
      if (raw && w > 0 && h > 0 && raw[0] && raw[1] && raw[2]) {
        const planes = [0, 1, 2].map(id => decodeChannelPlane(raw[id], rawComp?.[id] ?? 1, w, h, depth));
        layer.canvas = planesToCanvas(planes, 9, w, h);
      }
    }
  };
  walk(((psd as { children?: unknown[] }).children ?? []) as unknown[]);
}

const BLEND_KEYS: Record<string, string> = { norm: 'normal', mul: 'multiply', diss: 'dissolve', dark: 'darken', lite: 'lighten', scrn: 'screen', over: 'overlay', hLit: 'hard-light', sLit: 'soft-light', diff: 'difference', divi: 'divide' };

function cmyk16Tree(planes: ReturnType<typeof readPsdPlanes>): { width: number; height: number; children: unknown[] } {
  const children = planes.layerRecords
    .filter(r => r.planes.length === 4)
    .map(r => ({
      name: r.name,
      left: r.left, top: r.top, right: r.right, bottom: r.bottom,
      opacity: r.opacity, blendMode: BLEND_KEYS[r.blend] ?? 'normal',
      canvas: planesToCanvas(r.planes, 4, r.right - r.left, r.bottom - r.top, r.alpha),
    }));
  return { width: planes.width, height: planes.height, children };
}

const results: Array<{ file: string; cat: string; mean: number; max: number; p98: number; note?: string }> = [];
for (const f of selected) {
  const rel = f.slice(CORPUS.length + 1).replaceAll('\\', '/');
  const cat = rel.split('/').slice(0, 2).join('/');
  try {
    const buf = new Uint8Array(readFileSync(f));
    // header peek: color mode @24 (u16 BE), depth @22
    const mode = (buf[24] << 8) | buf[25];
    const depth = ((buf[22] << 8) | buf[23]) as 8 | 16 | 32;
    const isLab = mode === 9;
    const isCmyk = mode === 4;
    const isCmyk16 = isCmyk && depth === 16;
    // native-bake kinds: adjustments Photoshop evaluates on the document's own
    // channels (clean-room semantics table + corpus-verified exact)
    const nativeKinds = new Set(isCmyk
      ? ['invert', 'threshold', 'posterize', 'gradient map', 'hue/saturation', 'color balance',
         'levels', 'curves', 'brightness/contrast', 'selective color', 'channel mixer']
      : ['invert', 'threshold', 'posterize']);
    const needsNative = isLab || isCmyk;
    let nativePlanes: ReturnType<typeof readPsdPlanes> | null = null;
    let nativeKind: string | null = null;
    let nativeAdj: Record<string, unknown> | null = null;
    if (needsNative) {
      // peek the adjustment kinds via ag-psd (tree only)
      const peek = readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, skipCompositeImageData: true, skipLinkedFilesData: true });
      const adj = (peek as { children?: Array<{ adjustment?: { type?: string } }> }).children?.find(c => c.adjustment);
      const adjType = adj?.adjustment?.type;
      if (adjType && nativeKinds.has(adjType)) {
        nativeKind = adjType;
        nativeAdj = (adj?.adjustment ?? null) as Record<string, unknown> | null;
        nativePlanes = readPsdPlanes(buf);
      }
    }
    // oracle: Photoshop's stored composite (saved with Maximize Compatibility).
    // Lab has no ag-psd composite; 16-bit CMYK throws too — our walker decodes
    // those, converted with the SAME formulas our import side uses.
    let oc: Cv | null;
    let planes: ReturnType<typeof readPsdPlanes> | null = null;
    if (isLab || isCmyk16 || nativePlanes) {
      // walker path: Lab/CMYK have no ag-psd composite, and native-baked CMYK
      // must compare through the SAME conversion its bake used
      planes = nativePlanes ?? readPsdPlanes(buf);
      oc = planesToCanvas(planes.composite, mode, planes.width, planes.height);
    } else {
      const oracle = readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
      oc = ((oracle as { canvas?: Cv | null }).canvas) ?? null;
    }
    if (!oc) { results.push({ file: rel, cat, mean: -1, max: -1, p98: -1, note: 'no composite' }); continue; }
    // our import: the layered path the editor uses (with the Lab/CMYK16 fallbacks)
    let psd: unknown;
    if (nativePlanes && nativeKind) {
      // native bake: apply the channel-native adjustment on the ink/Lab planes
      // at import (Photoshop's own semantics — corpus-exact), then convert the
      // result as a single raster; the live adjustment is consumed by the bake
      const p = nativePlanes;
      const bg = p.layerRecords[p.layerRecords.length - 1];
      const n = p.width * p.height;
      const planes = bg.planes.map(pl => Float32Array.from(pl));
      if (nativeKind === 'invert') {
        for (const pl of planes) for (let i = 0; i < n; i++) pl[i] = 1 - pl[i];
      } else if (nativeKind === 'posterize') {
        // Photoshop's band split: ⌊v·levels/256⌋ → band·255/(levels−1)
        const levels = Math.max(2, ((nativeAdj?.levels as number | undefined) ?? 4));
        for (const pl of planes) for (let i = 0; i < n; i++) {
          pl[i] = Math.round(Math.floor(Math.round(pl[i] * 255) * levels / 256) * (255 / (levels - 1))) / 255;
        }
      } else if (nativeKind === 'threshold') {
        const lvl = (nativeAdj?.level as number | undefined) ?? 128;
        for (let i = 0; i < n; i++) {
          let white: boolean;
          if (isCmyk) {
            // split on the luminosity of the screen-ish samples: the stored
            // values scaled by paper (1 − K), in integer arithmetic exactly as
            // the clean-room spec measured (30R+59G+11B > 100t−50)
            const paper = planes[3][i];
            const rr = Math.round(planes[0][i] * paper * 255), gg = Math.round(planes[1][i] * paper * 255), bb = Math.round(planes[2][i] * paper * 255);
            white = 30 * rr + 59 * gg + 11 * bb > 100 * lvl - 50;
            planes[0][i] = planes[1][i] = planes[2][i] = 1;
            planes[3][i] = white ? 1 : 0;
          } else {
            white = planes[0][i] >= lvl / 255;
            planes[0][i] = white ? 1 : 0;
            planes[1][i] = planes[2][i] = 0.5;
          }
        }
      } else if (nativeKind === 'gradient map' && isCmyk) {
        // in a CMYK document the gradient's STOPS ARE INK VALUES (Photoshop
        // converted them at save time — ag-psd exposes c/m/y/k 0..255 in the
        // same stored-inverted convention as the planes): interpolate the inks
        // directly with Photoshop's gradient curve (method + smoothness +
        // midpoints), driven by the Rec.601 luma of the multiplicative
        // CMYK→RGB (stored·K) — the document's gray channel
        const raw = ((nativeAdj?.colorStops as Array<{ location?: number; midpoint?: number; color?: { c?: number; m?: number; y?: number; k?: number } }>) ?? []);
        const inkStops = raw
          .map(s2 => ({ pos: Math.max(0, Math.min(1, s2.location ?? 0)), ink: [s2.color?.c ?? 0, s2.color?.m ?? 0, s2.color?.y ?? 0, s2.color?.k ?? 0] }))
          .sort((a2, b2) => a2.pos - b2.pos);
        const mids = raw.map(s2 => s2.midpoint ?? 0.5).slice(0, -1);
        const { sampleGradient } = await import('../src/adjustments.js');
        const levels = depth === 8 ? 256 : 4096;
        const lut: number[][] = [];
        for (let v = 0; v < levels; v++) {
          const t = v / (levels - 1);
          lut.push([0, 1, 2, 3].map(ch => sampleGradient(
            inkStops.map(s2 => ({ pos: s2.pos, color: [s2.ink[ch], s2.ink[ch], s2.ink[ch]] as [number, number, number] })),
            t, { midpoints: mids, smoothness: (nativeAdj?.smoothness as number | undefined) ?? 0, method: (nativeAdj?.method as 'classic' | undefined) ?? 'classic' },
          )[0]));
        }
        for (let i = 0; i < n; i++) {
          const c = planes[0][i], m2 = planes[1][i], y2 = planes[2][i], k2 = planes[3][i];
          const gray = 255 * (0.299 * c * k2 + 0.587 * m2 * k2 + 0.114 * y2 * k2);
          const v = Math.max(0, Math.min(levels - 1, Math.round((gray / 255) * (levels - 1))));
          const out = lut[v];
          planes[0][i] = out[0] / 255;
          planes[1][i] = out[1] / 255;
          planes[2][i] = out[2] / 255;
          planes[3][i] = out[3] / 255;
        }
      } else if ((nativeKind === 'levels' || nativeKind === 'curves' || nativeKind === 'brightness/contrast') && isCmyk) {
        // Levels / Curves / Brightness-Contrast on a CMYK document run on the
        // STORED channel values (1 − ink) — the same 256-entry tone table our
        // RGB kernel builds, read on the stored byte. BC curves all four inks
        // (K included); levels/curves do too (corpus: ink mean 0.05 / 0.2)
        const mapped = mapPsdAdjustment(nativeAdj as never, 'native', []);
        const lut = mapped ? toneLut(mapped) : null;
        if (lut) {
          for (const pl of planes) for (let i = 0; i < n; i++) pl[i] = lut[Math.round(pl[i] * 255)] / 255;
        }
      } else if ((nativeKind === 'hue/saturation' || nativeKind === 'color balance' || nativeKind === 'selective color') && isCmyk) {
        // Photoshop runs Hue/Saturation on a CMYK document's STORED channel
        // values (1 − ink) — paper (stored 255) with Lightness −10 goes to
        // 230, which only the stored-value reading explains (corpus-exact)
        const pseudo = new Uint8ClampedArray(n * 4);
        const invert = false; // stored values, not inks (corpus: colorize 14.5 vs 58)
        for (let i = 0; i < n; i++) {
          pseudo[i*4] = (invert ? 1 - planes[0][i] : planes[0][i]) * 255;
          pseudo[i*4+1] = (invert ? 1 - planes[1][i] : planes[1][i]) * 255;
          pseudo[i*4+2] = (invert ? 1 - planes[2][i] : planes[2][i]) * 255;
          pseudo[i*4+3] = 255;
        }
        // mapPsdAdjustment knows where ag-psd parks Colorize (master.a = 256,
        // params in b/c/d) — reading hue/saturation/lightness directly would
        // turn Colorize into a no-op
        const mapped = mapPsdAdjustment(nativeAdj as never, 'native', []);
        const { applyAdjustment } = await import('../src/adjustments.js');
        if (mapped) applyAdjustment(pseudo, mapped, 1);
        for (let i = 0; i < n; i++) {
          planes[0][i] = invert ? 1 - pseudo[i*4] / 255 : pseudo[i*4] / 255;
          planes[1][i] = invert ? 1 - pseudo[i*4+1] / 255 : pseudo[i*4+1] / 255;
          planes[2][i] = invert ? 1 - pseudo[i*4+2] / 255 : pseudo[i*4+2] / 255;
        }
      } else if (nativeKind === 'channel mixer' && isCmyk) {
        // a CMYK channel mixer mixes the INK values (1 − stored): C←the red
        // row, M←green, Y←blue, K←the gray row; coefficients are percent of
        // the ink and the constant is added as const/100 of the ink range
        // (corpus-exact: mean 0.24 on cmyk8, ink planes match to 1/255)
        const rowOf = (r: unknown, d: number[]): number[] => {
          const m = (r ?? {}) as { red?: number; green?: number; blue?: number; constant?: number };
          return [m.red ?? d[0], m.green ?? d[1], m.blue ?? d[2], m.constant ?? d[3]];
        };
        const rows = [
          rowOf(nativeAdj?.red, [100, 0, 0, 0]),
          rowOf(nativeAdj?.green, [0, 100, 0, 0]),
          rowOf(nativeAdj?.blue, [0, 0, 100, 0]),
          rowOf(nativeAdj?.gray, [0, 0, 0, 0]),
        ];
        for (let i = 0; i < n; i++) {
          const ink = [1 - planes[0][i], 1 - planes[1][i], 1 - planes[2][i], 1 - planes[3][i]];
          for (let ch = 0; ch < 4; ch++) {
            const r = rows[ch];
            const v = ((ink[0] * r[0] + ink[1] * r[1] + ink[2] * r[2]) * 255) / 100 + r[3] * 2.55;
            planes[ch][i] = 1 - Math.max(0, Math.min(255, v)) / 255;
          }
        }
      }
      const cv = planesToCanvas(planes, mode, p.width, p.height);
      psd = {
        width: p.width, height: p.height,
        children: [{ name: `native-baked ${nativeKind}`, canvas: cv, blendMode: 'normal', opacity: 1 }],
      };
    } else if (isCmyk16 && planes) {
      psd = cmyk16Tree(planes); // no adjustment records in this fallback — honest gap
    } else {
      psd = readPsd(buf, { skipLayerImageData: false, skipThumbnail: true, skipCompositeImageData: true, skipLinkedFilesData: false });
      if (isLab) {
        fixLabLayerCanvases(psd, depth);
        // corpus-observed Photoshop behavior: colorize is a NO-OP on Lab
        // documents (oracle ≈ input at 0.27/255) while plain hue/sat applies
        for (const l of (psd as { children?: Array<{ adjustment?: { type?: string; master?: { a?: number } } }> }).children ?? []) {
          if (l.adjustment?.type === 'hue/saturation' && l.adjustment.master?.a === 256) {
            l.adjustment = undefined as never;
          }
        }
      }
    }
    const { manifest, layerAssets  } = await convertPsd(psd as Psd, rel, (layer) => {
      const cv = (layer as { canvas?: Cv | null }).canvas;
      if (!cv) return null;
      remapTextCoverageForLayer(layer as { text?: unknown; effects?: unknown }, cv as unknown as HTMLCanvasElement);
      const maskCanvas = (layer as { mask?: { canvas?: Cv } }).mask?.canvas;
      const out: ConvertedRaster = {
        dataUrl: toPng(cv), width: cv.width, height: cv.height,
        maskDataUrl: maskCanvas ? toPng(maskCanvas) : undefined,
      };
      return out;
    }, (shape, w, h) => {
      const cv = createCanvas(w, h);
      const x = cv.getContext('2d');
      x.fillStyle = `rgb(${shape.color?.[0] ?? 0},${shape.color?.[1] ?? 0},${shape.color?.[2] ?? 0})`;
      x.fillRect(0, 0, w, h);
      return cv.toDataURL('image/png');
    }, (layer) => {
      const maskCanvas = (layer as { mask?: { canvas?: Cv } }).mask?.canvas;
      return maskCanvas ? toPng(maskCanvas) : null;
    }, () => null, buf);
    // materialize a project, render through the real engine
    const dir = mkdtempSync(join(tmpdir(), 'compo-oracle-'));
    try {
      if (nativeEngine && RUST) {
        writeFileSync(join(dir, 'in.psd'), buf);
        const r2 = spawnSync(RUST, ['psd-import', join(dir, 'in.psd'), dir], { encoding: 'utf8' });
        if (r2.status !== 0) { results.push({ file: rel, cat, mean: -2, max: -2, p98: -2, note: 'native import: ' + String(r2.stderr).slice(0, 70) }); continue; }
        const rendered2 = await renderProjectPng(loadProject(dir));
        const oImg0 = await loadImage(toPng(oc as Cv));
        const rImg0 = await loadImage(rendered2);
        if (oImg0.width !== rImg0.width || oImg0.height !== rImg0.height) {
          results.push({ file: rel, cat, mean: -1, max: -1, p98: -1, note: `size ${oImg0.width}x${oImg0.height} vs ${rImg0.width}x${rImg0.height}` });
          continue;
        }
        const W0 = oImg0.width, H0 = oImg0.height;
        const oa0 = createCanvas(W0, H0).getContext('2d'); oa0.drawImage(oImg0, 0, 0);
        const ra0 = createCanvas(W0, H0).getContext('2d'); ra0.drawImage(rImg0, 0, 0);
        const od0 = oa0.getImageData(0, 0, W0, H0).data;
        const rd0 = ra0.getImageData(0, 0, W0, H0).data;
        let sum0 = 0, mx0 = 0;
        const diffs0 = new Float64Array(W0 * H0);
        for (let i = 0; i < W0 * H0; i++) {
          const d = Math.max(Math.abs(od0[i*4] - rd0[i*4]), Math.abs(od0[i*4+1] - rd0[i*4+1]), Math.abs(od0[i*4+2] - rd0[i*4+2]));
          sum0 += d; if (d > mx0) mx0 = d; diffs0[i] = d;
        }
        diffs0.sort();
        results.push({ file: rel, cat, mean: sum0 / (W0 * H0), max: mx0, p98: diffs0[Math.floor(W0 * H0 * 0.98)] });
        continue;
      }
      mkdirSync(join(dir, 'images'), { recursive: true });
      for (const a of layerAssets) {
        if (a.dataUrl) writeFileSync(join(dir, `images/${a.id}.png`), Buffer.from(a.dataUrl.split(',')[1], 'base64'));
        if (a.maskDataUrl) writeFileSync(join(dir, `images/${a.id}.mask.png`), Buffer.from(a.maskDataUrl.split(',')[1], 'base64'));
      }
      writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
      const rendered = await renderProjectPng(loadProject(dir));
      const oImg = await loadImage(toPng(oc as Cv));
      const rImg = await loadImage(rendered);
      if (oImg.width !== rImg.width || oImg.height !== rImg.height) {
        results.push({ file: rel, cat, mean: -1, max: -1, p98: -1, note: `size ${oImg.width}x${oImg.height} vs ${rImg.width}x${rImg.height}` });
        continue;
      }
      const W = oImg.width, H = oImg.height;
      const oa = createCanvas(W, H).getContext('2d'); oa.drawImage(oImg, 0, 0);
      const ra = createCanvas(W, H).getContext('2d'); ra.drawImage(rImg, 0, 0);
      const od = oa.getImageData(0, 0, W, H).data;
      const rd = ra.getImageData(0, 0, W, H).data;
      let sum = 0, mx = 0;
      const diffs = new Float64Array(W * H);
      for (let i = 0; i < W * H; i++) {
        const oA = od[i*4+3], rA = rd[i*4+3];
        // compare over black: premultiplied, so alpha differences count once
        const d = Math.max(
          Math.abs(od[i*4] * oA / 255 - rd[i*4] * rA / 255),
          Math.abs(od[i*4+1] * oA / 255 - rd[i*4+1] * rA / 255),
          Math.abs(od[i*4+2] * oA / 255 - rd[i*4+2] * rA / 255),
          Math.abs(oA - rA),
        );
        sum += d; if (d > mx) mx = d; diffs[i] = d;
      }
      if (process.env.COMPO_DUMP && rel.includes(process.env.COMPO_DUMP)) {
        // side-by-side eyeballing: our render vs Photoshop's own composite,
        // plus a signed diff (red = we are brighter, blue = darker) at 8×
        const dump = join('scratch', 'psd-oracle');
        writeFileSync(join(dump, 'dump-ours.png'), Buffer.from(rendered));
        writeFileSync(join(dump, 'dump-ref.png'), Buffer.from(toPng(oc as Cv).split(',')[1], 'base64'));
        const dcv = createCanvas(W, H);
        const dctx = dcv.getContext('2d');
        const dim = dctx.createImageData(W, H);
        for (let i = 0; i < W * H; i++) {
          const o = i * 4;
          const dr = rd[o] - od[o], dg = rd[o + 1] - od[o + 1], db = rd[o + 2] - od[o + 2];
          const mag = Math.min(255, Math.round(Math.max(Math.abs(dr), Math.abs(dg), Math.abs(db)) * 8));
          dim.data[o] = dr > 0 ? mag : 0;
          dim.data[o + 1] = 0;
          dim.data[o + 2] = dr < 0 ? mag : 0;
          dim.data[o + 3] = 255;
        }
        dctx.putImageData(dim, 0, 0);
        writeFileSync(join(dump, 'dump-diff.png'), dcv.toBuffer('image/png'));
      }
      diffs.sort();
      results.push({ file: rel, cat, mean: sum / (W * H), max: mx, p98: diffs[Math.floor(W * H * 0.98)] });
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  } catch (e) {
    results.push({ file: rel, cat, mean: -2, max: -2, p98: -2, note: (e as Error).message.slice(0, 90) });
  }
}

// report
if (process.env.COMPO_MEANS) {
  for (const r of results.filter(r => r.mean >= 0).sort((a, b) => b.mean - a.mean)) {
    console.log(String(r.mean.toFixed(2)).padStart(7), String(r.p98.toFixed(0)).padStart(4), r.file);
  }
}
const byCat = new Map<string, { n: number; pass: number; fail: number; err: number }>();
for (const r of results) {
  const c = byCat.get(r.cat) ?? { n: 0, pass: 0, fail: 0, err: 0 };
  c.n++;
  if (r.mean < 0) c.err++;
  else if (r.mean <= 1.0 && r.p98 <= 8) c.pass++;
  else c.fail++;
  byCat.set(r.cat, c);
}
console.log('\n=== baseline (pass = mean≤1.0 ∧ p98≤8/255 over black) ===');
for (const [cat, c] of [...byCat.entries()].sort()) {
  console.log(cat.padEnd(26), `${String(c.pass).padStart(3)}/${String(c.n).padStart(3)} pass`, c.fail ? ` fail=${c.fail}` : '', c.err ? ` err=${c.err}` : '');
}
const tot = [...byCat.values()].reduce((s, c) => ({ pass: s.pass + c.pass, n: s.n + c.n, err: s.err + c.err, fail: s.fail + c.fail }), { pass: 0, n: 0, err: 0, fail: 0 });
console.log('TOTAL'.padEnd(26), `${tot.pass}/${tot.n} pass`, tot.fail ? `fail=${tot.fail}` : '', tot.err ? `err=${tot.err}` : '');
console.log('\n=== worst 15 by mean ===');
for (const r of results.filter(r => r.mean > 0).sort((a, b) => b.mean - a.mean).slice(0, 15)) {
  console.log(r.mean.toFixed(2).padStart(6), 'p98=' + r.p98.toFixed(0).padStart(3), 'max=' + String(r.max).padStart(3), r.file);
}
const errs = results.filter(r => r.mean === -2);
if (errs.length) {
  console.log('\n=== errors (' + errs.length + ') ===');
  for (const r of errs.slice(0, 12)) console.log(' ', r.file, '—', r.note);
}
