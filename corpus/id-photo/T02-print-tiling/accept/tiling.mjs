#!/usr/bin/env node
// tiling.mjs — T02 acceptance: the print sheet judged as bands.
// usage: node tiling.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: tiling.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "tiling-spec.json"), "utf8"));
const C = SPEC.cell;
const W = SPEC.canvas.W, H = SPEC.canvas.H;
const BLUE = [67, 142, 219];

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const src = await loadImage(readFileSync(join(dir, "images", "blue-spec.jpg")));
const grab = async (img) => { const c = createCanvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
const D = await grab(del), S = await grab(src);
const get = (xx, yy) => { const i = (yy * D.w + xx) * 4; return [D.d[i], D.d[i + 1], D.d[i + 2]]; };
const getSrc = (xx, yy) => { const i = (yy * S.w + xx) * 4; return [S.d[i], S.d[i + 1], S.d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims ${W}×${H}`, del.width === W && del.height === H, `${del.width}×${del.height}`);

// per-cell: bg corners ≈ blue + the face window vs the spec photo mapped
let cellsOk = true;
const faceMeans = [];
for (let r = 0; r < C.rows; r++) for (let c = 0; c < C.cols; c++) {
  const cx = C.x0 + c * C.dx, cy = C.y0 + r * C.dy;
  const tag = `cell r${r}c${c}`;
  const corners = [[cx + 4, cy + 4], [cx + C.w - 4, cy + 4], [cx + 4, cy + C.h - 4], [cx + C.w - 4, cy + C.h - 4]];
  let cornerOk = true, bad = "";
  for (const [px, py] of corners) {
    const p = get(px, py);
    if (Math.abs(p[0] - BLUE[0]) > 12 || Math.abs(p[1] - BLUE[1]) > 12 || Math.abs(p[2] - BLUE[2]) > 12) { cornerOk = false; bad = `got [${p.map(Math.round).join(",")}] @${px},${py}`; }
  }
  if (!cornerOk) cellsOk = false;
  check(`${tag} bg corners ≈ blue`, cornerOk, bad || "blue");

  // the face window vs the spec photo mapped (cell → spec: ×3)
  const fwin = [cx + 60, cy + 90, 175, 160];
  let sum = 0, n = 0;
  for (let yy = 0; yy < fwin[3]; yy += 2) for (let xx = 0; xx < fwin[2]; xx += 2) {
    const p = get(fwin[0] + xx, fwin[1] + yy);
    const q = getSrc((fwin[0] - cx + xx) * 3, (fwin[1] - cy + yy) * 3);
    sum += Math.max(Math.abs(p[0] - q[0]), Math.abs(p[1] - q[1]), Math.abs(p[2] - q[2])); n++;
  }
  const mean = sum / n;
  faceMeans.push(mean);
  if (mean > 10) cellsOk = false;
  check(`${tag} face (mean Δ≤10)`, mean <= 10, `mean Δ${mean.toFixed(1)}`);
}
check(`all 8 cells content ok`, cellsOk, `worst face Δ${Math.max(...faceMeans).toFixed(1)}`);

// gutters white — the bands between the cells
{
  // the bands sit STRICTLY inside the 20px gutters (cell edges +4, gutter −4)
  const bands = [];
  for (let c = 0; c < C.cols - 1; c++) bands.push([C.x0 + (c + 1) * C.dx - 16, 4, 12, H - 8]);
  bands.push([4, C.y0 + C.h + 4, W - 8, 12]);
  let bad = "";
  for (const [i, [bx, by, bw, bh]] of bands.entries()) {
    let acc = 0, n = 0;
    for (let yy = by; yy < by + bh; yy += 2) for (let xx = bx; xx < bx + bw; xx += 2) { acc += luma(get(xx, yy)); n++; }
    const mean = acc / n;
    if (mean < 248) bad += ` band${i}=${mean.toFixed(0)}`;
  }
  check(`gutters white ≥248`, bad === "", bad || "all white");
}

// sheet margins white — the outer frame band 20px inside the sheet edge
{
  let acc = 0, n = 0, bad = 0;
  const bands = [[0, 0, W, 20], [0, H - 20, W, 20], [0, 0, 20, H], [W - 20, 0, 20, H]];
  for (const [bx, by, bw, bh] of bands) {
    for (let yy = by; yy < by + bh; yy += 2) for (let xx = bx; xx < bx + bw; xx += 2) {
      const l = luma(get(xx, yy)); acc += l; n++;
      if (l < 248) bad++;
    }
  }
  const mean = acc / n;
  check(`sheet margins white ≥248 (mean) + ≤2% dark`, mean >= 248 && bad / n <= 0.02, `mean ${mean.toFixed(0)}, dark ${(100 * bad / n).toFixed(1)}%`);
}

// content extent — no photo px beyond the grid's right edge
{
  const rightEdge = C.x0 + 3 * C.dx + C.w;
  let beyond = 0;
  for (let yy = C.y0; yy < Math.min(C.y0 + 2 * C.h, H); yy += 4) for (let xx = rightEdge + 5; xx < Math.min(rightEdge + 200, W); xx += 4) {
    if (luma(get(xx, yy)) < 235) beyond++;
  }
  check(`no content beyond the grid's right edge`, beyond === 0, `${beyond} px`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
