#!/usr/bin/env node
// gen-floor.mjs — the T04 product-floor generator (module templating:
// one card anatomy declared, four slots filled).
// usage: node gen-floor.mjs [variant]  → assets + ops.json + floor-spec.json
//        (no arg = the standard run; "variant" = same template, different
//        prices/badges/copy — the templating proof)
// Cutouts are the listing direction's REGISTERED Doubao-route transparents
// (2026-11-08 runs — the latest route). Bases rasterized, composite via
// engine ops; flat cards per the shadow/notch convention (corpus ISSUES #3).
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const variant = process.argv[2] === "variant";
const W = 750, H = 544;
mkdirSync("images", { recursive: true });
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

const BG = [244, 241, 234];
const BG_HEX = "#f4f1ea";
const CARD = { w: 356, h: 235, r: 16, fill: [255, 255, 255] };
const COLS = [12, 382];
const ROWS = [30, 279];
const RED = [196, 30, 30];
const BADGE_RED = [212, 15, 30];

const LISTING = join(dirname(fileURLToPath(import.meta.url)), "../../../ecommerce-listing/T02-transparent/runs");
const SLOTS = variant
  ? [
      { stem: "watch-gray-bg", price: "¥1099", tag: "券后", sub: "券后¥999", badge: "爆款", badgeColor: [240, 130, 20] },
      { stem: "perfume-pink-bg", price: "¥399", tag: "券后", sub: "券后¥349", badge: "NEW", badgeColor: [60, 130, 60] },
      { stem: "sneaker-urban-bg", price: "¥349", tag: "券后", sub: "券后¥299", badge: "直降", badgeColor: BADGE_RED },
      { stem: "headphones-yellow-bg", price: "¥259", tag: "券后", sub: "券后¥219", badge: "HOT", badgeColor: [226, 66, 43] },
    ]
  : [
      { stem: "headphones-yellow-bg", price: "¥299", tag: "券后", sub: "券后¥269", badge: "直降", badgeColor: BADGE_RED },
      { stem: "perfume-pink-bg", price: "¥459", tag: "券后", sub: "券后¥399", badge: "HOT", badgeColor: [226, 66, 43] },
      { stem: "watch-gray-bg", price: "¥1299", tag: "券后", sub: "券后¥1199", badge: "NEW", badgeColor: [60, 130, 60] },
      { stem: "sneaker-red-bg", price: "¥399", tag: "券后", sub: "券后¥349", badge: "爆款", badgeColor: [240, 130, 20] },
    ];

const spec = {
  rung: variant ? "variant" : "standard",
  canvas: { W, H },
  bg: BG,
  card: { ...CARD, cols: COLS, rows: ROWS },
  pill: { w: 88, h: 30, fill: RED },
  placements: [],
};

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

const cardAsset = () => {
  const pad = 6;
  const aw = CARD.w + pad * 2, ah = CARD.h + pad * 2;
  const cv = createCanvas(aw, ah), x = cv.getContext("2d");
  x.beginPath();
  x.roundRect(pad, pad, CARD.w, CARD.h, CARD.r);
  x.fillStyle = rgb(CARD.fill);
  x.fill();
  return { aw, ah, pad };
};

const badgeAsset = (text, color) => {
  const cv = createCanvas(64, 26), x = cv.getContext("2d");
  x.beginPath();
  x.moveTo(0, 4); x.quadraticCurveTo(0, 0, 4, 0); x.lineTo(60, 0); x.quadraticCurveTo(64, 0, 64, 4);
  x.lineTo(64, 22); x.quadraticCurveTo(64, 26, 60, 26); x.lineTo(0, 26); x.quadraticCurveTo(0, 26, 0, 22);
  x.closePath();
  x.fillStyle = rgb(color);
  x.fill();
  x.font = `bold 15px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#ffffff";
  x.fillText(text, 32, 14);
  return cv.toBuffer("image/png");
};

const priceAsset = (price, tag) => {
  const cv = createCanvas(340, 56), x = cv.getContext("2d");
  x.textBaseline = "alphabetic";
  x.font = `bold 16px ${FONT}`;
  x.fillStyle = "#888888";
  x.fillText(tag, 6, 44);
  x.font = `bold 44px ${FONT}`;
  const g = x.createLinearGradient(0, 10, 0, 54);
  g.addColorStop(0, "#e02020"); g.addColorStop(1, "#b01212");
  x.fillStyle = g;
  x.fillText(price, 46, 48);
  return cv.toBuffer("image/png");
};

const subAsset = (sub) => {
  const cv = createCanvas(200, 24), x = cv.getContext("2d");
  x.font = `16px ${FONT}`;
  x.textBaseline = "middle";
  x.fillStyle = "#999999";
  x.fillText(sub, 2, 12);
  return cv.toBuffer("image/png");
};

const ctaAsset = () => {
  const cv = createCanvas(88, 30), x = cv.getContext("2d");
  x.beginPath(); x.roundRect(0, 0, 88, 30, 15);
  x.fillStyle = rgb(RED); x.fill();
  x.font = `bold 15px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#ffffff";
  x.fillText("马上抢", 44, 16);
  return cv.toBuffer("image/png");
};

