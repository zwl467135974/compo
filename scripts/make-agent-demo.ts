/**
 * The README's agent-loop demo GIF — one real project driven end to end
 * through the ops API, every frame an actual `renderProjectPng` result,
 * with the terminal command overlaid. Story: an agent "fixes" a raw photo
 * (desaturated, veiled, vignetted by a real lens profile) with the lensfun
 * per-lens library, the color replacement brush, and a warped title — then
 * verifies with probe. The photo itself is painted procedurally (smooth
 * dusk gradient, glowing sun, hazy ridge layers, film grain) so the GIF
 * reads photographic, and every frame is composed at 2× and downsampled
 * for crisp text.
 * Run: npx tsx scripts/make-agent-demo.ts
 */
import { createCanvas, loadImage, type Canvas as NapiCanvas, type Image as NapiImage } from '@napi-rs/canvas';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { probeProject } from '../src/probe.js';
import { encodeGif } from '../src/gif.js';
import { profileAt } from '../src/lensfun.js';
import { makeStyleWarp, applyWarp } from '../editor/src/text-warp.js';

const W = 640;
const H = 360;
const HORIZON = 232;
const TERM_H = 104; // terminal strip height
const FRAME_W = W + 40;
const FRAME_H = TERM_H + H + 36;
const SS = 2; // supersampling factor — text and gradients stay crisp

const outDir = 'docs/assets';
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'compo-agent-demo-'));
const proj = join(work, 'shot.compo');
mkdirSync(join(proj, 'images'), { recursive: true });
writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
  { format: 'compo-project', version: 9, canvas: { width: W, height: H }, layers: [] }) + '\n');

// ---- 1. the "raw photo", painted procedurally: a dusk scene with a smooth
// multi-stop sky, a blooming sun, three haze-graded ridge layers and film
// grain — then degraded (desaturate + gray veil + REAL lens vignette, so
// the correction step is a real inverse)
let grainSeed = 20261030;
const grainRnd = (): number => {
  grainSeed = (grainSeed * 1103515245 + 12345) & 0x7fffffff;
  return grainSeed / 0x7fffffff;
};
const mixC = (a: [number, number, number], b: [number, number, number], t: number): string =>
  `rgb(${Math.round(a[0] + (b[0] - a[0]) * t)},${Math.round(a[1] + (b[1] - a[1]) * t)},${Math.round(a[2] + (b[2] - a[2]) * t)})`;
const HORIZON_C: [number, number, number] = [214, 148, 92];
const DARK_C: [number, number, number] = [26, 28, 48];

