/**
 * Genesis TASK 03 — a simpler brief done at production quality: 奶茶店开业
 * 海报 (text-dense design poster — the genesis line's home segment).
 * Palette, decorative geometry (the boba cup + pearl band), real-font type
 * stack, aligned layout, byte-reproducible.
 * Run: npx tsx scripts/genesis-milktea.ts
 */
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createCanvas } from '@napi-rs/canvas';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';

const REPO = resolve(import.meta.dirname, '..');
const DIR = join(REPO, 'demo', 'genesis-milktea');
const W = 900;
const H = 1273;

let failures = 0;
const ok = (name: string, cond: boolean, detail = ''): void => {
  console.log(`  ${cond ? 'ok' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`);
  if (!cond) failures++;
};

function sprite(w: number, h: number, draw: (ctx: ReturnType<ReturnType<typeof createCanvas>['getContext']>) => void): string {
  const cv = createCanvas(w, h);
  draw(cv.getContext('2d'));
  const p = join(mkdtempSync(join(tmpdir(), 'gen-mt-')), `s${Math.random().toString(36).slice(2)}.png`);
  writeFileSync(p, cv.toBuffer('image/png'));
  return p;
}

async function build(): Promise<void> {
  console.log('genesis TASK 03 — demo/genesis-milktea《半糖时刻》开业海报');
  rmSync(DIR, { recursive: true, force: true });
  mkdirSync(join(DIR, 'images'), { recursive: true });
  writeFileSync(join(DIR, 'manifest.json'), JSON.stringify({
    format: 'compo-project', version: 10, canvas: { width: W, height: H }, layers: [],
  }));
  const op = async (ops: unknown[]): Promise<void> => {
    await applyOps(DIR, ops as never);
  };

  const paper = sprite(W, H, (ctx) => { ctx.fillStyle = '#fff6ec'; ctx.fillRect(0, 0, W, H); });
  const peach = sprite(560, 560, (ctx) => {
    ctx.fillStyle = '#ffd9c4';
    ctx.beginPath();
    ctx.arc(280, 280, 278, 0, Math.PI * 2);
    ctx.fill();
  });
  const ring = sprite(300, 300, (ctx) => {
    ctx.strokeStyle = '#3a2b20';
    ctx.lineWidth = 7;
    ctx.beginPath();
    ctx.arc(150, 150, 142, 0, Math.PI * 2);
    ctx.stroke();
  });
  const badge = sprite(360, 92, (ctx) => { ctx.fillStyle = '#3a2b20'; ctx.fillRect(0, 0, 360, 92); });
  // the boba cup: amber body, dark lid, tilted straw, pearls at the bottom
  const cup = sprite(240, 380, (ctx) => {
    ctx.fillStyle = '#d99a4e';
    ctx.beginPath();
    ctx.moveTo(38, 60);
    ctx.lineTo(202, 60);
    ctx.lineTo(186, 350);
    ctx.quadraticCurveTo(120, 372, 54, 350);
    ctx.closePath();
    ctx.fill();
    ctx.fillStyle = '#3a2b20';
    ctx.fillRect(26, 40, 188, 26);
    ctx.save();
    ctx.translate(120, 44);
    ctx.rotate(-0.16);
    ctx.fillStyle = '#e8633c';
    ctx.fillRect(-9, -120, 18, 130);
    ctx.restore();
    ctx.fillStyle = '#2b1d12';
    for (const [px, py] of [[74, 316], [104, 324], [136, 318], [162, 308], [88, 296], [122, 300], [150, 292]]) {
      ctx.beginPath();
      ctx.arc(px, py, 11, 0, Math.PI * 2);
      ctx.fill();
    }
  });

  await op([
    { op: 'addLayer', layer: { id: 'paper', kind: 'image', name: '底' }, imageSource: paper },
    { op: 'paintProcedural', id: 'paper', kind: 'grain', seed: 9, colorA: [90, 70, 40, 0], colorB: [90, 70, 40, 0.08] },
    { op: 'addLayer', layer: { id: 'peach', kind: 'image', name: '饰·大圆', transform: { x: 430, y: 60 }, shape: { kind: 'ellipse', x0: 0, y0: 0, x1: 560, y1: 560, color: [255, 217, 196] } }, imageSource: peach },
    { op: 'addLayer', layer: { id: 'ring', kind: 'image', name: '饰·圆环', transform: { x: -60, y: 880 } }, imageSource: ring },
    { op: 'addLayer', layer: { id: 'cup', kind: 'image', name: '饰·奶茶杯', transform: { x: 660, y: 700, width: 200, height: 316 } }, imageSource: cup },
    { op: 'addLayer', layer: { id: 'brand', kind: 'image', name: '题·半糖时刻',
        text: { content: '半糖时刻', font: '"Microsoft YaHei", sans-serif', size: 108, color: [58, 43, 32], align: 'center' } } },
    { op: 'addLayer', layer: { id: 'latin', kind: 'image', name: '副题·latin',
        text: { content: 'BUBBLE TEA · GRAND OPENING', font: 'sans-serif', size: 21, color: [200, 99, 60], align: 'center' } } },
    { op: 'addLayer', layer: { id: 'badge', kind: 'image', name: '牌·开业日', transform: { x: 270, y: 430 }, shape: { kind: 'rect', x0: 0, y0: 0, x1: 360, y1: 92, color: [58, 43, 32] } }, imageSource: badge },
    { op: 'addLayer', layer: { id: 'badgeTxt', kind: 'image', name: '牌字·开业日',
        text: { content: '11.20 正式开业', font: '"Microsoft YaHei", sans-serif', size: 34, color: [255, 246, 236], align: 'center', boxW: 360 } } },
    { op: 'addLayer', layer: { id: 'menuHead', kind: 'image', name: '单头',
        text: { content: '开业招牌', font: '"Microsoft YaHei", sans-serif', size: 34, color: [58, 43, 32], align: 'left' } } },
    { op: 'addLayer', layer: { id: 'm1', kind: 'image', name: '单行1',
        text: { content: '招牌珍珠奶茶', font: '"Microsoft YaHei", sans-serif', size: 29, color: [74, 58, 42], align: 'left' } } },
    { op: 'addLayer', layer: { id: 'p1', kind: 'image', name: '价1',
        text: { content: '¥12', font: 'sans-serif', size: 32, color: [200, 99, 60], align: 'right', boxW: 200 } } },
    { op: 'addLayer', layer: { id: 'm2', kind: 'image', name: '单行2',
        text: { content: '芋泥波波鲜奶', font: '"Microsoft YaHei", sans-serif', size: 29, color: [74, 58, 42], align: 'left' } } },
    { op: 'addLayer', layer: { id: 'p2', kind: 'image', name: '价2',
        text: { content: '¥15', font: 'sans-serif', size: 32, color: [200, 99, 60], align: 'right', boxW: 200 } } },
    { op: 'addLayer', layer: { id: 'm3', kind: 'image', name: '单行3',
        text: { content: '四季春茶', font: '"Microsoft YaHei", sans-serif', size: 29, color: [74, 58, 42], align: 'left' } } },
    { op: 'addLayer', layer: { id: 'p3', kind: 'image', name: '价3',
        text: { content: '¥9', font: 'sans-serif', size: 32, color: [200, 99, 60], align: 'right', boxW: 200 } } },
    { op: 'addLayer', layer: { id: 'promo', kind: 'image', name: '活动',
        text: { content: '开业三天 · 第二杯半价', font: '"Microsoft YaHei", sans-serif', size: 30, color: [232, 99, 60], align: 'center' } } },
    { op: 'addLayer', layer: { id: 'footer', kind: 'image', name: '脚注',
        text: { content: '解放南路 128 号 · 10:00-22:00 · 138-0000-0000', font: '"Microsoft YaHei", sans-serif', size: 20, color: [130, 116, 96], align: 'center' } } },
    { op: 'setSwatches', swatches: [
      { name: 'brand', colors: ['#3a2b20', '#e8633c', '#d99a4e', '#ffd9c4'] },
    ] },
    { op: 'paletteApply', id: 'badge', swatch: 'brand', index: 0, target: 'fill' },
    { op: 'paletteApply', id: 'peach', swatch: 'brand', index: 3, target: 'fill' },
    // layout: centered stack, menu block left-aligned with right-aligned prices
    { op: 'alignLayers', ids: ['brand'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'brand', patch: { transform: { y: 210 } } },
    { op: 'alignLayers', ids: ['latin'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'latin', patch: { transform: { y: 356 } } },
    { op: 'alignLayers', ids: ['badgeTxt'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'badge', patch: { transform: { x: 270, y: 430 } } },
    { op: 'updateLayer', id: 'badgeTxt', patch: { transform: { x: 270, y: 442 } } },
    { op: 'updateLayer', id: 'menuHead', patch: { transform: { x: 150, y: 620 } } },
    { op: 'updateLayer', id: 'm1', patch: { transform: { x: 150, y: 700 } } },
    { op: 'updateLayer', id: 'p1', patch: { transform: { x: 180, y: 698 } } },
    { op: 'updateLayer', id: 'm2', patch: { transform: { x: 150, y: 780 } } },
    { op: 'updateLayer', id: 'p2', patch: { transform: { x: 180, y: 778 } } },
    { op: 'updateLayer', id: 'm3', patch: { transform: { x: 150, y: 860 } } },
    { op: 'updateLayer', id: 'p3', patch: { transform: { x: 180, y: 858 } } },
    { op: 'alignLayers', ids: ['promo'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'promo', patch: { transform: { y: 990 } } },
    { op: 'alignLayers', ids: ['footer'], to: 'canvas', edge: 'hcenter' },
    { op: 'updateLayer', id: 'footer', patch: { transform: { y: 1218 } } },
  ]);

  const page = await renderProjectPng(loadProject(DIR));
  const page2 = await renderProjectPng(loadProject(DIR));
  ok('byte-reproducible renders', page.equals(page2), `${page.length} bytes`);
  writeFileSync(join(DIR, 'out.png'), page);

  const { loadImage } = await import('@napi-rs/canvas');
  const img = await loadImage(page);
  const cv = createCanvas(W, H);
  const ctx = cv.getContext('2d');
  ctx.drawImage(img, 0, 0);
  const d = ctx.getImageData(0, 0, W, H).data;
  const inked = (x0: number, y0: number, x1: number, y1: number, min: number): boolean => {
    let n = 0;
    for (let y = y0; y < y1; y++) {
      for (let x = x0; x < x1; x++) {
        const i = (y * W + x) * 4;
        const lum = 0.3 * d[i] + 0.59 * d[i + 1] + 0.11 * d[i + 2];
        if (lum < 150 && d[i + 3] > 200) n++;
      }
    }
    return n >= min;
  };
  ok('品牌标题 inked', inked(180, 210, 720, 340, 700));
  ok('开业日期牌 inked (badge + white text)', inked(280, 436, 620, 520, 400));
  ok('菜单三行 inked', inked(140, 690, 620, 900, 900));
  ok('活动行 inked', inked(250, 985, 650, 1040, 250));
  ok('脚注 inked', inked(200, 1212, 700, 1262, 150));
  // the price column: orange numerals present in the price x-band
  let orange = 0;
  for (let y = 690; y < 900; y++) {
    for (let x = 250; x < 440; x++) {
      const i = (y * W + x) * 4;
      if (d[i] > 190 && d[i + 1] > 70 && d[i + 1] < 150 && d[i + 2] < 110) orange++;
    }
  }
  ok('右对齐价格列（品牌橙）', orange > 300, `${orange} px`);
}

await build();
console.log(failures === 0 ? 'genesis TASK 03: PASS' : `genesis TASK 03: ${failures} FAIL`);
process.exit(failures === 0 ? 0 : 1);
