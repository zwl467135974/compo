#!/usr/bin/env node
// gen-admain.mjs — the T01 直通车主图 generator: the conversion
// composition from the real 900×900 reference, at 800×800.
// usage: node gen-admain.mjs [variant]
// Declares ad-spec.json — the instrument verifies render == declaration.
// Bases rasterized (the T01-kv pattern); flat surfaces, no layer shadows
// on notched shapes (corpus ISSUES #3 convention; badges/pills here have
// no notches but keep the flat module discipline).
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const variant = process.argv[2] === "variant";
// T02's batch grammar: --config <json> overrides the slot/color theme —
// the SAME layout, distinct conversion messages (the direction's speed claim)
const cfgIdx = process.argv.indexOf("--config");
const CFG = cfgIdx >= 0 ? JSON.parse(readFileSync(process.argv[cfgIdx + 1], "utf8")) : {};
const W = 800, H = 800;
mkdirSync("images", { recursive: true });
const FONT = '"Microsoft YaHei", system-ui, sans-serif';
const hex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

let FRAME = [232, 112, 32];          // festive orange frame
let BG_TOP = [252, 214, 150], BG_BOT = [250, 190, 110]; // warm field inside the frame
const STAGE = [255, 255, 255];
const RED = [206, 26, 26];
let BADGE_FILL = RED;
const CREAM = [250, 232, 200];
const INK = [255, 255, 255];

const SLOTS = Object.assign(
  variant
    ? { product: "sneaker-red-bg", price: "¥199", sub: "券后¥179", ribbon: "限时秒杀", gift: "运动袜×3双" }
    : { product: "headphones-yellow-bg", price: "¥369.9", sub: "券后¥339", ribbon: "现货速发", gift: "素材本/错题本" },
  CFG.slots || {},
);
if (CFG.colors) {
  if (CFG.colors.frame) FRAME = CFG.colors.frame;
  if (CFG.colors.bgTop) BG_TOP = CFG.colors.bgTop;
  if (CFG.colors.bgBot) BG_BOT = CFG.colors.bgBot;
  if (CFG.colors.badge) BADGE_FILL = CFG.colors.badge;
}

const spec = {
  rung: variant ? "variant" : "standard",
  canvas: { W, H },
  frame: { w: 10, color: FRAME },
  field: { top: BG_TOP, bot: BG_BOT },
  stage: { box: [30, 30, 540, 620], fill: STAGE, r: 18 },
  rail: {
    header: { box: [586, 46, 190, 44], fill: RED },
    cards: [
      { box: [586, 100, 190, 190], fill: CREAM, label: (CFG.slots && CFG.slots.gift) || (variant ? SLOTS.gift : "素材本/错题本") },
      { box: [586, 306, 190, 190], fill: CREAM, label: (CFG.slots && CFG.slots.gift) || (variant ? SLOTS.gift : "素材本/错题本") },
    ],
  },
  badge: { box: [26, 628, 230, 66], fill: BADGE_FILL, text: (CFG.slots && CFG.slots.badge) || "官方正版" },
  ribbon: { box: [26, 700, 190, 34], fill: [250, 210, 90], text: SLOTS.ribbon },
  banner: { box: [0, 740, 800, 60], fill: RED, text: "官方直营 正品保证" },
  wedge: { box: [600, 700, 200, 100], fill: RED, tag: "优惠到手价", price: SLOTS.price },
  product: { stem: SLOTS.product, box: [70, 70, 460, 520] },
};

// ── bases ──
const fieldAsset = () => {
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, rgb(BG_TOP)); g.addColorStop(1, rgb(BG_BOT));
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  return cv.toBuffer("image/png");
};
const stageAsset = () => {
  const pad = 8;
  const [sx, sy, sw, sh] = spec.stage.box;
  const cv = createCanvas(sw + pad * 2, sh + pad * 2), x = cv.getContext("2d");
  x.beginPath(); x.roundRect(pad, pad, sw, sh, spec.stage.r);
  x.fillStyle = rgb(STAGE); x.fill();
  return { buf: cv.toBuffer("image/png"), aw: sw + pad * 2, ah: sh + pad * 2, pad };
};
const chipAsset = (w, h, r, fill) => {
  const cv = createCanvas(w, h), x = cv.getContext("2d");
  x.beginPath(); x.roundRect(0, 0, w, h, r);
  x.fillStyle = rgb(fill); x.fill();
  return cv.toBuffer("image/png");
};
const textOn = (w, h, draw) => {
  const cv = createCanvas(w, h), x = cv.getContext("2d");
  draw(x);
  return cv.toBuffer("image/png");
};

