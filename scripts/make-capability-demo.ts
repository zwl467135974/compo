/**
 * The README's capability-showcase GIF (高清中文版) — the engine's
 * capabilities driven end to end through the ops API in one evolving
 * poster, every frame a real `renderProjectPng` result with a Chinese
 * step label + the terminal command overlaid. Twelve stages: 新建 →
 * 天空 → 远山湖面 → 变形标题 → 动态笔刷飞鸟 → 波浪 → 操控变形 → 光圈
 * 模糊+散景 → 主体蒙版 → 图层样式 → probe 验证 → 成品.
 * Run: npx tsx scripts/make-capability-demo.ts
 */
import { createCanvas, loadImage } from '@napi-rs/canvas';
import { mkdirSync, mkdtempSync, writeFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyOps, type Op } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { probeProject } from '../src/probe.js';
import { encodeGif } from '../src/gif.js';
import { makeStyleWarp, applyWarp } from '../editor/src/text-warp.js';

const W = 960;
const H = 540;
const HORIZON = 360;
const TERM_H = 118;
const FRAME_W = W + 40;
const FRAME_H = TERM_H + H + 36;
const SS = 2;

const outDir = 'docs/assets';
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'compo-cap-demo-'));
const proj = join(work, 'lake.compo');
mkdirSync(join(proj, 'images'), { recursive: true });
writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
  { format: 'compo-project', version: 9, canvas: { width: W, height: H }, layers: [] }) + '\n');

type Batch = Parameters<typeof applyOps>[1];

// ---- the scene pieces, painted procedurally ------------------------------

// 黄昏天空 + 太阳（含两道远山剪影）
function paintSky(): void {
  const cv = createCanvas(W, HORIZON + 8);
  const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, 0, HORIZON);
  g.addColorStop(0, '#182242');
  g.addColorStop(0.5, '#4a3a58');
  g.addColorStop(0.82, '#c07850');
  g.addColorStop(1, '#e8a860');
  c.fillStyle = g;
  c.fillRect(0, 0, W, HORIZON + 8);
  // 低垂的太阳
  const sx = 720, sy = 322;
  const bloom = c.createRadialGradient(sx, sy, 6, sx, sy, 110);
  bloom.addColorStop(0, 'rgba(255,222,150,0.95)');
  bloom.addColorStop(0.3, 'rgba(255,190,110,0.5)');
  bloom.addColorStop(1, 'rgba(255,180,100,0)');
  c.fillStyle = bloom;
  c.fillRect(sx - 120, sy - 120, 240, 240);
  c.fillStyle = '#ffe0a0';
  c.beginPath();
  c.arc(sx, sy, 26, 0, Math.PI * 2);
  c.fill();
  // 两道远山剪影
  const ridge = (base: number, amp: number, seed: number, col: string): void => {
    let s = seed;
    const rnd = (): number => { s = (s * 1103515245 + 12345) & 0x7fffffff; return s / 0x7fffffff; };
    c.fillStyle = col;
    c.beginPath();
    c.moveTo(0, HORIZON + 8);
    for (let i = 0; i <= 10; i++) c.lineTo((W * i) / 10, base - amp * (0.25 + 0.75 * rnd()));
    c.lineTo(W, HORIZON + 8);
    c.closePath();
    c.fill();
  };
  ridge(300, 90, 4242, 'rgba(52,42,72,0.9)');
  ridge(330, 56, 987654, 'rgba(30,26,52,0.95)');
  writeFileSync(join(proj, 'images', 'sky.png'), cv.toBuffer('image/png'));
}

// 湖面（暗色倒影底 + 高光条）
function paintLake(): void {
  const lw = W, lh = H - HORIZON;
  const cv = createCanvas(lw, lh);
  const c = cv.getContext('2d');
  const g = c.createLinearGradient(0, 0, 0, lh);
  g.addColorStop(0, '#a06848');
  g.addColorStop(0.35, '#4c3a56');
  g.addColorStop(1, '#12142a');
  c.fillStyle = g;
  c.fillRect(0, 0, lw, lh);
  for (let i = 0; i < 46; i++) {
    const y = 6 + Math.random() * (lh - 16);
    const len = 40 + Math.random() * 150;
    c.fillStyle = `rgba(255,196,128,${0.05 + Math.random() * 0.14})`;
    c.fillRect(720 - len / 2 + (Math.random() - 0.5) * 90, y, len, 2 + (Math.random() * 2));
  }
  writeFileSync(join(proj, 'images', 'lake.png'), cv.toBuffer('image/png'));
}

