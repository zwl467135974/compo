/**
 * Per-file native gate — the psd-oracle machinery pointed at one real file:
 * compo-rs psd-import + render vs the composite Photoshop stored inside the
 * file (mean / p98 / max over black). Accepts .psb (section walker) and
 * .psd (ag-psd), unlike scripts/psd-oracle.ts which walks corpus .psd only.
 *
 * Run: npx tsx scripts/real-native.ts <file.psb|psd> [-o out-dir]
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { initializeCanvas } from 'ag-psd';
import { readFileSync } from 'node:fs';
import { resolve, basename } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { parsePsb, type PsbCanvas } from '../src/psb.js';
import { readPsd } from 'ag-psd';

initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);

const argv = process.argv.slice(2);
const file = resolve(argv.find((a) => !a.startsWith('-') && argv.indexOf(a) === 0) ?? '');
const outIdx = argv.indexOf('-o');
const outDir = outIdx >= 0 ? resolve(argv[outIdx + 1]) : resolve('scratch/real-native');
if (!file) {
  console.error('usage: npx tsx scripts/real-native.ts <file.psb|psd> [-o out-dir]');
  process.exit(1);
}

type Cv = { width: number; height: number; toDataURL: (f: string) => string };
const canvasFactory = (w: number, h: number): PsbCanvas => createCanvas(w, h) as unknown as PsbCanvas;
const buf = readFileSync(file);
const isPsb = file.toLowerCase().endsWith('.psb');
const composite: Cv | null = isPsb
  ? ((parsePsb(buf, canvasFactory, { flattenOnly: true }) as { canvas?: Cv | null }).canvas) ?? null
  : ((readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, skipCompositeImageData: false, skipLinkedFilesData: true }) as { canvas?: Cv | null }).canvas) ?? null;
if (!composite) {
  console.error('stored composite unreadable');
  process.exit(2);
}

const RUST = (() => {
  const p = resolve(fileURLToPath(new URL('../engine-rs/target/release/compo-rs.exe', import.meta.url)));
  return existsSync(p) ? p : null;
})();
if (!RUST) {
  console.error('compo-rs not built');
  process.exit(2);
}
mkdirSync(outDir, { recursive: true });
const dir = outDir;
writeFileSync(`${dir}/in.${isPsb ? 'psb' : 'psd'}`, buf);
const r2 = spawnSync(RUST, ['psd-import', `${dir}/in.${isPsb ? 'psb' : 'psd'}`, dir], { encoding: 'utf8' });
if (r2.status !== 0) {
  console.error('import failed:', String(r2.stderr).slice(0, 400));
  process.exit(3);
}
const rr = spawnSync(RUST, ['render', dir, '-o', `${dir}/render.png`], { encoding: 'utf8' });
if (rr.status !== 0) {
  console.error('render failed:', String(rr.stderr).slice(0, 400));
  process.exit(3);
}

const W = composite.width, H = composite.height;
const oc = createCanvas(W, H).getContext('2d');
oc.drawImage(composite as unknown as import('@napi-rs/canvas').Image, 0, 0);
const ours = await loadImage(`${dir}/render.png`);
if (ours.width !== W || ours.height !== H) {
  console.error(`size mismatch: oracle ${W}x${H} vs render ${ours.width}x${ours.height}`);
  process.exit(4);
}
const rc = createCanvas(W, H).getContext('2d');
rc.drawImage(ours, 0, 0);
const od = oc.getImageData(0, 0, W, H).data;
const rd = rc.getImageData(0, 0, W, H).data;
let sum = 0, mx = 0;
const diffs = new Float64Array(W * H);
for (let i = 0; i < W * H; i++) {
  const d = Math.max(Math.abs(od[i*4] - rd[i*4]), Math.abs(od[i*4+1] - rd[i*4+1]), Math.abs(od[i*4+2] - rd[i*4+2]));
  sum += d; if (d > mx) mx = d; diffs[i] = d;
}
diffs.sort();
const p98 = diffs[Math.floor(W * H * 0.98)];
const name = basename(file);
console.log(`${name}: native vs stored composite  mean ${(sum / (W * H)).toFixed(2)}  p98 ${p98.toFixed(0)}  max ${mx.toFixed(0)}`);
