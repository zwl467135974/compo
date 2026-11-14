#!/usr/bin/env node
// spread.mjs — T03 acceptance: declared-spec verification of the album
// spread. usage: node spread.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: spread.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "spread-spec.json"), "utf8"));
const L = SPEC.left, R = SPEC.right, G = SPEC.gutter, CAP = SPEC.caption;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check(`dims 3000×1500`, del.width === 3000 && del.height === 1500, `${del.width}×${del.height}`);

// 2-3. page fingerprints: a window per page vs the T02 source mapped
// through the declared fit
const load = async (p) => { const i = await loadImage(readFileSync(p)); const c = createCanvas(i.width, i.height); const cx = c.getContext("2d"); cx.drawImage(i, 0, 0); return { c, x: cx, d: cx.getImageData(0, 0, i.width, i.height).data, w: i.width, h: i.height }; };
{
  const pages = [
    { name: "left", img: await load(join(dir, "images", L.file)), fit: L.fit, pageX: 0,
      win: [500, 300, 260, 180] }, // the groom's face zone (page coords)
    { name: "right", img: await load(join(dir, "images", R.file)), fit: R.fit, pageX: 1500,
      win: [1750, 500, 300, 160] }, // the couple + sky zone (page coords)
  ];
  for (const pg of pages) {
    // MEAN delta: these windows sit on high-frequency content (beard, waves)
    // where two different resamplers' AA phase dominates a max statistic —
    // the T01 lesson generalized
    let sum = 0, n = 0;
    const f = pg.fit;
    for (let yy = 0; yy < pg.win[3]; yy += 4) for (let xx = 0; xx < pg.win[2]; xx += 4) {
      const px = pg.win[0] + xx - pg.pageX + f.x0, py = pg.win[1] + yy + f.y0; // the layer sits at -f.y0: page.y + f.y0 = scaled.y
      const sx = Math.round(px / f.scale), sy = Math.round(py / f.scale);
      const di = ((pg.win[1] + yy) * del.width + pg.win[0] + xx) * 4;
      const ri = (sy * pg.img.w + sx) * 4;
      sum += Math.max(Math.abs(d[di] - pg.img.d[ri]), Math.abs(d[di + 1] - pg.img.d[ri + 1]), Math.abs(d[di + 2] - pg.img.d[ri + 2]));
      n++;
    }
    const mean = sum / n;
    check(`${pg.name} fingerprint (mean Δ≤8)`, mean <= 8, `mean Δ${mean.toFixed(1)}`);
  }
}

// 4. gutter white
{
  const [gx, gy, gw, gh] = G.box;
  let n = 0, white = 0;
  for (let yy = gy; yy < gy + gh; yy++) for (let xx = gx; xx < gx + gw; xx++) {
    if (luma(get(xx, yy)) >= 230) white++; n++;
  }
  check(`gutter white ≥90%`, white / n >= 0.9, `${((100 * white) / n).toFixed(1)}%`);
}

// 5. caption dark ink
{
  const [wx, wy, ww, wh] = CAP.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    if (luma(get(xx, yy)) <= 110) ink++; n++;
  }
  check(`caption dark ink ≥${CAP.darkMin * 100}%`, ink / n >= CAP.darkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 6. tone continuity — the two pages' warmth delta (the T02 register survives)
{
  const warmth = (x0) => {
    let acc = 0, n = 0;
    for (let yy = 200; yy < 1300; yy += 10) for (let xx = x0 + 100; xx < x0 + 1400; xx += 10) {
      const p = get(xx, yy);
      if (p[0] > 120 && p[2] > 60) { acc += p[0] / p[2]; n++; }
    }
    return acc / n;
  };
  const delta = Math.abs(warmth(0) - warmth(1500));
  // the band is crop-weighted-wider than T02's full-image 0.036: the spread
  // crops shift each page's warm population (skin vs sunset sky)
  check(`tone continuity Δwarmth ≤${SPEC.warmthDeltaMax} (crop-weighted)`, delta <= SPEC.warmthDeltaMax, `Δ${delta.toFixed(3)}`);
}

// 7. safe zone — geometry
{
  const mz = SPEC.safeZone;
  const bad = CAP.pos[0] < mz || CAP.pos[1] < mz || CAP.pos[0] + CAP.boxW > 3000 - mz || CAP.pos[1] + Math.round(CAP.size * 1.3) > 1500 - mz;
  check(`safe zone ${mz}px (caption inside)`, !bad, bad ? "caption crosses" : "inside");
}

function get(xx, yy) { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; }

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