const scene = createCanvas(W, H);
{
  const c = scene.getContext('2d');
  // sky: smooth dusk gradient
  const sky = c.createLinearGradient(0, 0, 0, HORIZON);
  sky.addColorStop(0, '#1c2540');
  sky.addColorStop(0.4, '#3f4d78');
  sky.addColorStop(0.7, '#7d6478');
  sky.addColorStop(0.9, '#c98d5e');
  sky.addColorStop(1, '#eeb572');
  c.fillStyle = sky;
  c.fillRect(0, 0, W, HORIZON);
  // sun: bloom first, soft-edged disc on top
  const sunX = 428, sunY = 146;
  const bloom = c.createRadialGradient(sunX, sunY, 4, sunX, sunY, 150);
  bloom.addColorStop(0, 'rgba(255,240,205,0.9)');
  bloom.addColorStop(0.16, 'rgba(255,216,155,0.5)');
  bloom.addColorStop(0.45, 'rgba(242,176,115,0.2)');
  bloom.addColorStop(1, 'rgba(242,176,115,0)');
  c.fillStyle = bloom;
  c.fillRect(0, 0, W, HORIZON);
  const disc = c.createRadialGradient(sunX - 4, sunY - 4, 2, sunX, sunY, 24);
  disc.addColorStop(0, 'rgba(255,248,232,1)');
  disc.addColorStop(0.55, 'rgba(255,233,182,0.96)');
  disc.addColorStop(0.85, 'rgba(246,207,139,0.55)');
  disc.addColorStop(1, 'rgba(246,207,139,0)');
  c.fillStyle = disc;
  c.beginPath();
  c.arc(sunX, sunY, 24, 0, Math.PI * 2);
  c.fill();
  // three ridge layers with straight-segment peaks and atmospheric
  // perspective; hues stay warm so the brush never mistakes them for sky
  const TAN_C: [number, number, number] = [196, 152, 112];
  const ridge = (base: number, amp: number, seed: number, depth: number): void => {
    let s = seed;
    const rnd = (): number => {
      s = (s * 1103515245 + 12345) & 0x7fffffff;
      return s / 0x7fffffff;
    };
    const ctrl: number[] = [];
    for (let i = 0; i <= 12; i++) ctrl.push(base - amp * (0.2 + 0.8 * rnd()));
    c.beginPath();
    c.moveTo(0, H);
    for (let i = 0; i <= 12; i++) c.lineTo((W * i) / 12, ctrl[i]);
    c.lineTo(W, H);
    c.closePath();
    const g = c.createLinearGradient(0, base - amp, 0, base + 60);
    g.addColorStop(0, mixC(TAN_C, DARK_C, depth));
    g.addColorStop(1, mixC(TAN_C, DARK_C, Math.min(1, depth + 0.16)));
    c.fillStyle = g;
    c.fill();
  };
  ridge(206, 66, 1234567, 0.5);
  ridge(254, 92, 7654321, 0.72);
  ridge(304, 110, 9876543, 0.92);
  const fg = c.createLinearGradient(0, 332, 0, H);
  fg.addColorStop(0, mixC(TAN_C, DARK_C, 0.95));
  fg.addColorStop(1, '#0f1020');
  c.fillStyle = fg;
  c.fillRect(0, 332, W, H - 332);
}
// degrade into the RAW: MILD desaturation + veil (the sky's luminance
// gradient must survive — the color-replace keeps luma, so a flat dull sky
// would come back as a flat blue), grain, then the lens's own vignette
const raw = createCanvas(W, H);
{
  const c = raw.getContext('2d');
  c.drawImage(scene, 0, 0);
  const id = c.getImageData(0, 0, W, H);
  const d = id.data;
  for (let p = 0; p < W * H; p++) {
    const i = p * 4;
    const l = 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2];
    d[i] = d[i] + (l - d[i]) * 0.2 + (grainRnd() - 0.5) * 4;
    d[i + 1] = d[i + 1] + (l - d[i + 1]) * 0.2 + (grainRnd() - 0.5) * 4;
    d[i + 2] = d[i + 2] + (l - d[i + 2]) * 0.2 + (grainRnd() - 0.5) * 4;
  }
  c.putImageData(id, 0, 0);
  const veil = c.createLinearGradient(0, 0, 0, HORIZON + 10);
  veil.addColorStop(0, 'rgba(168,178,198,0.36)');
  veil.addColorStop(0.55, 'rgba(168,178,198,0.24)');
  veil.addColorStop(1, 'rgba(168,178,198,0.04)');
  c.fillStyle = veil;
  c.fillRect(0, 0, W, HORIZON + 10);
}
const LENS = 'Canon EF-M 18-55mm f/3.5-5.6 IS STM';
{
  const profile = profileAt(LENS, 18)!;
  const pid = raw.getContext('2d').getImageData(0, 0, W, H);
  const [k1, k2, k3] = profile.vignette!;
  const d = pid.data;
  const cx = W / 2, cy = H / 2, hd = Math.hypot(cx, cy);
  for (let y = 0; y < H; y++) {
    for (let x = 0; x < W; x++) {
      const r = Math.hypot(x + 0.5 - cx, y + 0.5 - cy) / hd;
      const f = 1 + k1 * r * r + k2 * r ** 4 + k3 * r ** 6;
      const i = (y * W + x) * 4;
      d[i] *= f; d[i + 1] *= f; d[i + 2] *= f;
    }
  }
  raw.getContext('2d').putImageData(pid, 0, 0);
}
const rawPng = join(work, 'raw.png');
writeFileSync(rawPng, raw.toBuffer('image/png'));

