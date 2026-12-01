/**
 * verify-human-card — owner gate ②的度量端 (human→data→engine): take the
 * card the illustrator painted in the editor (the saved layer PNG) + the
 * exported compo-strokes records, replay the records through the native
 * engine (Node applyOps → P1.4 replayStrokes, the SAME v2 core that wrote
 * them), and compare the replay raster against the editor's pixels.
 * Exit 0 + BYTE-IDENTICAL = the loop closes.
 * Run: npx tsx scripts/verify-human-card.ts <projectDir> <compo-strokes.json>
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { applyOps } from '../src/ops.js';

const projDir = resolve(process.argv[2] ?? 'materials/human-card');
const strokesPath = resolve(process.argv[3] ?? join(projDir, 'compo-strokes.json'));

const editorManifest = JSON.parse(readFileSync(join(projDir, 'manifest.json'), 'utf8')) as {
  canvas: { width: number; height: number };
  layers: Array<{ id: string; imageFile?: string }>;
};
const paint = editorManifest.layers.find((l) => l.imageFile);
if (!paint?.imageFile) { console.error('no image layer in the project'); process.exit(2); }
const exp = JSON.parse(readFileSync(strokesPath, 'utf8')) as {
  version?: number;
  strokes: Array<{ layer: string; brush: unknown; points: unknown[]; seed?: number; symmetry?: unknown; lockAlpha?: true; selection?: unknown }>;
};
console.log(`records: ${exp.strokes.length} on [${[...new Set(exp.strokes.map((s) => s.layer))].join(', ')}] (compo-strokes v${exp.version ?? '?'})`);

// fresh replay project: the SAME canvas + a PRISTINE white layer (the
// editor painted over white; the records replay over the same base)
const W = editorManifest.canvas.width;
const H = editorManifest.canvas.height;
const tmp = mkdtempSync(join(tmpdir(), 'compo-card-'));
const dir = join(tmp, 'proj');
mkdirSync(join(dir, 'images'), { recursive: true });
const white = createCanvas(W, H);
const wc = white.getContext('2d');
wc.fillStyle = '#ffffff';
wc.fillRect(0, 0, W, H);
writeFileSync(join(dir, 'images', 'base.png'), white.toBuffer('image/png'));
writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
  format: 'compo-project', version: 13, canvas: { width: W, height: H },
  layers: [{ id: paint.id, kind: 'image', name: 'paint', imageFile: 'images/base.png' }],
}) + '\n');

// what each stroke was painted under rides its record — symmetry, the lock,
// the selection (format v27): addStrokes reads all three, and takes the
// replay project to the version the records need
await applyOps(dir, [{
  op: 'addStrokes', id: paint.id,
  strokes: exp.strokes.map((s) => ({ brush: s.brush, points: s.points, seed: s.seed, ...(s.symmetry ? { symmetry: s.symmetry } : {}), ...(s.lockAlpha ? { lockAlpha: true } : {}), ...(s.selection ? { selection: s.selection } : {}) })),
}]);

// decode both rasters and compare byte-by-byte
const dec = async (p: string): Promise<Uint8ClampedArray> => {
  const img = await loadImage(readFileSync(p));
  const cv = createCanvas(img.width, img.height);
  const c = cv.getContext('2d');
  c.drawImage(img, 0, 0);
  return c.getImageData(0, 0, img.width, img.height).data;
};
const editorPx = await dec(join(projDir, paint.imageFile!));
const replayPx = await dec(join(dir, 'images', 'base.png'));
if (editorPx.length !== replayPx.length) {
  console.error(`size mismatch: editor ${editorPx.length} vs replay ${replayPx.length}`);
  process.exit(1);
}
let diff = 0, maxDelta = 0;
for (let i = 0; i < editorPx.length; i++) {
  const d = Math.abs(editorPx[i] - replayPx[i]);
  if (d > 0) { diff++; if (d > maxDelta) maxDelta = d; }
}
const px = editorPx.length / 4;
console.log(`pixels compared: ${px} (${W}×${H})`);
console.log(`differing bytes: ${diff} (${(diff / editorPx.length * 100).toFixed(4)}%)  maxDelta: ${maxDelta}`);
if (diff === 0) {
  console.log('BYTE-IDENTICAL — 人手→数据→引擎 闭环成立 (GATE ② PASS)');
} else {
  const keep = join(tmp, 'replay-raster.png');
  writeFileSync(keep, readFileSync(join(dir, 'images', 'base.png')));
  console.log(`DIFFERS — replay raster kept for inspection: ${keep}`);
  process.exit(1);
}
rmSync(tmp, { recursive: true, force: true });
