#!/usr/bin/env node
// gen-strip.mjs — the T02 coupon-strip generator, rung R2 (draw).
// usage: node gen-strip.mjs draw     → assets + ops.json + strip-spec.json
//        node gen-strip.mjs compose  → the R1 strip from the tutorial's
//        real elements (the segmented alpha PNGs via importImage).
// The generator declares the design (strip-spec.json) — the instrument
// verifies render == declaration. Bases are rasterized (the T01/F11
// pattern: geometry from the generator, finish from the engine — the
// ticket drop shadows render through engine layer effects at angle 90,
// the verified convention).
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const rung = process.argv[2] === "compose" ? "compose" : "draw";
const W = 750, H = 240;
mkdirSync("images", { recursive: true });
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

// ── the declared design ──
const TICKETS = [
  { x: 12, amount: "¥20", threshold: "满168元可用" },
  { x: 262, amount: "¥50", threshold: "满388元可用" },
  { x: 512, amount: "¥120", threshold: "满888元可用" },
];
const TY = 40, TW = 226, TH = 160;           // ticket geometry
const SEP = 136;                              // separator offset in the ticket
const SEP_DASH = 9, SEP_GAP = 7, SEP_W = 2.5; // the tear-off dash period
const BG = [244, 241, 234];                   // page field (warm paper)
const BG_HEX = "#f4f1ea";                     // the ops vocabulary wants hex fills
const BODY_TOP = [200, 32, 46], BODY_BOT = [158, 17, 32];
const DASH_COLOR = [122, 12, 22];
const BUTTON = [255, 211, 77];
const BADGE = [212, 15, 30];
const NOTCH_R = 10, ASSET_PAD = 12;           // body asset padded so the engine shadow has room

const spec = {
  rung,
  canvas: { W, H },
  bg: BG,
  ticket: { y: TY, w: TW, h: TH },
  tickets: TICKETS.map((t) => ({ ...t })),
  separator: { offset: SEP, dash: SEP_DASH, gap: SEP_GAP, width: SEP_W, color: DASH_COLOR },
  notch: { r: NOTCH_R },
  body: { top: BODY_TOP, bot: BODY_BOT, radius: 12 },
  button: { w: 74, h: 34, color: BUTTON },
  badge: { r: 18, color: BADGE },
};

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

// ── R1: the strip from the tutorial's REAL elements ──
// the airmail tickets (the template's own strip vocabulary: striped frame,
// 抢 badge, dashed threshold band) at native aspect, aligned on the row
if (rung === "compose") {
  const SRC = ["coupon-09.png", "coupon-10.png", "coupon-11.png"];
  const ELDIR = join(dirname(fileURLToPath(import.meta.url)), "../../materials/tutorial/web/elements");
  const placed = [];
  for (let i = 0; i < 3; i++) {
    const img = await loadImage(readFileSync(join(ELDIR, SRC[i])));
    const h = 160, w = Math.round((img.width * h) / img.height);
    copyFileSync(join(ELDIR, SRC[i]), "images/el-" + i + ".png");
    placed.push({ src: SRC[i], x: TICKETS[i].x, y: TY, w, h, meanProbe: [TICKETS[i].x + Math.round(w / 2), TY + 80] });
  }
  spec.compose = placed;
  const ops = [
    // importImage only STAGES pixels (format.md 611) — the field needs its
    // own layer on top of it (the first run rendered a black field: the fill
    // import with no layer)
    { op: "importImage", as: "page-bg", fill: { width: W, height: H, background: BG_HEX } },
    { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/page-bg.png", transform: { x: 0, y: 0, width: W, height: H } } },
  ];
  for (const [i, p] of placed.entries()) {
    ops.push({ op: "addLayer", layer: { id: `el-${i}`, kind: "image", imageFile: `images/el-${i}.png`, transform: { x: p.x, y: p.y, width: p.w, height: p.h } } });
  }
  writeFileSync("ops.json", JSON.stringify(ops, null, 2));
  writeFileSync("strip-spec.json", JSON.stringify(spec, null, 2));
  console.log("gen-strip [compose]: element strip declared + ops written");
  process.exit(0);
}

// ── R2 draw assets ──
// body: padded rounded-rect, vertical red gradient, TRANSPARENT notch holes
// at the separator ends — the engine's shadow derives from the layer alpha,
// so the holes cut the silhouette (no shadow painted across a notch) and
// the page field shows through at render time
const bodyAsset = () => {
  const aw = TW + ASSET_PAD * 2, ah = TH + ASSET_PAD * 2 + 6; // extra room below for the shadow
  const cv = createCanvas(aw, ah), x = cv.getContext("2d");
  const bx = ASSET_PAD, by = ASSET_PAD;
  x.beginPath();
  x.roundRect(bx, by, TW, TH, 12);
  const g = x.createLinearGradient(0, by, 0, by + TH);
  g.addColorStop(0, rgb(BODY_TOP));
  g.addColorStop(1, rgb(BODY_BOT));
  x.fillStyle = g;
  x.fill();
  for (const cy of [by, by + TH]) {
    x.save();
    x.globalCompositeOperation = "destination-out";
    x.beginPath();
    x.arc(bx + SEP, cy, NOTCH_R, 0, Math.PI * 2);
    x.fill();
    x.restore();
  }
  return { buf: cv.toBuffer("image/png"), aw, ah };
};

// one vertical dash run (the tear-off line between the notches)
const dashAsset = () => {
  const y0 = ASSET_PAD + NOTCH_R + 4, y1 = ASSET_PAD + TH - NOTCH_R - 4;
  const wpx = Math.ceil(SEP_W) + 2;
  const cv = createCanvas(wpx, y1 - y0), x = cv.getContext("2d");
  x.fillStyle = rgb(DASH_COLOR);
  for (let y = 0; y < y1 - y0 - SEP_DASH; y += SEP_DASH + SEP_GAP) x.fillRect(1, y, SEP_W, SEP_DASH);
  return { buf: cv.toBuffer("image/png"), w: wpx, h: y1 - y0, y0 };
};

// gold 鎏金 amount type: vertical gold gradient fill (the T01 rasterizer);
// wide values auto-fit — a 3-digit amount at 64px crosses the tear line,
// and the real templates never let the type cross the dash (the run-1
// instrument caught exactly that on ¥120)
const amountAsset = (text) => {
  const size = text.length > 3 ? 52 : 64;
  const cv = createCanvas(TW, 94), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, 94);
  g.addColorStop(0, "#fff3c4"); g.addColorStop(0.5, "#ffd34d"); g.addColorStop(1, "#b8860b");
  x.font = `bold ${size}px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = g;
  x.fillText(text, SEP / 2 + 6, 50);
  return cv.toBuffer("image/png");
};

const thresholdAsset = (text) => {
  const cv = createCanvas(TW, 30), x = cv.getContext("2d");
  x.font = `bold 20px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#ffffff";
  x.fillText(text, SEP / 2 + 6, 15);
  return cv.toBuffer("image/png");
};

