/**
 * Real-file usability probe — answers "can I actually open my files?" rather
 * than "does this corpus pass".
 *
 * It runs the editor's own import chain and reports, per file:
 *   - header facts (size, depth, colour mode, layer count) and timings
 *   - a census of the PS features the file actually uses
 *   - everything the importer could NOT map (the usability blockers)
 *   - whether the EDITABLE STACK reproduces the composite Photoshop stored
 *     inside the file (mean / p98 / max, over black)
 *
 * Note on the last point: the desktop app imports anchored — the stored
 * composite becomes the visible layer and the editable stack hides in a group
 * below it — so "looks right on open" is guaranteed by construction. What this
 * probe measures is the stack underneath, i.e. whether editing the file will
 * behave like Photoshop.
 *
 * Run: npx tsx scripts/real-psd.ts <file-or-dir>... [--no-compare] [--json out.json]
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { initializeCanvas, readPsd, type Psd, type Layer as PsdLayer } from 'ag-psd';
import { mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { basename, extname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { convertPsd, remapTextCoverageForLayer, type ConvertedRaster } from '../src/psd.js';
import { parsePsb, type PsbCanvas } from '../src/psb.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

initializeCanvas((w: number, h: number) => createCanvas(w, h) as never);

const argv = process.argv.slice(2);
const noCompare = argv.includes('--no-compare');
const jsonOut = argv.includes('--json') ? argv[argv.indexOf('--json') + 1] : null;
const inputs = argv.filter((a, i) => !a.startsWith('--') && argv[i - 1] !== '--json');

type Cv = { width: number; height: number; toDataURL: (f: string) => string };
const toPng = (cv: Cv): string => cv.toDataURL('image/png');
const canvasFactory = (w: number, h: number): PsbCanvas => createCanvas(w, h) as unknown as PsbCanvas;

const isPsb = (name: string): boolean => extname(name).toLowerCase() === '.psb';

/** The layered tree, through the same reader the editor picks per extension. */
function parseAny(buf: Uint8Array, ext: 'psd' | 'psb'): Psd {
  return ext === 'psb' ? parsePsb(buf, canvasFactory) : readPsd(buf, { skipThumbnail: true, skipLinkedFilesData: true });
}

/** Photoshop's own flattened image, i.e. what it shows on open. */
function compositeOf(buf: Uint8Array, ext: 'psd' | 'psb'): Cv | null {
  if (ext === 'psb') {
    const flat = parsePsb(buf, canvasFactory, { flattenOnly: true });
    return ((flat as { canvas?: Cv | null }).canvas) ?? null;
  }
  const flat = readPsd(buf, { skipLayerImageData: true, skipThumbnail: true, skipLinkedFilesData: true });
  return ((flat as { canvas?: Cv | null }).canvas) ?? null;
}

// ---- feature census ------------------------------------------------------

interface Census {
  layers: number;
  groups: number;
  images: number;
  text: number;
  shapes: number;
  adjustments: Record<string, number>;
  effects: Record<string, number>;
  masks: number;
  vectorMasks: number;
  clipping: number;
  smartObjects: number;
  blendModes: Record<string, number>;
  hidden: number;
}

const EFFECT_KEYS = ['dropShadow', 'innerShadow', 'outerGlow', 'innerGlow', 'bevel', 'satin',
  'solidFill', 'gradientOverlay', 'patternOverlay', 'stroke'];

