/**
 * D1 re-save verdict — decides whether a real file's remaining fidelity
 * residual is a phantom: open the file in Photoshop, re-save it (PSD, with
 * Maximize Compatibility), then run this over (original, re-saved, our
 * render). If Photoshop's own re-save moves the stored composite by amounts
 * comparable to our residual, the "difference" is Photoshop-side churn, not
 * an engine defect — and the re-saved composite becomes the honest oracle
 * for the file's current layer stack.
 *
 * Run: npx tsx scripts/resave-verdict.ts <original.psd|psb> <resaved.psd|psb> [our-render.png]
 * Writes side-by-side + diff maps to scratch/resave-kit/out/ and prints the
 * verdict block.
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { initializeCanvas, readPsd } from 'ag-psd';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { parsePsb, type PsbCanvas } from '../src/psb.js';

initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);

const argv = process.argv.slice(2);
const [origPath, resavedPath, ourRenderPath] = argv.map((a) => resolve(a));
if (!origPath || !resavedPath) {
  console.error('usage: npx tsx scripts/resave-verdict.ts <original> <resaved> [our-render.png]');
  process.exit(1);
}

type Cv = { width: number; height: number; toDataURL: (f: string) => string };
const canvasFactory = (w: number, h: number): PsbCanvas => createCanvas(w, h) as unknown as PsbCanvas;
const compositeOf = (path: string): Cv | null => {
  const buf = new Uint8Array(readFileSync(path));
  if (path.toLowerCase().endsWith('.psb')) {
    const flat = parsePsb(buf, canvasFactory, { flattenOnly: true });
    return ((flat as { canvas?: Cv | null }).canvas) ?? null;
  }
  const flat = readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, skipCompositeImageData: false, skipLinkedFilesData: true });
  return ((flat as { canvas?: Cv | null }).canvas) ?? null;
};

const orig = compositeOf(origPath);
const resaved = compositeOf(resavedPath);
if (!orig || !resaved) {
  console.error('composite unreadable — was the file saved with Maximize Compatibility?');
  process.exit(2);
}
if (orig.width !== resaved.width || orig.height !== resaved.height) {
  console.error(`size changed on re-save: ${orig.width}x${orig.height} -> ${resaved.width}x${resaved.height}`);
  process.exit(2);
}

const W = orig.width;
const H = orig.height;
const draw = (cv: Cv): Uint8ClampedArray => {
  const c = createCanvas(W, H).getContext('2d');
  c.drawImage(cv as unknown as never, 0, 0);
  return c.getImageData(0, 0, W, H).data;
};
const od = draw(orig);
const rd = draw(resaved);

const stats = (a: Uint8ClampedArray, b: Uint8ClampedArray): { mean: number; p98: number; max: number; changed: number } => {
  const n = W * H;
  let sum = 0, max = 0, changed = 0;
  const diffs = new Float64Array(n);
  for (let i = 0; i < n; i++) {
    const o = i * 4;
    // over black: premultiplied, alpha counts once
    const d = Math.max(
      Math.abs(a[o] * a[o + 3] / 255 - b[o] * b[o + 3] / 255),
      Math.abs(a[o + 1] * a[o + 3] / 255 - b[o + 1] * b[o + 3] / 255),
      Math.abs(a[o + 2] * a[o + 3] / 255 - b[o + 2] * b[o + 3] / 255),
      Math.abs(a[o + 3] - b[o + 3]),
    );
    sum += d;
    if (d > max) max = d;
    if (d > 0.5) changed++;
    diffs[i] = d;
  }
  diffs.sort();
  return { mean: sum / n, p98: diffs[Math.floor(n * 0.98)], max, changed };
};

const phantom = stats(od, rd);
console.log('PS original  vs PS re-save (the PHANTOM baseline):');
console.log(`  mean ${phantom.mean.toFixed(2)}  p98 ${phantom.p98.toFixed(0)}  max ${phantom.max.toFixed(0)}  changed-px ${phantom.changed} (${(100 * phantom.changed / (W * H)).toFixed(2)}%)`);

let ours: { mean: number; p98: number; max: number } | null = null;
if (ourRenderPath) {
  const img = await loadImage(readFileSync(ourRenderPath));
  const c = createCanvas(W, H).getContext('2d');
  c.drawImage(img, 0, 0);
  const md = c.getImageData(0, 0, W, H).data;
  if (img.width !== W || img.height !== H) {
    console.error(`our render is ${img.width}x${img.height}, expected ${W}x${H} — skipping the residual column`);
  } else {
    ours = stats(md, rd);
    console.log('our render   vs PS re-save (the TRUE residual):');
    console.log(`  mean ${ours.mean.toFixed(2)}  p98 ${ours.p98.toFixed(0)}  max ${ours.max.toFixed(0)}`);
  }
}

// the verdict: our residual is a phantom when PS's own churn explains it —
// the phantom mean/p98 at or above ours means the stored composite is not
// stable under PS's own serializer, so "difference from the old composite"
// carries no defect information
let verdict: string;
if (!ours) {
  verdict = 'INCOMPLETE: provide our render for the residual column';
} else if (ours.mean <= 1.0 && ours.p98 <= 8) {
  verdict = 'RESIDUAL RESOLVED: the re-saved composite matches our render at the strict gate — file verdict PASS';
} else if (phantom.mean >= ours.mean * 0.8 && phantom.p98 >= ours.p98 * 0.8) {
  verdict = 'PHANTOM CONFIRMED: PS re-save churns the composite at comparable magnitude — the residual vs the old composite is not an engine defect; adopt the re-saved file as the oracle';
} else {
  verdict = 'RESIDUAL REAL: the re-save is stable where we still differ — engine work item stands';
}
console.log(`\nVERDICT: ${verdict}`);

// evidence sheet: orig | resaved | diff×8 (and ours if present)
const outDir = join(resolve('scratch'), 'resave-kit', 'out');
mkdirSync(outDir, { recursive: true });
const base = resolve(origPath).split(/[\\/]/).pop()!.replace(/\.(psd|psb)$/i, '');
const sheet = createCanvas(W * 2 + (ourRenderPath ? W : 0), H).getContext('2d');
sheet.fillStyle = '#202020';
sheet.fillRect(0, 0, sheet.canvas.width, H);
sheet.drawImage(orig as unknown as never, 0, 0);
sheet.drawImage(resaved as unknown as never, W, 0);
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
if (ourRenderPath) {
  const img = await loadImage(readFileSync(ourRenderPath));
  sheet.drawImage(img, W * 2, 0);
}
writeFileSync(join(outDir, `${base}-sheet.png`), sheet.canvas.toBuffer('image/png'));
writeFileSync(join(outDir, `${base}-resave-diff.png`), dcv.toBuffer('image/png'));
console.log(`evidence: scratch/resave-kit/out/${base}-sheet.png (orig | re-saved${ourRenderPath ? ' | ours' : ''} | diff)`);