// ---- 2. the warped title PNG (the editor's own envelope math, pure module)
const titleCv = createCanvas(W, H);
{
  const c = titleCv.getContext('2d');
  c.font = '700 44px "Microsoft YaHei", system-ui, sans-serif';
  c.fillStyle = '#ffffff';
  c.textBaseline = 'top';
  const text = 'GOLDEN HOUR';
  const warp = makeStyleWarp('arc', 28, 0, 0, false, [140, 40, W - 140, 110])!;
  let x = 0;
  for (const ch of text) {
    const cw = c.measureText(ch).width;
    const p = applyWarp(warp, 150 + x, 52);
    const a = applyWarp(warp, 152 + x, 52);
    const b = applyWarp(warp, 150 + x + 2, 52);
    c.save();
    c.translate(p[0], p[1]);
    c.rotate(Math.atan2(b[1] - a[1], b[0] - a[0]));
    c.fillText(ch, 0, 0);
    c.restore();
    x += cw;
  }
}
const titlePng = join(work, 'title.png');
writeFileSync(titlePng, titleCv.toBuffer('image/png'));

// ---- 3. the stage list (each runs the REAL ops pipeline and renders one
// frame; ramps and sweeps are split into steps so the GIF reads animated)
type Batch = Parameters<typeof applyOps>[1];
interface Stage { cmd: string; note: string; ops?: Batch; probe?: boolean; delayMs: number }
const stages: Stage[] = [
  { cmd: 'compo new shot.compo --width 640 --height 360', note: '新建工程——文档就是一个文件夹', delayMs: 800 },
  {
    cmd: 'compo apply shot.compo 01-import.json',
    note: '导入 RAW 原片（低饱和 + 灰雾 + 镜头暗角）',
    ops: [{
      op: 'addLayer',
      layer: { id: 'photo', name: 'raw', kind: 'image', transform: { x: 0, y: 0, width: W, height: H } },
      imageSource: rawPng,
    }],
    delayMs: 1500,
  },
  {
    cmd: 'compo apply shot.compo 02-lens.json',
    note: `镜头配置库校正——${LENS} @18mm（去暗角）`,
    ops: [{
      op: 'applyLensProfile', id: 'photo', model: LENS, focal: 18,
      parts: { distortion: false, tca: false, vignette: true },
    }],
    delayMs: 1300,
  },
  // the color-replace brush sweeps the dull sky in four passes (the cold
  // veil keeps sky and warm ridge hues far apart, so a tight tolerance
  // never bleeds onto the peaks)
  ...[30, 68, 104, 138].map((y, i): Stage => ({
    cmd: 'compo apply shot.compo 03-color.json',
    note: '颜色替换画笔——灰蒙蒙的天空刷成蓝色',
    ops: [{
      op: 'strokePath', id: 'photo', tool: 'color-replace', mode: 'color',
      size: 84, tolerance: 0.16, sampling: 'continuous',
      limits: 'discontiguous', color: [96, 148, 210],
      points: i % 2 === 0 ? [{ x: 20, y }, { x: 620, y }] : [{ x: 620, y }, { x: 20, y }],
    }],
    delayMs: i === 0 ? 520 : i === 3 ? 620 : 380,
  })),
  // the curves adjustment ramps in — opacity = strength, live
  ...[[0.15, 240], [0.3, 240], [0.45, 520]] .map(([opacity, delayMs]): Stage => ({
    cmd: 'compo apply shot.compo 03-warm.json',
    note: '曲线调整层——整体暖化（图层不透明度 = 强度）',
    ops: (Number(opacity) === 0.15
      ? [{
          op: 'addLayer',
          layer: {
            id: 'warm', name: 'warm it up', kind: 'adjustment', opacity,
            adjustment: {
              type: 'curves',
              points: [{ x: 0, y: 12 }, { x: 128, y: 134 }, { x: 255, y: 250 }],
              channels: {
                red: [{ x: 0, y: 16 }, { x: 128, y: 138 }, { x: 255, y: 255 }],
                blue: [{ x: 0, y: 6 }, { x: 128, y: 124 }, { x: 255, y: 246 }],
              },
            },
          },
        }]
      : [{ op: 'updateLayer', id: 'warm', patch: { opacity } }]) as Batch,
    delayMs: Number(delayMs),
  })),
  // the warped title fades up
  ...[[0.3, 230], [0.65, 230], [1, 560]].map(([opacity, delayMs]): Stage => ({
    cmd: 'compo apply shot.compo 04-title.json',
    note: '变形标题（v9 包络数学）叠加成图',
    ops: (Number(opacity) === 0.3
      ? [{
          op: 'addLayer',
          layer: {
            id: 'title', name: 'title', kind: 'image', blendMode: 'screen', opacity,
            transform: { x: 0, y: 0, width: W, height: H },
            text: { content: 'GOLDEN HOUR', font: '"Microsoft YaHei", system-ui, sans-serif', size: 44, color: [255, 255, 255], align: 'center', warp: { style: 'arc', bend: 28 } },
          },
          imageSource: titlePng,
        }]
      : [{ op: 'updateLayer', id: 'title', patch: { opacity } }]) as Batch,
    delayMs: Number(delayMs),
  })),
  { cmd: 'compo probe shot.compo --at 320,70', note: '验证——精确像素，无需视觉模型', probe: true, delayMs: 2300 },
];