// 风筝（菱形 + 尾带）
function paintKite(): void {
  const cv = createCanvas(300, 280);
  const c = cv.getContext('2d');
  c.save();
  c.translate(96, 30);
  c.rotate(-0.18);
  const g = c.createLinearGradient(-52, -72, 52, 72);
  g.addColorStop(0, '#f0504a');
  g.addColorStop(1, '#a82018');
  c.fillStyle = g;
  c.beginPath();
  c.moveTo(0, -72); c.lineTo(52, 0); c.lineTo(0, 72); c.lineTo(-52, 0);
  c.closePath();
  c.fill();
  c.strokeStyle = 'rgba(255,255,255,0.55)';
  c.lineWidth = 2.5;
  c.beginPath();
  c.moveTo(0, -72); c.lineTo(0, 72);
  c.moveTo(-52, 0); c.lineTo(52, 0);
  c.stroke();
  c.restore();
  c.strokeStyle = '#ffd88a';
  c.lineWidth = 3;
  c.beginPath();
  c.moveTo(100, 100);
  c.bezierCurveTo(150, 145, 118, 190, 165, 236);
  c.stroke();
  for (let t = 0; t <= 1; t += 0.2) {
    const bx = 100 + 50 * t + 15 * t * t * (3 - 2 * t);
    const by = 100 + 45 * t * (1.4 - t) + 136 * t * t * t;
    c.fillStyle = '#ffd88a';
    c.beginPath();
    c.moveTo(bx - 7, by - 5); c.lineTo(bx + 7, by); c.lineTo(bx - 7, by + 5); c.closePath();
    c.fill();
  }
  writeFileSync(join(proj, 'images', 'kite.png'), cv.toBuffer('image/png'));
}

// 变形中文标题「暮色湖光」（编辑器同款包络数学）
function paintTitle(): void {
  const cv = createCanvas(560, 170);
  const c = cv.getContext('2d');
  c.fillStyle = '#ffffff';
  c.textBaseline = 'top';
  c.font = '700 76px "Microsoft YaHei", system-ui, sans-serif';
  const text = '暮色湖光';
  const warp = makeStyleWarp('arc', 26, 0, 0, false, [30, 30, 530, 150])!;
  let x = 0;
  for (const ch of text) {
    const cw = c.measureText(ch).width;
    const p = applyWarp(warp, 40 + x, 46);
    const a = applyWarp(warp, 42 + x, 46);
    const b = applyWarp(warp, 40 + x + 2, 46);
    c.save();
    c.translate(p[0], p[1]);
    c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
    c.fillText(ch, 0, 0);
    c.restore();
    x += cw + 8;
  }
  writeFileSync(join(proj, 'images', 'title.png'), cv.toBuffer('image/png'));
}

paintSky();
paintLake();
paintKite();
paintTitle();
writeFileSync(join(proj, 'ops.json'), JSON.stringify([
  { op: 'addLayer', layer: { id: 'sky', name: '黄昏天空', kind: 'image', imageFile: 'images/sky.png', transform: { x: 0, y: 0, width: W, height: HORIZON + 8 } } },
  { op: 'addLayer', layer: { id: 'lake', name: '湖面', kind: 'image', imageFile: 'images/lake.png', transform: { x: 0, y: HORIZON, width: W, height: H - HORIZON } } },
  { op: 'addLayer', layer: { id: 'kite', name: '风筝', kind: 'image', imageFile: 'images/kite.png', transform: { x: 560, y: 30, width: 300, height: 280 } } },
] as Op[]) + '\n');

// ---- frame composition：终端条（中文步骤 + 命令）+ 高清渲染 --------------

