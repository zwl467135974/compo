/**
 * verify-human-card — owner gate ②的度量端 (human→data→engine): take the
 * card the illustrator painted in the editor (the saved layer PNG, and its
 * mask PNG when mask strokes are present) + the exported compo-strokes
 * records, replay pixel records through the native engine (Node applyOps →
 * P1.4 replayStrokes) and mask records through `compo-rs paint-strokes --mask`
 * (the SAME v2 core that wrote them), and compare the replay rasters against
 * the editor's pixels. Exit 0 + BYTE-IDENTICAL = the loop closes.
 * Run: npx tsx scripts/verify-human-card.ts <projectDir> <compo-strokes.json>
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { spawnSync } from 'node:child_process';
import { existsSync, mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { applyOps } from '../src/ops.js';

export interface CardStroke {
  layer: string;
  brush: unknown;
  points: unknown[];
  seed?: number;
  symmetry?: unknown;
  lockAlpha?: true;
  selection?: unknown;
  target?: 'mask';
}

export interface VerifyCardResult {
  width: number;
  height: number;
  totalRecords: number;
  pixelRecords: number;
  maskRecords: number;
  pixelsCompared: number;
  pixelDiff: number;
  pixelMaxDelta: number;
  maskCompared: number;
  maskDiff: number;
  maskMaxDelta: number;
  /** kept on disk for inspection when anything differed */
  keptDir?: string;
}

function findNativeEngine(): string {
  const env = process.env.COMPO_NATIVE_ENGINE;
  if (env) return env;
  const cand = resolve('engine-rs', 'target', 'release', process.platform === 'win32' ? 'compo-rs.exe' : 'compo-rs');
  if (!existsSync(cand)) {
    throw new Error(`native paint engine not found at ${cand} — build with npm run engine:build or set COMPO_NATIVE_ENGINE`);
  }
  return cand;
}

async function decodeRgba(p: string): Promise<Uint8ClampedArray> {
  const img = await loadImage(readFileSync(p));
  const cv = createCanvas(img.width, img.height);
  const c = cv.getContext('2d');
  c.drawImage(img, 0, 0);
  return c.getImageData(0, 0, img.width, img.height).data;
}

function diffBuffers(a: Uint8ClampedArray, b: Uint8ClampedArray, label: string): { diff: number; maxDelta: number; pixels: number } {
  if (a.length !== b.length) throw new Error(`${label} size mismatch: editor ${a.length} vs replay ${b.length}`);
  let diff = 0, maxDelta = 0;
  for (let i = 0; i < a.length; i++) {
    const d = Math.abs(a[i] - b[i]);
    if (d > 0) { diff++; if (d > maxDelta) maxDelta = d; }
  }
  return { diff, maxDelta, pixels: a.length / 4 };
}

