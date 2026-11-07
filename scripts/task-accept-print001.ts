/**
 * Task acceptance print-001 — 印刷海报 (RGB + the CMYK build, probe-based).
 * Run: npx tsx scripts/task-accept-print001.ts cases/task-corpus/print-001
 * The CMYK ink-coverage probe rides a python helper (PIL decodes CMYK TIFFs).
 */
import { existsSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { execSync } from 'node:child_process';

const dir = resolve(process.argv[2] ?? 'cases/task-corpus/print-001');
const results: Array<[string, boolean, string]> = [];
const check = (name: string, ok: boolean, detail: string): void => { results.push([name, ok, detail]); };

// 1. the RGB deliverable
const rgbPath = join(dir, 'deliverable.png');
if (!existsSync(rgbPath)) {
  console.error(`no deliverable: ${rgbPath}`);
  process.exit(2);
}
const img = await loadImage(readFileSync(rgbPath));
const W = img.width, H = img.height;
const c = createCanvas(W, H).getContext('2d');
c.drawImage(img, 0, 0);
const d = c.getImageData(0, 0, W, H).data;
const px = (x: number, y: number): [number, number, number] => {
  const i = (y * W + x) * 4;
  return [d[i], d[i + 1], d[i + 2]];
};

// 2. RGB dims
check('RGB dims 794×1123', W === 794 && H === 1123, `${W}×${H}`);

// 3. full-bleed edges — the extreme edges carry the deep blue bg (no white)
const edges: Array<[number, number]> = [[2, 2], [W - 3, 2], [2, H - 3], [W - 3, H - 3], [W >> 1, 2], [W >> 1, H - 3], [2, H >> 1], [W - 3, H >> 1]];
const whiteEdges = edges.filter(([x, y]) => { const [r, g, b] = px(x, y); return r > 245 && g > 245 && b > 245; }).length;
check('full-bleed edges (no white margin)', whiteEdges === 0, `${whiteEdges}/8 white edge probes`);

// 4. the accent bar bleeds off the left edge
const [ar, ag, ab] = px(1, 1000);
check('accent bar bleeds left', ar > 150 && ar > ag + 60 && ab < 120, px(1, 1000).join(','));

// 5. the CMYK TIFF exists + the header parses (II*, SamplesPerPixel 4)
const tifPath = join(dir, 'poster-cmyk.tif');
const tifOk = existsSync(tifPath);
check('CMYK tiff exists', tifOk, tifPath);
let spp = 0;
if (tifOk) {
  const t = readFileSync(tifPath);
  const bo = t[0] === 0x49 ? '<' : '>';
  const magic = bo === '<' ? t.readUInt16LE(2) : t.readUInt16BE(2);
  check('TIFF magic II*/MM*', magic === 42, `magic ${magic}`);
  const off = (bo === '<' ? t.readUInt32LE(4) : t.readUInt32BE(4));
  const n = (bo === '<' ? t.readUInt16LE(off) : t.readUInt16BE(off));
  for (let k = 0; k < n; k++) {
    const e = off + 2 + k * 12;
    const tag = (bo === '<' ? t.readUInt16LE(e) : t.readUInt16BE(e));
    if (tag === 277) spp = (bo === '<' ? t.readUInt16LE(e + 8) : t.readUInt16BE(e + 8));
  }
  check('CMYK SamplesPerPixel 4', spp === 4, `SPP ${spp}`);
}

// 6. the ink coverage (python probe: PIL decodes the CMYK TIFF)
let ink = '';
let inkOk = false;
try {
  const out = execSync(`python -I scripts/accept-cmyk-probe.py "${tifPath}"`, { encoding: 'utf8' });
  ink = out.trim();
  const m = ink.match(/INKOK (\d+)/);
  inkOk = m?.[1] === '1';
} catch (e) {
  ink = 'probe error: ' + String(e).slice(0, 80);
}
check('ink coverage discipline', inkOk, ink);

let pass = 0;
for (const [name, ok, detail] of results) {
  if (ok) pass++;
  console.log(`${ok ? '  ok' : 'FAIL'}  ${name}  ${ok ? '' : '(' + detail + ')'}`);
}
console.log(`\nVERDICT ${pass === results.length ? 'PASS' : 'FAIL'} ${pass}/${results.length}`);
process.exit(pass === results.length ? 0 : 1);