const frames: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
async function composeFrame(pngBytes: Uint8Array, step: string, cmd: string, note: string): Promise<void> {
  const cw = FRAME_W * SS;
  const ch = FRAME_H * SS;
  const cv = createCanvas(cw, ch);
  const c = cv.getContext('2d');
  c.fillStyle = '#131418';
  c.fillRect(0, 0, cw, ch);
  // 终端条
  c.fillStyle = '#1d1e24';
  c.fillRect(0, 0, cw, TERM_H * SS);
  c.fillStyle = '#34353c';
  c.fillRect(0, (TERM_H - 1) * SS, cw, SS);
  const dot = (i: number, col: string): void => {
    c.fillStyle = col;
    c.beginPath();
    c.arc((20 + i * 22) * SS, 15 * SS, 6 * SS, 0, Math.PI * 2);
    c.fill();
  };
  dot(0, '#ff5f57'); dot(1, '#febc2e'); dot(2, '#28c840');
  // 步骤标签（中文，加粗白字）
  c.fillStyle = '#f0f0f0';
  c.font = `700 ${17 * SS}px "Microsoft YaHei", system-ui, sans-serif`;
  c.fillText(step, 90 * SS, 21 * SS);
  // 命令（绿）与说明（灰绿）
  c.fillStyle = '#7ecb7e';
  c.font = `${13.5 * SS}px monospace`;
  c.fillText('$ ' + cmd, 22 * SS, 48 * SS);
  c.fillStyle = '#9db89d';
  c.font = `${13.5 * SS}px "Microsoft YaHei", system-ui, sans-serif`;
  c.fillText(note, 22 * SS, 72 * SS);
  c.fillStyle = '#8a8a92';
  c.font = `${13.5 * SS}px monospace`;
  c.fillText('compo render lake.compo -o out.png', 22 * SS, 96 * SS);
  // 渲染画面
  const inset = 20 * SS;
  const rw = W * SS;
  const rh = H * SS;
  c.save();
  c.beginPath();
  c.rect(inset, TERM_H * SS + 8 * SS, rw, rh);
  c.clip();
  c.drawImage(await loadImage(Buffer.from(pngBytes)), inset, TERM_H * SS + 8 * SS, rw, rh);
  c.restore();
  c.strokeStyle = '#2c2d33';
  c.lineWidth = SS;
  c.strokeRect(inset, TERM_H * SS + 8 * SS, rw, rh);
  frames.push({ rgba: new Uint8ClampedArray(c.getImageData(0, 0, cw, ch).data), delayMs: 1500 });
}

// ---- the twelve stages ----------------------------------------------------

const TOTAL = 12;
const stages: Array<{ ops?: Batch; step: string; cmd: string; note: string }> = [
  {
    step: `步骤 1/${TOTAL} · 新建文档`,
    cmd: 'compo new lake.compo --width 960 --height 540',
    note: '文档 = 一个普通文件夹：manifest.json + images/*.png',
  },
  {
    ops: JSON.parse(readFileSync(join(proj, 'ops.json'), 'utf8')) as Batch,
    step: `步骤 2-3/${TOTAL} · 黄昏天空 · 湖面`,
    cmd: 'compo apply lake.compo ops.json',
    note: '渐变填充 + 远山剪影 + 高光倒影，三层落位',
  },
  {
    ops: [
      { op: 'addLayer', layer: { id: 'title', name: '标题', kind: 'image', imageFile: 'images/title.png', transform: { x: 60, y: 36, width: 560, height: 170 } } },
    ] as Batch,
    step: `步骤 4/${TOTAL} · 变形标题「暮色湖光」`,
    cmd: 'compo apply lake.compo 03-title.json',
    note: '文字包络变形（v9 数学），中文逐字沿线排布',
  },
  {
    ops: [
      { op: 'strokePath', id: 'sky', tool: 'brush', color: [232, 232, 232], size: 5,
        points: [{ x: 90, y: 84 }, { x: 128, y: 74 }, { x: 166, y: 86 }, { x: 208, y: 70 }],
        dynamics: { sizeJitter: 0.5, minSize: 0.3, seed: 7 } },
    ] as Batch,
    step: `步骤 5/${TOTAL} · 动态笔刷点飞鸟`,
    cmd: 'compo apply lake.compo 04-birds.json',
    note: '笔刷动态：种子化大小抖动，确定可重放',
  },
  {
    ops: [
      { op: 'updateLayer', id: 'lake', patch: { adjustment: { type: 'wave', generators: 3, wavelength: [30, 80], amplitude: [3, 8], shape: 'sine', seed: 11 } } },
    ] as Batch,
    step: `步骤 6/${TOTAL} · 波浪滤镜`,
    cmd: 'compo apply lake.compo 05-wave.json',
    note: '湖面正弦波纹：生成器 3、波长/振幅区间、种子可重放',
  },
  {
    ops: [
      { op: 'puppetWarp', id: 'kite', pins: [
        { src: [560 + 96, 30 + 96], dst: [560 + 88, 30 + 88] },
        { src: [560 + 165, 30 + 236], dst: [560 + 205, 30 + 196] },
      ], mode: 'normal' },
    ] as Batch,
    step: `步骤 7/${TOTAL} · 操控变形（ARAP）`,
    cmd: 'compo apply lake.compo 06-puppet.json',
    note: '图钉拉弯风筝尾带——网格变形、像素重排',
  },
  {
    ops: [
      { op: 'addLayer', layer: { id: 'dof', name: '景深', kind: 'adjustment', adjustment: { type: 'iris-blur', cx: 720, cy: 322, rx: 120, ry: 64, blur: 12, feather: 0.6, bokeh: { brightness: 0.55, saturation: 0.35, threshold: 0.35 } } } },
    ] as Batch,
    step: `步骤 8/${TOTAL} · 光圈模糊 + 散景`,
    cmd: 'compo apply lake.compo 07-dof.json',
    note: '太阳出焦不灰：高光保持亮度与色度（散景通道）',
  },
  {
    ops: [
      { op: 'setMask', id: 'kite', subject: { threshold: 0.35 } },
    ] as Batch,
    step: `步骤 9/${TOTAL} · ML 主体蒙版`,
    cmd: 'compo apply lake.compo 08-subject.json',
    note: 'u2net 抠图直落图层蒙版——阈值锐化边缘',
  },
  {
    ops: [
      { op: 'updateLayer', id: 'title', patch: { effects: { stroke: { size: 3, color: [26, 30, 58], opacity: 0.9, inside: true }, bevelEmboss: { style: 'inner', size: 4, depth: 60, angle: 120, altitude: 40, highlightColor: [255, 240, 210], shadowColor: [20, 22, 48], opacity: 0.7 } } } },
    ] as Batch,
    step: `步骤 10/${TOTAL} · 图层样式`,
    cmd: 'compo apply lake.compo 09-style.json',
    note: '标题描边 + 浮雕（内斜面、高光/阴影分离）',
  },
];

