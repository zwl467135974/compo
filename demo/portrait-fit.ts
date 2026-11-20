import { createCanvas, loadImage } from '@napi-rs/canvas';
import { readFileSync, writeFileSync } from 'node:fs';
import { drawWithTransform } from '../src/compose.js';
import type { FaceFitData } from '../src/paint/face-fit.js';
import type { Manifest } from '../src/types.js';
import { fitToDoc, PORTRAIT_SCALE } from './portrait-frame.js';

const fitPath = 'demo/genesis-face/face-fit.json';
const root = 'demo/portrait.compo';
const fitData: FaceFitData = JSON.parse(readFileSync(fitPath, 'utf8'));
const manifest: Manifest = JSON.parse(readFileSync(`${root}/manifest.json`, 'utf8'));
const { width: W, height: H } = manifest.canvas;
const [cx, yHairline] = fitToDoc(fitData.centerX, fitData.yHairline);
const fh = fitData.faceHpx * PORTRAIT_SCALE;
const tAt = (y: number) => (y - yHairline) / fh;
type Row = { y: number; lo: number; hi: number };
type FaceRows = Array<[number, number]>;
type EarRows = Array<[number, number, number]>;

function stop(reason: string): never {
  console.error(`未写入 face-fit.json：${reason}`);
  process.exit(1);
}

// 填充轮廓每行通常一段，空心轮廓最多两段。只接受单个八连通墨迹，
// 不把头发、五官、衣服等独立线条之间的空白算成脸宽。
function singleContour(data: Uint8ClampedArray, id: string): Row[] {
  type Run = { lo: number; hi: number; label: number };
  const rows: Row[] = [], parents: number[] = [];
  let previous: Run[] = [], inGap = false, seenGap = false;
  const labelOf = (i: number): number => {
    while (i !== parents[i]) i = parents[i] = parents[parents[i]];
    return i;
  };
  for (let y = 0; y < H; y++) {
    const runs: Run[] = [];
    for (let x = 0; x < W;) {
      if (data[(y * W + x) * 4 + 3] <= 60) { x++; continue; }
      const lo = x++;
      while (x < W && data[(y * W + x) * 4 + 3] > 60) x++;
      const hi = x - 1, label = parents.length;
      parents.push(label);
      for (const p of previous) {
        if (p.lo <= hi + 1 && lo <= p.hi + 1) parents[labelOf(p.label)] = label;
      }
      runs.push({ lo, hi, label });
      if (runs.length > 2) stop(`${id} 同一行有三段以上墨迹，请将脸和耳分别放在独立图层。`);
    }
    if (runs.length === 2 && !inGap) {
      if (seenGap) stop(`${id} 有不止一个分叉区，不能确认为单个轮廓。`);
      seenGap = true;
    }
    inGap = runs.length === 2;
    if (runs.length) rows.push({ y, lo: runs[0].lo, hi: runs[runs.length - 1].hi });
    previous = runs;
  }
  if (parents.filter((parent, i) => parent === i).length > 1) stop(`${id} 包含分离的墨迹，请先分层。`);
  return rows;
}

function smooth(values: number[], radius: number): number[] {
  return values.map((v, i) => {
    if (i === 0 || i === values.length - 1) return v;
    const a = values.slice(Math.max(0, i - radius), i + radius + 1);
    return a.reduce((sum, n) => sum + n, 0) / a.length;
  });
}

function traceFace(raw: Row[]): FaceRows {
  const rows: FaceRows = [];
  const first = raw[0].y, last = raw[raw.length - 1].y;
  const intervals = Math.max(1, Math.round((last - first) / (0.025 * fh)));
  for (let i = 0; i <= intervals; i++) {
    const y = first + (last - first) * i / intervals;
    const near = raw.filter(r => Math.abs(r.y - y) <= fh * 0.0125);
    const half = near.reduce((sum, r) => sum + (r.hi - r.lo) / 2, 0) / near.length;
    rows.push([+tAt(y).toFixed(3), half / fh]);
  }
  // Seven samples suppress mouse wobble while smooth() pins both endpoints.
  const halves = smooth(rows.map(r => r[1]), 3);
  return rows.map(([t], i) => [t, +halves[i].toFixed(4)]);
}