const ops = [
  { op: "importImage", as: "page-bg", fill: { width: W, height: H, background: BG_HEX } },
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/page-bg.png", transform: { x: 0, y: 0, width: W, height: H } } },
];

const card = cardAsset();
writeFileSync("images/floor-card.png", (() => {
  const cv = createCanvas(card.aw, card.ah), x = cv.getContext("2d");
  x.beginPath();
  x.roundRect(card.pad, card.pad, CARD.w, CARD.h, CARD.r);
  x.fillStyle = rgb(CARD.fill);
  x.fill();
  return cv.toBuffer("image/png");
})());
const cta = ctaAsset();
writeFileSync("images/cta.png", cta);

for (const [i, slot] of SLOTS.entries()) {
  const r = Math.floor(i / 2), c = i % 2;
  const tx = COLS[c], ty = ROWS[r];
  ops.push({ op: "addLayer", layer: { id: `card-${i}`, kind: "image", imageFile: "images/floor-card.png", transform: { x: tx - card.pad, y: ty - card.pad, width: card.aw, height: card.ah } } });

  // the real cutout (registered latest-route deliverable-transparent.png),
  // fit into the card's image zone (image box 336×150 at card top)
  const srcPath = join(LISTING, `2026-11-08-${slot.stem}`, "deliverable-transparent.png");
  const img = await loadImage(readFileSync(srcPath));
  const h = 150, w = Math.round((img.width * h) / img.height);
  const iw = Math.min(w, 330), ih = Math.round((img.height * iw) / img.width);
  copyFileSync(srcPath, `images/prod-${i}.png`);
  const ix = tx + Math.round((CARD.w - iw) / 2), iy = ty + 6 + Math.round((150 - ih) / 2);
  ops.push({ op: "addLayer", layer: { id: `prod-${i}`, kind: "image", imageFile: `images/prod-${i}.png`, transform: { x: ix, y: iy, width: iw, height: ih } } });

  writeFileSync(`images/badge-${i}.png`, badgeAsset(slot.badge, slot.badgeColor));
  ops.push({ op: "addLayer", layer: { id: `badge-${i}`, kind: "image", imageFile: `images/badge-${i}.png`, transform: { x: tx + 2, y: ty + 2, width: 64, height: 26 } } });

  writeFileSync(`images/price-${i}.png`, priceAsset(slot.price, slot.tag));
  ops.push({ op: "addLayer", layer: { id: `price-${i}`, kind: "image", imageFile: `images/price-${i}.png`, transform: { x: tx + 10, y: ty + 158, width: 340, height: 56 } } });

  writeFileSync(`images/sub-${i}.png`, subAsset(slot.sub));
  // x+215: clear of the widest big price (¥1299 at 44px reaches ~x+200) —
  // the first render's sub sat at x+150 and collided with the figure
  ops.push({ op: "addLayer", layer: { id: `sub-${i}`, kind: "image", imageFile: `images/sub-${i}.png`, transform: { x: tx + 215, y: ty + 172, width: 130, height: 24 } } });

  const px2 = tx + CARD.w - 98, py2 = ty + CARD.h - 40;
  ops.push({ op: "addLayer", layer: { id: `cta-${i}`, kind: "image", imageFile: "images/cta.png", transform: { x: px2, y: py2, width: 88, height: 30 } } });

  spec.placements.push({
    card: [tx, ty],
    image: { src: slot.stem, at: [ix, iy], w: iw, h: ih },
    price: { text: slot.price, slot: [tx + 10, ty + 158, 340, 56] },
    badge: { text: slot.badge, at: [tx + 2, ty + 2], color: slot.badgeColor },
    pill: { at: [px2, py2], w: 88, h: 30 },
  });
}

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("floor-spec.json", JSON.stringify(spec, null, 2));
console.log(`gen-floor [${spec.rung}]: assets + ops.json + floor-spec.json written`);
