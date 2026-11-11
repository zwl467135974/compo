#!/usr/bin/env node
// gen-grid.mjs — the T03 category-grid generator.
// usage: node gen-grid.mjs compose  → the 2×4 grid from the REAL designer
//        tiles (icon + baked label) + engine CTA pills
//        node gen-grid.mjs draw    → the 无中生有 rung: geometric icon
//        marks + engine titles + pills, no tutorial pixels
// Declares grid-spec.json — the instrument verifies render == declaration.
// Bases are rasterized (the T01/T02 pattern: geometry from the generator,
// finish from the engine). Flat tiles — the shadow/notch convention
// (corpus ISSUES #3) keeps module cards unshadowed.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const rung = process.argv[2] === "draw" ? "draw" : "compose";
const W = 750, H = 390;
mkdirSync("images", { recursive: true });
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

const BG = [244, 241, 234];
const BG_HEX = "#f4f1ea";
const TILE = { w: 170, h: 150, r: 14, fill: [255, 255, 255] };
const COLS = [12, 197, 382, 567];
const ROWS = [30, 210];
const PILL = { w: 64, h: 24, r: 12, fill: [212, 15, 30] };
const ELEM_H = 96;

// R1: eight real tiles from ONE designer family (composition even in
// category rhythm: shop/food/drink/fruit/snack/delivery/check-in/pharmacy)
const PICKS = ["tile-gouwu.png", "tile-meishi.png", "tile-yinpin.png", "tile-shuiguo.png", "tile-jiancan.png", "tile-waimai.png", "tile-qiandao.png", "tile-yaodian.png"];
const R2_TITLES = ["限时秒杀", "大牌钜惠", "新人专享", "直降专区", "免费领取", "签到有礼", "会员日", "直播间"];
const R2_COLORS = [
  [255, 90, 54], [196, 34, 34], [255, 130, 36], [226, 66, 43],
  [240, 98, 46], [244, 154, 20], [196, 34, 34], [60, 90, 200],
];

const spec = {
  rung,
  canvas: { W, H },
  bg: BG,
  tile: { ...TILE, cols: COLS, rows: ROWS },
  elemH: ELEM_H,
  pill: { ...PILL },
  placements: [],
};

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

// tile-card base: padded rounded-rect white card (rasterized; flat)
const cardAsset = () => {
  const pad = 6;
  const aw = TILE.w + pad * 2, ah = TILE.h + pad * 2;
  const cv = createCanvas(aw, ah), x = cv.getContext("2d");
  x.beginPath();
  x.roundRect(pad, pad, TILE.w, TILE.h, TILE.r);
  x.fillStyle = rgb(TILE.fill);
  x.fill();
  return { buf: cv.toBuffer("image/png"), aw, ah, pad };
};

const pillAsset = () => {
  const cv = createCanvas(PILL.w, PILL.h), x = cv.getContext("2d");
  x.beginPath(); x.roundRect(0, 0, PILL.w, PILL.h, PILL.r);
  x.fillStyle = rgb(PILL.fill); x.fill();
  x.font = `bold 14px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#ffffff";
  x.fillText("进店", PILL.w / 2, PILL.h / 2 + 1);
  return cv.toBuffer("image/png");
};

// R2: geometric icon marks (code-drawn — the settled creation rule)
const markAsset = (i, color) => {
  const S = 64;
  const cv = createCanvas(S, S), x = cv.getContext("2d");
  x.beginPath(); x.arc(S / 2, S / 2, S / 2 - 2, 0, Math.PI * 2);
  x.fillStyle = rgb(color); x.fill();
  x.fillStyle = "#ffffff";
  x.strokeStyle = "#ffffff";
  x.lineWidth = 5;
  const c = S / 2;
  switch (i % 8) {
    case 0: // bolt (秒杀)
      x.beginPath();
      x.moveTo(c + 8, 12); x.lineTo(c - 10, c + 4); x.lineTo(c - 1, c + 4); x.lineTo(c - 8, c + 22);
      x.lineTo(c + 10, c - 4); x.lineTo(c + 1, c - 4); x.closePath();
      x.fill();
      break;
    case 1: // crown (大牌)
      x.beginPath();
      x.moveTo(14, 42); x.lineTo(12, 22); x.lineTo(24, 32); x.lineTo(c, 16);
      x.lineTo(40, 32); x.lineTo(52, 22); x.lineTo(50, 42); x.closePath();
      x.fill();
      break;
    case 2: { // gift (新人)
      x.fillRect(14, 28, 36, 22);
      x.fillRect(c - 4, 26, 8, 24);
      x.lineWidth = 4;
      x.beginPath(); x.arc(c - 6, 22, 6, Math.PI, 0); x.stroke();
      x.beginPath(); x.arc(c + 6, 22, 6, Math.PI, 0); x.stroke();
      break;
    }
    case 3: // tag (直降)
      x.beginPath();
      x.moveTo(16, c); x.lineTo(30, 14); x.lineTo(50, 14); x.lineTo(50, 34); x.lineTo(36, 50); x.closePath();
      x.fill();
      x.fillStyle = rgb(color);
      x.beginPath(); x.arc(44, 20, 3.5, 0, Math.PI * 2); x.fill();
      break;
    case 4: // hands/box (免费领)
      x.fillRect(18, 24, 28, 24);
      x.beginPath(); x.moveTo(14, 24); x.lineTo(c, 14); x.lineTo(50, 24); x.closePath();
      x.fill();
      break;
    case 5: { // calendar-check (签到) — the check rides the DISC color:
      // a white check on the white calendar box is invisible (the run-1
      // draw render shipped it that way; the image-by-image gate caught it)
      x.fillRect(14, 18, 36, 32);
      x.fillStyle = rgb(color);
      x.fillRect(14, 18, 36, 8);
      x.strokeStyle = rgb(color); x.lineWidth = 4;
      x.beginPath(); x.moveTo(22, 40); x.lineTo(28, 45); x.lineTo(40, 32); x.stroke();
      break;
    }
    case 6: // gem (会员日)
      x.beginPath();
      x.moveTo(c, 14); x.lineTo(48, 28); x.lineTo(c, 50); x.lineTo(16, 28); x.closePath();
      x.fill();
      break;
    case 7: { // play (直播间)
      x.beginPath(); x.arc(c, c, 15, 0, Math.PI * 2); x.fill();
      x.fillStyle = rgb(color);
      x.beginPath(); x.moveTo(c - 5, c - 9); x.lineTo(c + 9, c); x.lineTo(c - 5, c + 9); x.closePath();
      x.fill();
      break;
    }
  }
  return cv.toBuffer("image/png");
};

const titleAsset = (text, size) => {
  const cv = createCanvas(TILE.w, size + 12), x = cv.getContext("2d");
  x.font = `bold ${size}px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#333333";
  x.fillText(text, TILE.w / 2, (size + 12) / 2);
  return cv.toBuffer("image/png");
};