export async function verifyHumanCard(projDir: string, strokesPath: string, log: (line: string) => void = console.log): Promise<VerifyCardResult> {
  const editorManifest = JSON.parse(readFileSync(join(projDir, 'manifest.json'), 'utf8')) as {
    canvas: { width: number; height: number };
    layers: Array<{ id: string; imageFile?: string; mask?: { file?: string } }>;
  };
  const paint = editorManifest.layers.find((l) => l.imageFile);
  if (!paint?.imageFile) throw new Error('no image layer in the project');
  const exp = JSON.parse(readFileSync(strokesPath, 'utf8')) as {
    version?: number;
    strokes: CardStroke[];
  };
  const pixelStrokes = exp.strokes.filter((s) => s.target !== 'mask');
  const maskStrokes = exp.strokes.filter((s) => s.target === 'mask');
  log(`records: ${exp.strokes.length} (${pixelStrokes.length} pixels, ${maskStrokes.length} mask) on [${[...new Set(exp.strokes.map((s) => s.layer))].join(', ')}] (compo-strokes v${exp.version ?? '?'})`);

  // fresh replay project: the SAME canvas + a PRISTINE white base (the editor
  // painted pixels over white, and a new mask starts full white)
  const W = editorManifest.canvas.width;
  const H = editorManifest.canvas.height;
  const tmp = mkdtempSync(join(tmpdir(), 'compo-card-'));
  const dir = join(tmp, 'proj');
  mkdirSync(join(dir, 'images'), { recursive: true });
  const white = createCanvas(W, H);
  const wc = white.getContext('2d');
  wc.fillStyle = '#ffffff';
  wc.fillRect(0, 0, W, H);
  const whitePng = white.toBuffer('image/png');
  writeFileSync(join(dir, 'images', 'base.png'), whitePng);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 13, canvas: { width: W, height: H },
    layers: [{ id: paint.id, kind: 'image', name: 'paint', imageFile: 'images/base.png' }],
  }) + '\n');

  let pixelsCompared = 0, pixelDiff = 0, pixelMaxDelta = 0;
  if (pixelStrokes.length > 0 || maskStrokes.length === 0) {
    // what each pixel stroke was painted under rides its record — symmetry,
    // the lock, the selection (format v27): addStrokes reads all three and
    // takes the replay project to the version the records need
    if (pixelStrokes.length > 0) {
      await applyOps(dir, [{
        op: 'addStrokes', id: paint.id,
        strokes: pixelStrokes.map((s) => ({
          brush: s.brush, points: s.points, seed: s.seed,
          ...(s.symmetry ? { symmetry: s.symmetry } : {}),
          ...(s.lockAlpha ? { lockAlpha: true } : {}),
          ...(s.selection ? { selection: s.selection } : {}),
        })),
      }]);
    }
    const cmp = diffBuffers(await decodeRgba(join(projDir, paint.imageFile)), await decodeRgba(join(dir, 'images', 'base.png')), 'pixels');
    pixelsCompared = cmp.pixels;
    pixelDiff = cmp.diff;
    pixelMaxDelta = cmp.maxDelta;
    log(`pixels compared: ${cmp.pixels} (${W}×${H})`);
    log(`differing bytes: ${cmp.diff} (${(cmp.diff / (cmp.pixels * 4) * 100).toFixed(4)}%)  maxDelta: ${cmp.maxDelta}`);
  }

  let maskCompared = 0, maskDiff = 0, maskMaxDelta = 0;
  if (maskStrokes.length > 0) {
    // mask records do not go into layer.strokes (format v28): replay each
    // layer's mask strokes through `compo-rs paint-strokes --mask` over a
    // pristine full-white canvas-sized mask
    const engine = findNativeEngine();
    const byLayer = new Map<string, CardStroke[]>();
    for (const s of maskStrokes) {
      const list = byLayer.get(s.layer);
      if (list) list.push(s);
      else byLayer.set(s.layer, [s]);
    }
    for (const [layerId, list] of byLayer) {
      const layer = editorManifest.layers.find((l) => l.id === layerId);
      const maskFile = layer?.mask?.file;
      if (!maskFile) throw new Error(`layer "${layerId}" has mask strokes in ${strokesPath} but no mask.file in manifest.json`);
      const maskPng = join(dir, 'images', `mask-${layerId}.png`);
      writeFileSync(maskPng, whitePng);
      const recordsPath = join(tmp, `mask-records-${layerId}.json`);
      writeFileSync(recordsPath, JSON.stringify(list.map((s) => ({
        brush: s.brush, points: s.points, seed: s.seed,
        ...(s.symmetry ? { symmetry: s.symmetry } : {}),
        ...(s.selection ? { selection: s.selection } : {}),
        target: 'mask',
      }))));
      const run = spawnSync(engine, ['paint-strokes', maskPng, recordsPath, '--mask'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
      if (run.status !== 0) throw new Error(`compo-rs paint-strokes --mask (${layerId}): ${run.stderr || run.error?.message}`);
      const cmp = diffBuffers(await decodeRgba(join(projDir, maskFile)), await decodeRgba(maskPng), `mask(${layerId})`);
      maskCompared += cmp.pixels;
      maskDiff += cmp.diff;
      maskMaxDelta = Math.max(maskMaxDelta, cmp.maxDelta);
    }
    log(`mask pixels compared: ${maskCompared} (${W}×${H})`);
    log(`mask differing bytes: ${maskDiff} (${(maskDiff / (maskCompared * 4) * 100).toFixed(4)}%)  maxDelta: ${maskMaxDelta}`);
  }

  const ok = pixelDiff === 0 && maskDiff === 0;
  if (ok) {
    rmSync(tmp, { recursive: true, force: true });
    return {
      width: W, height: H, totalRecords: exp.strokes.length,
      pixelRecords: pixelStrokes.length, maskRecords: maskStrokes.length,
      pixelsCompared, pixelDiff, pixelMaxDelta,
      maskCompared, maskDiff, maskMaxDelta,
    };
  }
  return {
    width: W, height: H, totalRecords: exp.strokes.length,
    pixelRecords: pixelStrokes.length, maskRecords: maskStrokes.length,
    pixelsCompared, pixelDiff, pixelMaxDelta,
    maskCompared, maskDiff, maskMaxDelta,
    keptDir: tmp,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const projDir = resolve(process.argv[2] ?? 'materials/human-card');
  const strokesPath = resolve(process.argv[3] ?? join(projDir, 'compo-strokes.json'));
  verifyHumanCard(projDir, strokesPath).then((res) => {
    if (res.pixelDiff === 0 && res.maskDiff === 0) {
      console.log('BYTE-IDENTICAL — 人手→数据→引擎 闭环成立 (GATE ② PASS)');
    } else {
      console.log(`DIFFERS — replay rasters kept for inspection: ${res.keptDir}`);
      process.exit(1);
    }
  }).catch((e: unknown) => {
    console.error(e instanceof Error ? e.message : String(e));
    process.exit(2);
  });
}