// ---- 4. render each stage + composite the terminal strip at SS× then
// downsample. A NEW command gets three type-on frames first (the agent
// "typing"); the prompt chevron and cursor are DRAWN (no tofu glyphs).
const frames: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
let probeOut = '';
const termFont = (size: number): string => `${size}px Consolas, "Courier New", monospace`;

/** one composed frame around the current composite (returned at 1×) */
const composeFrame = (idx: number, img: NapiImage, cmd: string, note: string, typing = 0): NapiCanvas => {
  const big = createCanvas(FRAME_W * SS, FRAME_H * SS);
  const c = big.getContext('2d');
  c.scale(SS, SS);
  c.fillStyle = '#16181d';
  c.fillRect(0, 0, FRAME_W, TERM_H);
  // prompt chevron, drawn as a path — U+276F is a tofu box in Consolas
  c.strokeStyle = '#3fb950';
  c.lineWidth = 2.4;
  c.lineCap = 'round';
  c.lineJoin = 'round';
  c.beginPath();
  c.moveTo(21, 25);
  c.lineTo(29, 30.5);
  c.lineTo(21, 36);
  c.stroke();
  c.fillStyle = '#e6edf3';
  c.font = termFont(17);
  const shown = typing > 0 ? cmd.slice(0, Math.ceil(cmd.length * typing)) : cmd;
  c.fillText(shown, 42, 36);
  if (typing > 0) {
    // block cursor, drawn — U+258D is also a tofu
    const wShown = c.measureText(shown).width;
    c.fillRect(42 + wShown + 2, 22, 8, 15);
  }
  if (typing === 0) {
    c.fillStyle = '#9db89d';
    c.font = '14px "Microsoft YaHei", system-ui, sans-serif';
    c.fillText(note, 22, 66);
    if (probeOut) {
      c.fillStyle = '#d2a8ff';
      c.font = termFont(14);
      c.fillText(`→ ${probeOut}`, 22, 88);
    }
  }
  c.fillStyle = '#0b0c0f';
  c.fillRect(0, TERM_H, FRAME_W, FRAME_H - TERM_H);
  c.fillStyle = '#2d333b';
  c.fillRect(18, TERM_H + 16, W + 4, H + 4);
  c.drawImage(img, 20, TERM_H + 18);
  // downsample
  const frame = createCanvas(FRAME_W, FRAME_H);
  const fc = frame.getContext('2d');
  fc.imageSmoothingEnabled = true;
  fc.imageSmoothingQuality = 'high';
  fc.drawImage(big, 0, 0, FRAME_W, FRAME_H);
  // DEMO_FRAMES=<dir> dumps each frame as a PNG (GIFs are hard to eyeball)
  if (process.env.DEMO_FRAMES) writeFileSync(join(process.env.DEMO_FRAMES, `f${String(idx).padStart(2, '0')}.png`), frame.toBuffer('image/png'));
  return frame;
};