writeFileSync("images/field.png", fieldAsset());
const stage = stageAsset();
writeFileSync("images/stage.png", stage.buf);
writeFileSync("images/rail-header.png", textOn(190, 44, (x) => {
  x.beginPath(); x.roundRect(0, 0, 190, 44, 10); x.fillStyle = rgb(RED); x.fill();
  x.font = `bold 26px ${FONT}`; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#ffffff"; x.fillText("超值赠品", 95, 23);
}));
for (const [i, c] of spec.rail.cards.entries()) {
  writeFileSync(`images/giftcard-${i}.png`, chipAsset(c.box[2], c.box[3], 12, c.fill));
  writeFileSync(`images/gift-${i}.png`, textOn(c.box[2], 34, (x) => {
    x.beginPath(); x.roundRect(0, 0, c.box[2], 34, 8); x.fillStyle = rgb(RED); x.fill();
    x.beginPath(); x.arc(17, 17, 13, 0, Math.PI * 2); x.fillStyle = "#ffffff"; x.fill();
    x.font = `bold 15px ${FONT}`; x.textAlign = "center"; x.textBaseline = "middle";
    x.fillStyle = rgb(RED); x.fillText("赠", 17, 18);
    x.fillStyle = "#ffffff"; x.textAlign = "left";
    x.fillText(c.label.slice(0, 9), 34, 18);
  }));
}
// badge cluster: flame-ish red badge + cream ribbon
writeFileSync("images/badge.png", textOn(230, 66, (x) => {
  x.beginPath();
  x.moveTo(8, 8); x.lineTo(222, 8); x.lineTo(214, 58); x.lineTo(16, 58); x.closePath();
  x.fillStyle = rgb(BADGE_FILL); x.fill();
  x.font = `900 44px ${FONT}`; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#ffe9a8"; x.fillText(spec.badge.text, 115, 34);
}));
writeFileSync("images/ribbon.png", textOn(190, 34, (x) => {
  x.beginPath(); x.roundRect(0, 0, 190, 34, 6); x.fillStyle = rgb(spec.ribbon.fill); x.fill();
  x.font = `bold 20px ${FONT}`; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = rgb(RED); x.fillText(spec.ribbon.text, 95, 18);
}));
writeFileSync("images/banner.png", textOn(610, 60, (x) => {
  x.fillStyle = rgb(RED); x.fillRect(0, 0, 610, 60);
  x.font = `900 34px ${FONT}`; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#ffffff"; x.fillText(spec.banner.text, 305, 31);
}));
writeFileSync("images/wedge.png", textOn(200, 100, (x) => {
  x.beginPath();
  x.moveTo(16, 0); x.lineTo(200, 0); x.lineTo(200, 100); x.lineTo(0, 100); x.lineTo(0, 16); x.closePath();
  x.fillStyle = rgb(RED); x.fill();
  x.beginPath(); x.roundRect(18, 12, 150, 30, 15); x.fillStyle = "#ffffff"; x.fill();
  x.font = `bold 19px ${FONT}`; x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = rgb(RED); x.fillText("优惠到手价", 93, 28);
  x.font = `900 44px ${FONT}`; x.fillStyle = "#ffffff"; x.textAlign = "center";
  x.fillText(spec.wedge.price, 108, 70);
}));

// the real cutout, fit into the stage's image zone
const LISTING = join(dirname(fileURLToPath(import.meta.url)), "../../../ecommerce-listing/T02-transparent/runs");
const srcPath = join(LISTING, `2026-11-08-${SLOTS.product}`, "deliverable-transparent.png");
const img = await loadImage(readFileSync(srcPath));
copyFileSync(srcPath, "images/product.png");
const ih = 420, iw = Math.round((img.width * ih) / img.height);
const iw2 = Math.min(iw, 460), ih2 = Math.round((img.height * iw2) / img.width);
const ix = spec.product.box[0] + Math.round((spec.product.box[2] - iw2) / 2);
const iy = spec.product.box[1] + 30 + Math.round((spec.product.box[3] - 60 - ih2) / 2);
spec.product.placed = { at: [ix, iy], w: iw2, h: ih2 };