async function main(): Promise<void> {
  // 步骤 1：新建（空工程渲染一帧“空白画布”）
  {
    const p0 = await loadProject(proj);
    const png0 = await renderProjectPng(p0);
    const st = stages[0];
    await composeFrame(png0, st.step, st.cmd, st.note);
  }
  // 步骤 2..10：逐批 ops + 渲染
  for (const st of stages.slice(1)) {
    if (st.ops) await applyOps(proj, st.ops);
    const p = await loadProject(proj);
    const png = await renderProjectPng(p);
    await composeFrame(png, st.step, st.cmd, st.note);
  }
  // 步骤 11：probe 验证
  const p = await loadProject(proj);
  const png = await renderProjectPng(p);
  const rep = await probeProject(proj, { points: [{ x: 720, y: 322 }] });
  const pt = rep.points[0];
  await composeFrame(png, `步骤 11/${TOTAL} · probe 验证`, 'compo probe lake.compo --at 720,322',
    `✓ 精确像素 r=${Math.round(pt.r)} g=${Math.round(pt.g)} b=${Math.round(pt.b)} a=${Math.round(pt.a)} —— 不需要视觉模型`);
  // 步骤 12：成品定格
  await composeFrame(png, `步骤 12/${TOTAL} · 成品`, 'compo export lake.compo --format psd', '分层交付：PSD 回读、GIF 时间线、CMYK 印刷同一条流水线');
  frames.push({ rgba: new Uint8ClampedArray(frames[frames.length - 1].rgba), delayMs: 2400 });

  // encode at the SS resolution — the frames ARE SS-sized RGBA (text was
  // drawn at SS px), encoding at FRAME_W×FRAME_H would misread them as 1x
  // and crop every frame to its top-left corner
  const gif = encodeGif(FRAME_W * SS, FRAME_H * SS, frames, { maxColors: 256, perFramePalette: true, dither: true, refine: 3 });
  writeFileSync(join(outDir, 'capability-showcase.gif'), gif);
  console.log(`docs/assets/capability-showcase.gif — ${frames.length} frames, ${(gif.length / 1e6).toFixed(2)} MB`);
}
await main();