// 开场标题卡：先讲清楚这段 GIF 是什么（中文）
{
  const big = createCanvas(FRAME_W * SS, FRAME_H * SS);
  const c = big.getContext('2d');
  c.scale(SS, SS);
  c.fillStyle = '#101216';
  c.fillRect(0, 0, FRAME_W, FRAME_H);
  c.fillStyle = '#f0f0f0';
  c.font = '700 34px "Microsoft YaHei", system-ui, sans-serif';
  c.fillText('compo · 修图代理实战', 42, 70);
  c.fillStyle = '#9db89d';
  c.font = '17px "Microsoft YaHei", system-ui, sans-serif';
  c.fillText('RAW 原片 → 成品：每一步都是真实的 ops 命令与渲染', 42, 112);
  c.fillStyle = '#6a737d';
  c.font = '15px "Microsoft YaHei", system-ui, sans-serif';
  c.fillText('镜头校正 · 颜色替换 · 曲线 · 变形标题 · 像素验证', 42, 146);
  c.fillStyle = '#3fb950';
  c.font = '15px Consolas, monospace';
  c.fillText('npx tsx src/cli.ts apply shot.compo 0N-xxx.json', 42, 196);
  const frame = createCanvas(FRAME_W, FRAME_H);
  frame.getContext('2d').drawImage(big, 0, 0, FRAME_W, FRAME_H);
  frames.push({ rgba: new Uint8ClampedArray(frame.getContext('2d')!.getImageData(0, 0, FRAME_W, FRAME_H).data), delayMs: 2000 });
}

let lastCmd = '';
let frameIdx = 0;
for (const [sIdx, stage] of stages.entries()) {
  const png = await renderProjectPng(loadProject(proj));
  const img = await loadImage(png);
  if (stage.cmd !== lastCmd) {
    // type-on: the prompt with a growing command, over the PREVIOUS canvas
    for (const frac of [0.4, 0.72, 1]) {
      const f = composeFrame(frameIdx++, img, stage.cmd, stage.note, frac);
      frames.push({ rgba: new Uint8ClampedArray(f.getContext('2d')!.getImageData(0, 0, FRAME_W, FRAME_H).data), delayMs: 110 });
    }
    lastCmd = stage.cmd;
  }
  if (stage.ops) await applyOps(proj, stage.ops);
  if (stage.probe) {
    const p = await probeProject(proj, { points: [{ x: 320, y: 70 }] });
    probeOut = JSON.stringify({ r: p.points[0].r, g: p.points[0].g, b: p.points[0].b, a: p.points[0].a });
  }
  const png2 = await renderProjectPng(loadProject(proj));
  const f = composeFrame(frameIdx++, await loadImage(png2), stage.cmd, stage.note);
  const data = f.getContext('2d')!.getImageData(0, 0, FRAME_W, FRAME_H).data;
  frames.push({ rgba: new Uint8ClampedArray(data), delayMs: stage.delayMs });
  if (sIdx === stages.length - 1) {
    // one closing hold on the finished frame
    frames.push({ rgba: new Uint8ClampedArray(data), delayMs: 1800 });
  }
}

// per-frame palettes + dithering + k-means refinement: the raw warm frame
// and the graded blue frame never share a palette, photographic gradients
// dither instead of banding, and palette boxes average where pixels live
const gif = encodeGif(FRAME_W, FRAME_H, frames, { maxColors: 256, perFramePalette: true, dither: true, refine: 3 });
writeFileSync(join(outDir, 'agent-loop.gif'), gif);
console.log(`docs/assets/agent-loop.gif — ${frames.length} frames, ${(gif.length / 1e6).toFixed(2)} MB`);
rmSync(work, { recursive: true, force: true });