function census(psd: Psd): Census {
  const c: Census = {
    layers: 0, groups: 0, images: 0, text: 0, shapes: 0, adjustments: {}, effects: {},
    masks: 0, vectorMasks: 0, clipping: 0, smartObjects: 0, blendModes: {}, hidden: 0,
  };
  const bump = (m: Record<string, number>, k: string): void => { m[k] = (m[k] ?? 0) + 1; };
  const walk = (layers: PsdLayer[]): void => {
    for (const l of layers) {
      const any = l as unknown as Record<string, unknown>;
      if (l.children) { c.groups++; walk(l.children); continue; }
      c.layers++;
      if (any.text) c.text++;
      else if (any.adjustment) bump(c.adjustments, String((any.adjustment as { type?: string }).type ?? '?'));
      else if (any.vectorMask || any.shapes) c.shapes++;
      else if (any.canvas) c.images++;
      for (const k of EFFECT_KEYS) {
        const v = any[k];
        if (!v) continue;
        const list = Array.isArray(v) ? v : [v];
        if (list.some((e) => (e as { enabled?: boolean }).enabled !== false)) bump(c.effects, k);
      }
      if (l.mask) c.masks++;
      if (any.vectorMask) c.vectorMasks++;
      if (any.clipping) c.clipping++;
      if (any.smartObject || any.placedLayer) c.smartObjects++;
      if (l.blendMode && l.blendMode !== 'normal') bump(c.blendModes, l.blendMode);
      if (l.hidden) c.hidden++;
    }
  };
  walk(psd.children ?? []);
  return c;
}

// ---- fidelity vs the stored composite ------------------------------------

interface Fidelity { mean: number; p98: number; max: number; w: number; h: number }

async function compare(oc: Cv, rendered: Buffer | string): Promise<Fidelity | null> {
  const oImg = await loadImage(toPng(oc));
  const rImg = await loadImage(rendered);
  if (oImg.width !== rImg.width || oImg.height !== rImg.height) return null;
  const W = oImg.width, H = oImg.height;
  const oa = createCanvas(W, H).getContext('2d'); oa.drawImage(oImg, 0, 0);
  const ra = createCanvas(W, H).getContext('2d'); ra.drawImage(rImg, 0, 0);
  const od = oa.getImageData(0, 0, W, H).data;
  const rd = ra.getImageData(0, 0, W, H).data;
  let sum = 0, mx = 0;
  const diffs = new Float64Array(W * H);
  for (let i = 0; i < W * H; i++) {
    const oA = od[i * 4 + 3], rA = rd[i * 4 + 3];
    // compare over WHITE — Photoshop saves its compatibility preview on a
    // white backdrop, so a stack whose bottom layers are hidden must be
    // judged there too (over black, a transparent bottom reads 0 vs 255 and
    // the gate can never pass, whatever the import does)
    const oW = oA / 255, rW = rA / 255;
    let d = 0;
    for (let k = 0; k < 3; k++) {
      const oc2 = od[i * 4 + k] * oW + 255 * (1 - oW);
      const rc2 = rd[i * 4 + k] * rW + 255 * (1 - rW);
      d = Math.max(d, Math.abs(oc2 - rc2));
    }
    diffs[i] = d;
    sum += d;
    if (d > mx) mx = d;
  }
  diffs.sort();
  return { mean: sum / (W * H), p98: diffs[Math.floor(W * H * 0.98)], max: mx, w: W, h: H };
}

// ---- per file ------------------------------------------------------------

interface Row {
  file: string; bytes: number; w: number; h: number; depth: number; mode: string; layers: number;
  importMs: number; renderMs: number; flattened?: boolean;
  fidelity: Fidelity | null; fidelityNote?: string;
  census?: Census; notes: string[]; error?: string;
}

const MODE_NAMES: Record<number, string> = { 0: 'bitmap', 1: 'gray', 2: 'indexed', 3: 'rgb', 4: 'cmyk', 7: 'multichannel', 8: 'duotone', 9: 'lab' };

/** Materialise a manifest and render it through the real engine. */
async function renderManifest(
  manifest: unknown,
  assets: Array<{ name: string; data: Buffer }>,
): Promise<{ rendered: Buffer; dir: string }> {
  const dir = mkdtempSync(join(tmpdir(), 'compo-real-'));
  mkdirSync(join(dir, 'images'), { recursive: true });
  for (const a of assets) writeFileSync(join(dir, 'images', a.name), a.data);
  writeFileSync(join(dir, 'manifest.json'), JSON.stringify(manifest));
  const rendered = await renderProjectPng(loadProject(dir));
  return { rendered, dir };
}