const ops = [
  { op: "importImage", as: "page-bg", fill: { width: W, height: H, background: BG_HEX } },
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/page-bg.png", transform: { x: 0, y: 0, width: W, height: H } } },
];

const card = cardAsset();
writeFileSync("images/tile-card.png", card.buf);
const pill = pillAsset();
writeFileSync("images/pill.png", pill);

const elDir = join(dirname(fileURLToPath(import.meta.url)), "../../materials/tutorial/web-t03/tiles");

for (let r = 0; r < 2; r++) for (let c = 0; c < 4; c++) {
  const i = r * 4 + c;
  const tx = COLS[c], ty = ROWS[r];
  const id = `t${i}`;
  ops.push({ op: "addLayer", layer: { id: `card-${id}`, kind: "image", imageFile: "images/tile-card.png", transform: { x: tx - card.pad, y: ty - card.pad, width: card.aw, height: card.ah } } });
  if (rung === "compose") {
    const src = PICKS[i];
    const img = await loadImage(readFileSync(join(elDir, src)));
    const h = ELEM_H, w = Math.round((img.width * h) / img.height);
    copyFileSync(join(elDir, src), `images/el-${i}.png`);
    const ex = tx + Math.round((TILE.w - w) / 2), ey = ty + 8;
    ops.push({ op: "addLayer", layer: { id: `el-${i}`, kind: "image", imageFile: `images/el-${i}.png`, transform: { x: ex, y: ey, width: w, height: h } } });
    spec.placements.push({ tile: [tx, ty], elem: { src, at: [ex, ey], w, h, probeInset: 8 } });
  } else {
    writeFileSync(`images/mark-${i}.png`, markAsset(i, R2_COLORS[i]));
    const mx = tx + Math.round((TILE.w - 64) / 2), my = ty + 8;
    ops.push({ op: "addLayer", layer: { id: `mark-${i}`, kind: "image", imageFile: `images/mark-${i}.png`, transform: { x: mx, y: my, width: 64, height: 64 } } });
    writeFileSync(`images/title-${i}.png`, titleAsset(R2_TITLES[i], 20));
    ops.push({ op: "addLayer", layer: { id: `title-${i}`, kind: "image", imageFile: `images/title-${i}.png`, transform: { x: tx, y: ty + 76, width: TILE.w, height: 32 } } });
    spec.placements.push({ tile: [tx, ty], mark: { at: [mx, my], d: 64, color: R2_COLORS[i] }, title: R2_TITLES[i] });
  }
  const px2 = tx + Math.round((TILE.w - PILL.w) / 2), py2 = ty + TILE.h - PILL.h - 10;
  ops.push({ op: "addLayer", layer: { id: `pill-${i}`, kind: "image", imageFile: "images/pill.png", transform: { x: px2, y: py2, width: PILL.w, height: PILL.h } } });
  spec.placements[i].pill = { at: [px2, py2], w: PILL.w, h: PILL.h };
}

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("grid-spec.json", JSON.stringify(spec, null, 2));
console.log(`gen-grid [${rung}]: assets + ops.json + grid-spec.json written`);