function traceEar(raw: Row[], left: boolean): EarRows {
  const distance = (x: number) => Math.abs(x - cx) / fh;
  const outer = smooth(raw.map(r => distance(left ? r.lo : r.hi)), 4);
  const inner = smooth(raw.map(r => distance(left ? r.hi : r.lo)), 4);
  return raw.map((r, i) => [+tAt(r.y).toFixed(3), +outer[i].toFixed(4), +inner[i].toFixed(4)]);
}

let rows: FaceRows | undefined;
const ears: { earRowsL?: EarRows; earRowsR?: EarRows } = {};
const ctx = createCanvas(W, H).getContext('2d');
for (const layer of manifest.layers) {
  if (layer.id === 'photo-ref' || layer.id === 'line-art' || layer.visible === false || layer.opacity === 0 || layer.kind !== 'image') continue;
  if (!layer.imageFile || layer.mask?.enabled) stop(`${layer.id} 不是可直接测量的无蒙版图像。`);
  const img = await loadImage(`${root}/${layer.imageFile}`);
  ctx.clearRect(0, 0, W, H);
  drawWithTransform(ctx, img, layer, img.width, img.height);
  const raw = singleContour(ctx.getImageData(0, 0, W, H).data, layer.id);
  if (!raw.length) continue;

  const lo = Math.min(...raw.map(r => r.lo)), hi = Math.max(...raw.map(r => r.hi));
  const width = (hi - lo) / fh, height = raw.length / fh;
  const top = tAt(raw[0].y), bottom = tAt(raw[raw.length - 1].y);
  const centered = raw.filter(r => r.lo < cx && cx < r.hi).length / raw.length;
  // 用整条墨迹的位置和尺度筛选，不裁掉身体后把剩下的部分当脸。
  if (centered > 0.75 && Math.abs((lo + hi) / 2 - cx) < 0.2 * fh && width >= 0.35 && width <= 1.4
      && top >= -0.4 && top <= 0.35 && bottom >= 0.65 && bottom <= 1.2 && height >= 0.5) {
    if (rows) stop(`有多个可能的脸部图层（${layer.id}），请只保留一个可见候选。`);
    rows = traceFace(raw);
    continue;
  }

  const left = hi < cx;
  const nearEdge = Math.min(Math.abs(lo - cx), Math.abs(hi - cx)) / fh;
  const farEdge = Math.max(Math.abs(lo - cx), Math.abs(hi - cx)) / fh;
  const band = fitData.earBands?.[left ? 'left' : 'right'];
  const mid = (top + bottom) / 2;
  if ((left || lo > cx) && nearEdge >= 0.22 && farEdge <= 0.8 && width >= 0.01 && width <= 0.32
      && height >= 0.04 && height <= 0.55 && height > width && top >= -0.1 && bottom <= 1.05
      && mid >= (band?.top ?? 0.25) - 0.1 && mid <= (band?.bot ?? 0.7) + 0.1) {
    const key = left ? 'earRowsL' : 'earRowsR';
    if (ears[key]) stop(`${layer.id} 与同侧另一张耳迹冲突。`);
    ears[key] = traceEar(raw, left);
    continue;
  }
  stop(`${layer.id} 的位置或轮廓不能确认为单脸或单耳。`);
}

if (!rows && !ears.earRowsL && !ears.earRowsR) stop('没有可测量的墨迹。');
const old = fitData.ownerFace;
const faceRows = rows ?? old?.rows;
if (!faceRows?.length) stop('只有耳迹，且没有可保留的既有脸迹。');
// 未重画的一侧保留原 t 和距离幅值；仅在成功写回时修正旧版的距离符号。
for (const key of ['earRowsL', 'earRowsR'] as const) {
  if (!ears[key] && old?.[key]) ears[key] = old[key].map(([t, o, i]) => [t, Math.max(Math.abs(o), Math.abs(i)), Math.min(Math.abs(o), Math.abs(i))]);
}
fitData.ownerFace = {
  ...old, apexY: old?.apexY ?? +(fitData.yHairline + 0.13 * fitData.faceHpx).toFixed(2), rows: faceRows, ...ears,
};
writeFileSync(fitPath, JSON.stringify(fitData, null, 1));
console.log('已写入 face-fit.json。');