async function probe(file: string): Promise<Row> {
  const bytes = statSync(file).size;
  const row: Row = { file, bytes, w: 0, h: 0, depth: 0, mode: '?', layers: 0, importMs: 0, renderMs: 0, fidelity: null, notes: [] };
  let dir: string | null = null;
  try {
    const buf = new Uint8Array(readFileSync(file));
    const ext = isPsb(file) ? 'psb' : 'psd';
    row.mode = MODE_NAMES[(buf[24] << 8) | buf[25]] ?? String((buf[24] << 8) | buf[25]);
    row.depth = (buf[22] << 8) | buf[23];
    row.w = ((buf[14] << 24) | (buf[15] << 16) | (buf[16] << 8) | buf[17]) >>> 0;
    row.h = ((buf[18] << 24) | (buf[19] << 16) | (buf[20] << 8) | buf[21]) >>> 0;

    let oc: Cv | null = null;
    if (!noCompare) {
      try {
        oc = compositeOf(buf, ext);
        if (!oc) row.fidelityNote = 'no stored composite (not saved with Maximize Compatibility)';
      } catch (e) {
        row.fidelityNote = `composite unreadable: ${(e as Error).message.slice(0, 60)}`;
      }
    }

    const t0 = performance.now();
    const psd = parseAny(buf, ext);
    // the editor's own branch: no layer section → one merged layer, exactly
    // what a flattened save gives you
    if (!(psd as { children?: unknown[] }).children?.length) {
      row.flattened = true;
      row.importMs = performance.now() - t0;
      const cv = oc ?? compositeOf(buf, ext);
      if (!cv) throw new Error('no layer section and no composite — nothing to import');
      const manifest = {
        format: 'compo-project', version: 2,
        canvas: { width: cv.width, height: cv.height },
        layers: [{
          id: 'merged', name: 'merged', kind: 'image',
          transform: { x: 0, y: 0, width: cv.width, height: cv.height },
          imageFile: 'images/merged.png',
        }],
      };
      const t1 = performance.now();
      const out = await renderManifest(manifest, [{ name: 'merged.png', data: Buffer.from(toPng(cv).split(',')[1], 'base64') }]);
      dir = out.dir;
      row.renderMs = performance.now() - t1;
      if (oc) row.fidelity = await compare(oc, out.rendered);
      return row;
    }

    row.census = census(psd);
    const { manifest, layerAssets, report  } = await convertPsd(psd, basename(file), (layer) => {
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
      // the editor's encoder: raw RGBA → PNG. Needed for vector masks and for
      // the gradient/pattern fill rasters, which have no canvas of their own —
      // returning null here silently drops all of them.
      const cv = createCanvas(w, h);
      const x = cv.getContext('2d');
      const img = x.createImageData(w, h);
      img.data.set(rgba);
      x.putImageData(img, 0, 0);
      return toPng(cv as unknown as Cv);
    }, buf);
    row.importMs = performance.now() - t0;
    row.notes = report.notes.slice(0, 40);

    const assets: Array<{ name: string; data: Buffer }> = [];
    for (const a of layerAssets) {
      if (a.dataUrl) assets.push({ name: `${a.id}.png`, data: Buffer.from(a.dataUrl.split(',')[1], 'base64') });
      if (a.maskDataUrl) assets.push({ name: `${a.id}.mask.png`, data: Buffer.from(a.maskDataUrl.split(',')[1], 'base64') });
    }
    const t1 = performance.now();
    const out = await renderManifest(manifest, assets);
    dir = out.dir;
    row.renderMs = performance.now() - t1;

    if (oc) {
      row.fidelity = await compare(oc, out.rendered);
      if (!row.fidelity) row.fidelityNote = 'rendered size differs from the stored composite';
    }
  } catch (e) {
    row.error = (e as Error).message.slice(0, 160);
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true });
  }
  return row;
}

// ---- main ----------------------------------------------------------------

const files: string[] = [];
for (const input of inputs) {
  const p = resolve(input);
  if (statSync(p).isDirectory()) {
    for (const e of readdirSync(p)) {
      const q = join(p, e);
      if (statSync(q).isFile() && /\.(psd|psb)$/i.test(e)) files.push(q);
    }
  } else files.push(p);
}
if (!files.length) {
  console.error('usage: tsx scripts/real-psd.ts <file-or-dir>... [--no-compare] [--json out.json]');
  process.exit(1);
}

