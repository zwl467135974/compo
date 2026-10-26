/**
 * D1 residual triage — localizes WHERE a real file's stack-vs-stored-preview
 * residual lives and (with the psd-tools vote) WHOSE it is.
 *
 *   npx tsx scratch/d1-triage.mts <file.psd|psb> [--blocks N] [--keep]
 *
 * Pipeline: the real-psd import chain (convertPsd → project → renderProjectPng),
 * the white-backdrop diff from the gate, 48px hot-block clustering, and a dump
 * of the top blocks (bounds, pixel mass, ours-vs-stored samples at the worst
 * pixel). The project dir is kept (printed) so follow-up runs can toggle
 * layers in its manifest and re-render with --project.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { initializeCanvas, readPsd, type Psd, type Layer as PsdLayer } from 'ag-psd';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { convertPsd, remapTextCoverageForLayer, type ConvertedRaster } from '../src/psd.js';
import { parsePsb, type PsbCanvas } from '../src/psb.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);

const argv = process.argv.slice(2);
const file = resolve(argv[0]);
const nBlocks = Number(argv.includes('--blocks') ? argv[argv.indexOf('--blocks') + 1] : 12);
const keep = argv.includes('--keep');

type Cv = { width: number; height: number; toDataURL: (f: string) => string };
const toPng = (cv: Cv): string => cv.toDataURL('image/png');
const canvasFactory = (w: number, h: number): PsbCanvas => createCanvas(w, h) as unknown as PsbCanvas;
const isPsb = extname(file).toLowerCase() === '.psb';

const buf = new Uint8Array(readFileSync(file));
const ext = isPsb ? 'psb' : 'psd';
const parseAny = (): Psd => (ext === 'psb' ? parsePsb(buf, canvasFactory) : readPsd(buf, { skipThumbnail: true, skipLinkedFilesData: true }));
const storedOf = (): Cv | null => {
  if (ext === 'psb') {
    const flat = parsePsb(buf, canvasFactory, { flattenOnly: true });
    return ((flat as { canvas?: Cv | null }).canvas) ?? null;
  }
  const flat = readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  return ((flat as { canvas?: Cv | null }).canvas) ?? null;
};

// ---- import + render (the gate's own chain) -------------------------------
const psd = parseAny();
const { manifest, layerAssets } = await convertPsd(psd, basename(file), (layer) => {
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
}, (rgba, w, h) => {
  const cv = createCanvas(w, h);
  const x = cv.getContext('2d');
  const img = x.createImageData(w, h);
  img.data.set(rgba);
  x.putImageData(img, 0, 0);
  return toPng(cv as unknown as Cv);
}, buf);

const dir = join('scratch', 'd1-' + basename(file).replace(/\.(psd|psb)$/i, ''));
mkdirSync(join(dir, 'images'), { recursive: true });
for (const a of layerAssets) {
  if (a.dataUrl) writeFileSync(join(dir, 'images', `${a.id}.png`), Buffer.from(a.dataUrl.split(',')[1], 'base64'));
  if (a.maskDataUrl) writeFileSync(join(dir, 'images', `${a.id}.mask.png`), Buffer.from(a.maskDataUrl.split(',')[1], 'base64'));
}
writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest, null, 2));
const rendered = await renderProjectPng(loadProject(dir));
writeFileSync(join(dir, 'render.png'), rendered);

// ---- diff over white (the gate's math) -------------------------------------
const stored = storedOf();
if (!stored) {
  console.error('no stored composite');
  process.exit(1);
}
const W = (manifest as { canvas: { width: number } }).canvas.width;
const H = (manifest as { canvas: { height: number } }).canvas.height;
const oImg = await loadImage(toPng(stored));
const rImg = await loadImage(rendered);
const oa = createCanvas(W, H).getContext('2d'); oa.drawImage(oImg, 0, 0);
const ra = createCanvas(W, H).getContext('2d'); ra.drawImage(rImg, 0, 0);
const od = oa.getImageData(0, 0, W, H).data;
const rd = ra.getImageData(0, 0, W, H).data;

const whiteOf = (d: Uint8ClampedArray, i: number): [number, number, number] => {
  const a = d[i * 4 + 3] / 255;
  return [d[i * 4] * a + 255 * (1 - a), d[i * 4 + 1] * a + 255 * (1 - a), d[i * 4 + 2] * a + 255 * (1 - a)];
};
const diffAt = (i: number): number => {
  const [r1, g1, b1] = whiteOf(od, i);
  const [r2, g2, b2] = whiteOf(rd, i);
  return Math.max(Math.abs(r1 - r2), Math.abs(g1 - g2), Math.abs(b1 - b2));
};

let sum = 0, mx = 0, over8 = 0;
const diffs = new Float64Array(W * H);
for (let i = 0; i < W * H; i++) {
  const d = diffAt(i);
  diffs[i] = d;
  sum += d;
  if (d > 8) over8++;
  if (d > mx) mx = d;
}
const sorted = Float64Array.from(diffs).sort();
console.log(`gate: mean ${(sum / (W * H)).toFixed(2)}  p98 ${sorted[Math.floor(W * H * 0.98)]}  max ${mx}  px>8: ${over8} (${((over8 / (W * H)) * 100).toFixed(2)}%)`);

// ---- 48px hot-block clustering ---------------------------------------------
const B = 48;
const bw = Math.ceil(W / B), bh = Math.ceil(H / B);
const blockMass = new Float64Array(bw * bh);
const blockMax = new Float64Array(bw * bh);
const blockWorst = new Int32Array(bw * bh);
for (let y = 0; y < H; y++) {
  const by = (y / B) | 0;
  for (let x = 0; x < W; x++) {
    const i = y * W + x;
    const d = diffs[i];
    if (d <= 8) continue;
    const b = by * bw + ((x / B) | 0);
    blockMass[b] += d - 8;
    if (d > blockMax[b]) {
      blockMax[b] = d;
      blockWorst[b] = i;
    }
  }
}
const idx = [...blockMass.keys()].filter((b) => blockMass[b] > 0).sort((a, b) => blockMass[b] - blockMass[a]);
console.log(`\ntop ${Math.min(nBlocks, idx.length)} hot blocks (48px; mass = Σ(d−8), ranked):`);
for (const b of idx.slice(0, nBlocks)) {
  const bx = (b % bw) * B, by = ((b / bw) | 0) * B;
  const w = blockWorst[b];
  const [or, og, ob] = whiteOf(od, w);
  const [rr, rg, rb] = whiteOf(rd, w);
  console.log(
    `  (${bx},${by}) mass ${Math.round(blockMass[b])} max ${Math.round(blockMax[b])} worst@(${w % W},${(w / W) | 0})` +
    ` stored(${Math.round(or)},${Math.round(og)},${Math.round(ob)}) ours(${Math.round(rr)},${Math.round(rg)},${Math.round(rb)})`,
  );
}
if (!keep) console.log(`\nproject kept at ${dir} (manifest.json + render.png)`);
