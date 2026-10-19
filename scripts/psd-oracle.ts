/**
 * PSD oracle gate — compo's import/render vs Photoshop's own stored composite,
 * over the photocraft-corpus files (258 Photoshop-authored PSDs, pinned by
 * SHA256SUMS at repo pin b2e1dcba). Baseline harness: measures composition
 * fidelity per category.
 * Run: npx tsx scripts/psd-oracle.ts [--cat adjustments/rgb8] [--limit 20]
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { initializeCanvas, readPsd } from 'ag-psd';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { convertPsd, type ConvertedRaster } from '../src/psd.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

// corpus root: the photocraft-corpus checkout (sha256-pinned). Override with COMPO_PSD_CORPUS.
const CORPUS = resolve(process.env.COMPO_PSD_CORPUS ?? "D:/work/photocraft-corpus/photoshop");
initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);

const args = process.argv.slice(2);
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

const results: Array<{ file: string; cat: string; mean: number; max: number; p98: number; note?: string }> = [];
for (const f of selected) {
  const rel = f.slice(CORPUS.length + 1).replaceAll('\\', '/');
  const cat = rel.split('/').slice(0, 2).join('/');
  try {
    const buf = new Uint8Array(readFileSync(f));
    // oracle: Photoshop's stored composite (saved with Maximize Compatibility)
    const oracle = readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
    const oc = (oracle as { canvas?: Cv | null }).canvas;
    if (!oc) { results.push({ file: rel, cat, mean: -1, max: -1, p98: -1, note: 'no composite' }); continue; }
    // our import: the layered path the editor uses
    const psd = readPsd(buf, { skipLayerImageData: false, skipThumbnail: true, skipCompositeImageData: true, skipLinkedFilesData: true });
    const { manifest, layerAssets } = convertPsd(psd, rel, (layer) => {
      const cv = (layer as { canvas?: Cv | null }).canvas;
      if (!cv) return null;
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
    }, () => null);
    // materialize a project, render through the real engine
    const dir = mkdtempSync(join(tmpdir(), 'compo-oracle-'));
    try {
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
