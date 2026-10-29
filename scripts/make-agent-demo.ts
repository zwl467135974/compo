/**
 * The README's agent-loop demo GIF — one real project driven end to end
 * through the ops API, every frame an actual `renderProjectPng` result,
 * with the terminal command overlaid. Story: an agent "fixes" a raw photo
 * (vignetted, dull sky) with the lensfun per-lens library, the color
 * replacement brush, and a warped title — then verifies with probe.
 * Run: npx tsx scripts/make-agent-demo.ts
 */
import { createCanvas, loadImage, type Canvas as NapiCanvas } from '@napi-rs/canvas';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { applyOps } from '../src/ops.js';
import { loadProject } from '../src/loader.js';
import { renderProjectPng } from '../src/render.js';
import { probeProject } from '../src/probe.js';
import { encodeGif } from '../src/gif.js';
import { profileAt, applyLensProfileRGBA } from '../src/lensfun.js';
import { makeStyleWarp, applyWarp } from '../editor/src/text-warp.js';

const W = 640;
const H = 360;
const TERM_H = 104; // terminal strip height
const FRAME_W = W + 40;
const FRAME_H = TERM_H + H + 36;

const outDir = 'docs/assets';
mkdirSync(outDir, { recursive: true });
const work = mkdtempSync(join(tmpdir(), 'compo-agent-demo-'));
const proj = join(work, 'shot.compo');
mkdirSync(join(proj, 'images'), { recursive: true });
writeFileSync(join(proj, 'manifest.json'), JSON.stringify(
  { format: 'compo-project', version: 9, canvas: { width: W, height: H }, layers: [] }) + '\n');

// ---- 1. the "raw photo": sunset assets composited, then degraded with a
// real lens profile's vignette (so the correction step is a real inverse)
const assets = 'demo/_assets';
const photo = createCanvas(W, H);
{
  const c = photo.getContext('2d');
  c.drawImage(await loadImage(`${assets}/sky.png`), 0, 0, W, H);
  c.globalCompositeOperation = 'screen';
  c.drawImage(await loadImage(`${assets}/sun.png`), 240, 40, 140, 140);
  c.globalCompositeOperation = 'source-over';
  c.drawImage(await loadImage(`${assets}/mountains.png`), 0, 90, W, H - 90);
  // dull it: a gray-yellow cast over the sky (what the color-replace fixes)
  c.fillStyle = 'rgba(200,180,120,0.35)';
  c.fillRect(0, 0, W, 150);
}
const LENS = 'Canon EF-M 18-55mm f/3.5-5.6 IS STM';
const profile = profileAt(LENS, 18)!;
const pid = photo.getContext('2d').getImageData(0, 0, W, H);
// apply the vignette in the degrade direction: multiply by the lens's
// own falloff (1/f would be the correction; f itself darkens the corners)
{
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
  photo.getContext('2d').putImageData(pid, 0, 0);
}
const rawPng = join(work, 'raw.png');
writeFileSync(rawPng, photo.toBuffer('image/png'));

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
    // tangent rotation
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

