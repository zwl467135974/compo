#!/usr/bin/env node
// shadow-ref.mjs v4 — the wrap-around shadow verification (F14 final)
// 环绕式影子验收:影子 = 产品剪影外 40px 内的灰像素(饱和 ≤0.32,亮度
// 120–250)。平放多件场景的影子环绕每块部件,"脚下带"区域对它们失效
// (watch 运行实测)。ours 与参照件同法量测,ours ≥ max(1000, 40%×参照)。
// usage: node shadow-ref.mjs <ours-transparent.png> <ours-shadow.jpg> <doubao-cutout.png> <doubao-shadow.jpg>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";

const [trP, shP, cutP, refP] = process.argv.slice(2, 6);
if (!trP || !shP || !cutP || !refP) { console.error("usage: node shadow-ref.mjs <transparent.png> <shadow.jpg> <cutout.png> <doubao-shadow.jpg>"); process.exit(2); }

const checks = [];
const REACH = 40;

async function loadGrayProduct(trP, shP) {
  const tr = await loadImage(readFileSync(trP));
  const W = tr.width, H = tr.height;
  const tc = createCanvas(W, H); const tx = tc.getContext("2d");
  tx.drawImage(tr, 0, 0);
  const TD = tx.getImageData(0, 0, W, H).data;
  const sh = await loadImage(readFileSync(shP));
  const sc = createCanvas(W, H); const sx = sc.getContext("2d");
  sx.drawImage(sh, 0, 0);
  const SD = sx.getImageData(0, 0, W, H).data;
  return { W, H, TD, SD };
}

// OURS: the product = the transparent PNG's alpha (>128)
const { W, H, TD, SD } = await loadGrayProduct(trP, shP);

const isProd = (px, py) => px >= 0 && px < W && py >= 0 && py < H && TD[(py * W + px) * 4 + 3] > 128;

function wrapBand(isProdFn, SDdata, Wd, Hd) {
  const lum = (px, py) => { const i = (py * Wd + px) * 4; return Math.round(0.2126 * SDdata[i] + 0.7152 * SDdata[i + 1] + 0.0722 * SDdata[i + 2]); };
  const sat = (px, py) => { const i = (py * Wd + px) * 4; const mx = Math.max(SDdata[i], SDdata[i + 1], SDdata[i + 2]), mn = Math.min(SDdata[i], SDdata[i + 1], SDdata[i + 2]); return mx === 0 ? 0 : (mx - mn) / mx; };
  let n = 0;
  for (let py = 0; py < Hd; py++) for (let px = 0; px < Wd; px++) {
    if (isProdFn(px, py)) continue;
    let near = false;
    for (let dy = -REACH; dy <= REACH && !near; dy++) for (let dx = -REACH; dx <= REACH; dx++)
      if (dx * dx + dy * dy <= REACH * REACH && isProdFn(px + dx, py + dy)) { near = true; break; }
    if (!near) continue;
    if (sat(px, py) <= 0.32) { const l = lum(px, py); if (l >= 120 && l <= 250) n++; }
  }
  return n;
}

const ourWrap = wrapBand(isProd, SD, W, H);

// REFERENCE: the Doubao cutout alpha = its product; its shadow.jpg's gray
// band outside that product
const cut = await loadImage(readFileSync(cutP));
const cw = cut.width, ch = cut.height;
const cc = createCanvas(cw, ch); const cx = cc.getContext("2d");
cx.drawImage(cut, 0, 0);
const CD = cx.getImageData(0, 0, cw, ch).data;
const ref = await loadImage(readFileSync(refP));
const rf = createCanvas(ref.width, ref.height); const rfx = rf.getContext("2d");
rfx.drawImage(ref, 0, 0);
const RD = rfx.getImageData(0, 0, ref.width, ref.height).data;
const isRefProd = (px, py) => px >= 0 && px < cw && py >= 0 && py < ch && CD[(py * cw + px) * 4 + 3] > 128;
const refWrap = wrapBand(isRefProd, RD, ref.width, ref.height);

const floor = Math.max(1000, 0.4 * refWrap);
if (ourWrap < floor)
  checks.push(`shadow-wrap: ours ${ourWrap}px vs floor ${Math.round(floor)} (reference ${refWrap}px) — shadow missing or much weaker than the anchor?`);

const verdict = { ours: { wrapPx: ourWrap }, reference: { wrapPx: refWrap }, floor: Math.round(floor), pass: checks.length === 0, failures: checks };
console.log(JSON.stringify(verdict, null, 2));
process.exit(verdict.pass ? 0 : 1);