// ── ops ──
const ops = [
  { op: "importImage", as: "field-bg", fill: { width: W, height: H, background: hex(BG_TOP) } },
  { op: "addLayer", layer: { id: "field", kind: "image", imageFile: "images/field.png", transform: { x: 0, y: 0, width: W, height: H } } },
  // the festive frame: four orange strips on top
  { op: "addLayer", layer: { id: "frame-t", kind: "image", imageFile: "images/frame-t.png", transform: { x: 0, y: 0, width: W, height: spec.frame.w } } },
  { op: "addLayer", layer: { id: "frame-b", kind: "image", imageFile: "images/frame-t.png", transform: { x: 0, y: H - spec.frame.w, width: W, height: spec.frame.w } } },
  { op: "addLayer", layer: { id: "frame-l", kind: "image", imageFile: "images/frame-l.png", transform: { x: 0, y: 0, width: spec.frame.w, height: H } } },
  { op: "addLayer", layer: { id: "frame-r", kind: "image", imageFile: "images/frame-l.png", transform: { x: W - spec.frame.w, y: 0, width: spec.frame.w, height: H } } },
  { op: "addLayer", layer: { id: "stage", kind: "image", imageFile: "images/stage.png", transform: { x: spec.stage.box[0] - stage.pad, y: spec.stage.box[1] - stage.pad, width: stage.aw, height: stage.ah } } },
  { op: "addLayer", layer: { id: "product", kind: "image", imageFile: "images/product.png", transform: { x: ix, y: iy, width: iw2, height: ih2 } } },
  { op: "addLayer", layer: { id: "rail-header", kind: "image", imageFile: "images/rail-header.png", transform: { x: spec.rail.header.box[0], y: spec.rail.header.box[1], width: 190, height: 44 } } },
];
for (const [i, c] of spec.rail.cards.entries()) {
  ops.push({ op: "addLayer", layer: { id: `giftcard-${i}`, kind: "image", imageFile: `images/giftcard-${i}.png`, transform: { x: c.box[0], y: c.box[1], width: c.box[2], height: c.box[3] } } });
  ops.push({ op: "addLayer", layer: { id: `gift-${i}`, kind: "image", imageFile: `images/gift-${i}.png`, transform: { x: c.box[0], y: c.box[1] + 6, width: c.box[2], height: 34 } } });
}
ops.push({ op: "addLayer", layer: { id: "badge", kind: "image", imageFile: "images/badge.png", transform: { x: spec.badge.box[0], y: spec.badge.box[1], width: 230, height: 66 } } });
ops.push({ op: "addLayer", layer: { id: "ribbon", kind: "image", imageFile: "images/ribbon.png", transform: { x: spec.ribbon.box[0], y: spec.ribbon.box[1], width: 190, height: 34 } } });
ops.push({ op: "addLayer", layer: { id: "banner", kind: "image", imageFile: "images/banner.png", transform: { x: 0, y: 740, width: 800, height: 60 } } });
ops.push({ op: "addLayer", layer: { id: "wedge", kind: "image", imageFile: "images/wedge.png", transform: { x: spec.wedge.box[0], y: spec.wedge.box[1], width: 200, height: 100 } } });

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("ad-spec.json", JSON.stringify(spec, null, 2));

// frame strips (single-color canvases)
{
  const cv = createCanvas(W, spec.frame.w), x = cv.getContext("2d");
  x.fillStyle = rgb(FRAME); x.fillRect(0, 0, W, spec.frame.w);
  writeFileSync("images/frame-t.png", cv.toBuffer("image/png"));
  const cv2 = createCanvas(spec.frame.w, H), x2 = cv2.getContext("2d");
  x2.fillStyle = rgb(FRAME); x2.fillRect(0, 0, spec.frame.w, H);
  writeFileSync("images/frame-l.png", cv2.toBuffer("image/png"));
}
console.log(`gen-admain [${spec.rung}]: assets + ops.json + ad-spec.json written (${SLOTS.product} ${SLOTS.price})`);
