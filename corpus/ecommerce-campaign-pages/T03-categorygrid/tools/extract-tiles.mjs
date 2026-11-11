#!/usr/bin/env node
// extract-tiles.mjs — cut the real 金刚区 tile elements (icon + baked CJK
// label) out of the designer showcase sheet into alpha PNGs.
// The mid-right card of the showcase carries one consistent letter-badge
// circle family in two rows of five (美食/烧烤/饮品/午餐/药店 +
// 购物/水果/简餐/签到/外卖) — a real style family, enough for the 2×4 grid.
// The card field is uniform white; a border flood-fill keys it out (icons
// are saturated circles, labels dark text — enclosed whites survive).
// usage: node extract-tiles.mjs <showcase.jpg> <out-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, writeFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";

const src = process.argv[2];
const outDir = process.argv[3];
if (!src || !outDir) { console.error("usage: extract-tiles.mjs <showcase> <out-dir>"); process.exit(2); }
mkdirSync(outDir, { recursive: true });

const img = await loadImage(readFileSync(src));
const cv = createCanvas(img.width, img.height);
const ctx = cv.getContext("2d");
ctx.drawImage(img, 0, 0);
const d = ctx.getImageData(0, 0, img.width, img.height).data;

// probed layout (jingang-iconset-showcase.jpg, mid-right card 645,550 -> 1213,889)
const ROWS = [
  { icons: [596, 672], labels: [688, 712], cols: [[672, 747], [781, 856], [889, 962], [996, 1071], [1104, 1178]] },
  { icons: [744, 820], labels: [836, 860], cols: [[673, 748], [781, 855], [889, 963], [996, 1071], [1117, 1168]] },
];
const NAMES = [
  ["meishi", "shaokao", "yinpin", "wucan", "yaodian"],
  ["gouwu", "shuiguo", "jiancan", "qiandao", "waimai"],
];
const PAD = 17; // half the pitch minus the icon — cell spans the column gap

let n = 0;
const manifest = [];
for (const [r, row] of ROWS.entries()) {
  for (const [c, col] of row.cols.entries()) {
    const x0 = col[0] - PAD, x1 = col[1] + PAD;
    const y0 = row.icons[0] - 12, y1 = row.labels[1] + 6;
    const w = x1 - x0, h = y1 - y0;
    const cell = createCanvas(w, h);
    const cx2 = cell.getContext("2d");
    cx2.drawImage(img, x0, y0, w, h, 0, 0, w, h);
    const ed = cx2.getImageData(0, 0, w, h);
    const ep = ed.data;
    const isField = (i) => ep[i] > 236 && ep[i + 1] > 236 && ep[i + 2] > 238;
    const kill = new Uint8Array(w * h);
    const stack = [];
    for (let x = 0; x < w; x++) stack.push([x, 0], [x, h - 1]);
    for (let y = 0; y < h; y++) stack.push([0, y], [w - 1, y]);
    while (stack.length) {
      const [x, y] = stack.pop();
      if (x < 0 || y < 0 || x >= w || y >= h) continue;
      const p = y * w + x;
      if (kill[p]) continue;
      const i = p * 4;
      if (!isField(i)) continue;
      kill[p] = 1;
      ep[i + 3] = 0;
      stack.push([x + 1, y], [x - 1, y], [x, y + 1], [x, y - 1]);
    }
    cx2.putImageData(ed, 0, 0);
    const name = `tile-${NAMES[r][c]}.png`;
    writeFileSync(join(outDir, name), cell.toBuffer("image/png"));
    manifest.push({ file: name, label: NAMES[r][c], box: [x0, y0, x1, y1], px: `${w}x${h}` });
    n++;
  }
}
writeFileSync(join(outDir, "MANIFEST.json"), JSON.stringify({ source: "jingang-iconset-showcase.jpg mid-right card", count: n, items: manifest }, null, 2));
console.log("tiles written:", n);
console.log(manifest.map((m) => m.file + " " + m.px).join("\n"));