// ---- 3. the step list (each runs the REAL ops pipeline)
const steps: Array<{ cmd: string; note: string; ops?: Parameters<typeof applyOps>[1]; probe?: boolean }> = [
  { cmd: 'compo new shot.compo --width 640 --height 360', note: 'scaffold' },
  {
    cmd: 'compo apply shot.compo 01-import.json',
    note: 'agent stages the RAW photo (vignetted, dull sky)',
    ops: [{
      op: 'addLayer',
      layer: { id: 'photo', name: 'raw', kind: 'image', transform: { x: 0, y: 0, width: W, height: H } },
      imageSource: rawPng,
    }],
  },
  {
    cmd: 'compo apply shot.compo 02-lens.json',
    note: `applyLensProfile — ${LENS} @ 18mm (vignette)`,
    ops: [{
      op: 'applyLensProfile', id: 'photo', model: LENS, focal: 18,
      parts: { distortion: false, tca: false, vignette: true },
    }],
  },
  {
    cmd: 'compo apply shot.compo 03-color.json',
    note: 'strokePath color-replace — the dull sky, brushed blue',
    ops: [
      {
        op: 'strokePath', id: 'photo', tool: 'color-replace', mode: 'color',
        size: 90, tolerance: 0.32, sampling: 'continuous',
        limits: 'discontiguous', color: [96, 148, 210],
        points: [{ x: 20, y: 40 }, { x: 620, y: 40 }, { x: 20, y: 100 }, { x: 620, y: 100 }],
      },
      {
        op: 'addLayer',
        layer: {
          id: 'warm', name: 'warm it up', kind: 'adjustment', opacity: 0.45,
          adjustment: {
            type: 'curves',
            points: [{ x: 0, y: 12 }, { x: 128, y: 134 }, { x: 255, y: 250 }],
            channels: {
              red: [{ x: 0, y: 16 }, { x: 128, y: 138 }, { x: 255, y: 255 }],
              blue: [{ x: 0, y: 6 }, { x: 128, y: 124 }, { x: 255, y: 246 }],
            },
          },
        },
      },
    ],
  },
  {
    cmd: 'compo apply shot.compo 04-title.json',
    note: 'warped title (the v9 envelope math) rides on top',
    ops: [{
      op: 'addLayer',
      layer: {
        id: 'title', name: 'title', kind: 'image', blendMode: 'screen',
        transform: { x: 0, y: 0, width: W, height: H },
        text: { content: 'GOLDEN HOUR', font: '"Microsoft YaHei", system-ui, sans-serif', size: 44, color: [255, 255, 255], align: 'center', warp: { style: 'arc', bend: 28 } },
      },
      imageSource: titlePng,
    }],
  },
  { cmd: 'compo probe shot.compo --at 320,180', note: 'verify — exact pixels, no vision model', probe: true },
];

// ---- 4. render each step + composite the terminal strip
const frames: Array<{ rgba: Uint8ClampedArray; delayMs: number }> = [];
let probeOut = '';
const termFont = (size: number): string => `${size}px Consolas, "Courier New", monospace`;

for (const [idx, step] of steps.entries()) {
  if (step.ops) await applyOps(proj, step.ops);
  if (step.probe) {
    const p = await probeProject(proj, { points: [{ x: 320, y: 180 }] });
    probeOut = JSON.stringify({ r: p.points[0].r, g: p.points[0].g, b: p.points[0].b, a: p.points[0].a });
  }
  const png = await renderProjectPng(await loadProject(proj));
  const img = await loadImage(png);
  const frame = createCanvas(FRAME_W, FRAME_H);
  const c = frame.getContext('2d');
  // terminal strip
  c.fillStyle = '#16181d';
  c.fillRect(0, 0, FRAME_W, TERM_H);
  c.fillStyle = '#3fb950'; // prompt
  c.font = termFont(17);
  c.fillText('❯', 20, 34);
  c.fillStyle = '#e6edf3';
  c.fillText(step.cmd, 44, 34);
  c.fillStyle = '#8b949e';
  c.font = termFont(14);
  c.fillText(step.note, 22, 66);
  if (probeOut) {
    c.fillStyle = '#d2a8ff';
    c.fillText(`→ ${probeOut}`, 22, 88);
  }
  // canvas area
  c.fillStyle = '#0b0c0f';
  c.fillRect(0, TERM_H, FRAME_W, FRAME_H - TERM_H);
  c.fillStyle = '#2d333b';
  c.fillRect(18, TERM_H + 16, W + 4, H + 4);
  c.drawImage(img, 20, TERM_H + 18);
  const data = c.getImageData(0, 0, FRAME_W, FRAME_H).data;
  // DEMO_FRAMES=<dir> dumps each frame as a PNG (GIFs are hard to eyeball)
  if (process.env.DEMO_FRAMES) writeFileSync(join(process.env.DEMO_FRAMES, `f${idx}.png`), frame.toBuffer('image/png'));
  const last = idx === steps.length - 1;
  frames.push({ rgba: new Uint8ClampedArray(data), delayMs: last ? 2600 : 1500 });
  if (last) {
    // a closing beat: the final frame twice (hold)
    frames.push({ rgba: new Uint8ClampedArray(data), delayMs: 2600 });
  }
}

const gif = encodeGif(FRAME_W, FRAME_H, frames, { maxColors: 200 });
writeFileSync(join(outDir, 'agent-loop.gif'), gif);
console.log(`docs/assets/agent-loop.gif — ${frames.length} frames, ${(gif.length / 1e6).toFixed(2)} MB`);
rmSync(work, { recursive: true, force: true });