const rows: Row[] = [];
for (const f of files) {
  process.stderr.write(`· ${basename(f)}\n`);
  rows.push(await probe(f));
}

const mb = (n: number): string => (n / 1048576).toFixed(1) + 'MB';
const ms = (n: number): string => (n < 1000 ? Math.round(n) + 'ms' : (n / 1000).toFixed(1) + 's');

console.log('\n=== files ===');
for (const r of rows) {
  const head = `${basename(r.file).padEnd(28)} ${mb(r.bytes).padStart(8)} ${String(r.w + 'x' + r.h).padStart(11)} ${String(r.depth) + 'bit ' + r.mode}${r.flattened ? '  [flattened]' : ''}`;
  if (r.error) { console.log(`${head}\n    FAILED: ${r.error}`); continue; }
  const fid = r.fidelity
    ? `stack vs composite: mean ${r.fidelity.mean.toFixed(2)}  p98 ${r.fidelity.p98.toFixed(0)}  max ${r.fidelity.max.toFixed(0)}`
    : `no comparison${r.fidelityNote ? ' — ' + r.fidelityNote : ''}`;
  console.log(`${head}\n    import ${ms(r.importMs)}  render ${ms(r.renderMs)}  layers ${r.census?.layers ?? 0} (${r.census?.groups ?? 0} groups)  ${fid}`);
  const c = r.census;
  if (c) {
    const parts: string[] = [];
    const j = (m: Record<string, number>): string => Object.entries(m).map(([k, v]) => `${k}×${v}`).join(' ');
    if (Object.keys(c.adjustments).length) parts.push(`adjust: ${j(c.adjustments)}`);
    if (Object.keys(c.effects).length) parts.push(`effects: ${j(c.effects)}`);
    if (Object.keys(c.blendModes).length) parts.push(`blend: ${j(c.blendModes)}`);
    if (c.text) parts.push(`text×${c.text}`);
    if (c.shapes) parts.push(`shape×${c.shapes}`);
    if (c.masks) parts.push(`mask×${c.masks}`);
    if (c.vectorMasks) parts.push(`vecmask×${c.vectorMasks}`);
    if (c.clipping) parts.push(`clip×${c.clipping}`);
    if (c.smartObjects) parts.push(`smart×${c.smartObjects}`);
    if (parts.length) console.log('    ' + parts.join('  '));
  }
  if (r.notes.length) {
    for (const n of r.notes.slice(0, 8)) console.log(`    ! ${n}`);
    if (r.notes.length > 8) console.log(`    ! … ${r.notes.length - 8} more`);
  }
}

const ok = rows.filter((r) => !r.error);
const failed = rows.filter((r) => r.error);
const comparable = ok.filter((r) => r.fidelity);
const passing = comparable.filter((r) => r.fidelity!.mean <= 1.0 && r.fidelity!.p98 <= 8);
console.log('\n=== summary ===');
console.log(`opened ${ok.length}/${rows.length}   failed ${failed.length}   comparable ${comparable.length}   stack within gate ${passing.length}`);
for (const r of failed) console.log(`  failed: ${basename(r.file)} — ${r.error}`);
for (const r of comparable) {
  if (r.fidelity!.mean > 1.0 || r.fidelity!.p98 > 8) {
    console.log(`  off-gate: ${basename(r.file)} — mean ${r.fidelity!.mean.toFixed(2)} p98 ${r.fidelity!.p98.toFixed(0)}`);
  }
}
const blockerNotes = new Map<string, number>();
for (const r of ok) {
  for (const n of r.notes) {
    const key = n.replace(/"[^"]*"/g, '"…"').replace(/\d+/g, 'N').slice(0, 110);
    blockerNotes.set(key, (blockerNotes.get(key) ?? 0) + 1);
  }
}
if (blockerNotes.size) {
  console.log('\n=== import notes (grouped: what could not be mapped) ===');
  for (const [k, v] of [...blockerNotes.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
    console.log(`  ${String(v).padStart(3)}× ${k}`);
  }
}

if (jsonOut) {
  writeFileSync(jsonOut, JSON.stringify(rows, null, 2));
  console.log(`\nwrote ${jsonOut}`);
}