const buttonAsset = () => {
  const cv = createCanvas(74, 34), x = cv.getContext("2d");
  x.beginPath(); x.roundRect(0, 0, 74, 34, 17);
  x.fillStyle = rgb(BUTTON); x.fill();
  x.font = `bold 22px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = rgb(BODY_BOT);
  x.fillText("领取", 37, 18);
  return cv.toBuffer("image/png");
};

const badgeAsset = () => {
  const cv = createCanvas(44, 44), x = cv.getContext("2d");
  x.beginPath(); x.arc(22, 22, 18, 0, Math.PI * 2);
  x.fillStyle = rgb(BADGE); x.fill();
  x.font = `bold 20px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = "#ffffff";
  x.fillText("抢", 22, 23);
  return cv.toBuffer("image/png");
};

const body = bodyAsset();
writeFileSync("images/ticket-body.png", body.buf);
const dash = dashAsset();
writeFileSync("images/ticket-dash.png", dash.buf);
for (let i = 0; i < 3; i++) {
  writeFileSync(`images/amount-${i}.png`, amountAsset(TICKETS[i].amount));
  writeFileSync(`images/threshold-${i}.png`, thresholdAsset(TICKETS[i].threshold));
}
writeFileSync("images/btn.png", buttonAsset());
writeFileSync("images/badge.png", badgeAsset());

// ── ops: page field (importImage stages, the bg layer shows it), then per
// ticket: body (flat — NO engine shadow: the shadow's occlusion semantics
// fill the notched silhouette's holes with shadow, so a notched flat module
// must stay unshadowed; recorded as engine-finding) → dash → type → button → badge ──
const ops = [
  { op: "importImage", as: "page-bg", fill: { width: W, height: H, background: BG_HEX } },
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/page-bg.png", transform: { x: 0, y: 0, width: W, height: H } } },
];
for (let i = 0; i < 3; i++) {
  const t = TICKETS[i];
  ops.push({ op: "addLayer", layer: { id: `body-${i}`, kind: "image", imageFile: "images/ticket-body.png", transform: { x: t.x - ASSET_PAD, y: TY - ASSET_PAD, width: body.aw, height: body.ah } } });
  ops.push({ op: "addLayer", layer: { id: `dash-${i}`, kind: "image", imageFile: "images/ticket-dash.png", transform: { x: t.x + SEP - dash.w / 2, y: TY + dash.y0 - ASSET_PAD, width: dash.w, height: dash.h } } });
  ops.push({ op: "addLayer", layer: { id: `amount-${i}`, kind: "image", imageFile: `images/amount-${i}.png`, transform: { x: t.x, y: TY + 26, width: TW, height: 94 } } });
  ops.push({ op: "addLayer", layer: { id: `threshold-${i}`, kind: "image", imageFile: `images/threshold-${i}.png`, transform: { x: t.x, y: TY + 124, width: TW, height: 30 } } });
  ops.push({ op: "addLayer", layer: { id: `btn-${i}`, kind: "image", imageFile: "images/btn.png", transform: { x: t.x + SEP + 8, y: TY + 108, width: 74, height: 34 } } });
  ops.push({ op: "addLayer", layer: { id: `badge-${i}`, kind: "image", imageFile: "images/badge.png", transform: { x: t.x - 4, y: TY - 4, width: 44, height: 44 } } });
}
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("strip-spec.json", JSON.stringify(spec, null, 2));
console.log("gen-strip [draw]: assets + ops.json + strip-spec.json written");
