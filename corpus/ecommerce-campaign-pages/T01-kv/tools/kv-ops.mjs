#!/usr/bin/env node
// kv-ops.mjs — the T01 first-screen KV generator (618 theme)
// usage: node kv-ops.mjs <material-stem>  → writes bg PNG, gold text
// rasters, ops.json (+ the paired live text specs per F11) and kv-spec.json
// (the DECLARED design the instrument verifies against).
//
// Layout (declared slots): 750×600; bg = deep-red vertical gradient with a
// radial gold glow center-top; title lockup centered (gold 鎏金 type: light-
// to-dark vertical gradient + dark stroke + warm glow), product hero lower-
// right with a straight-down shadow.

import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync, readFileSync } from "node:fs";

const stem = process.argv[2];
const CONFIG = {
  "headphones-yellow-bg": { title: "618年中大促", date: "6.1 - 6.18", benefit: "满300减50 · 前100名赠礼" },
  "perfume-pink-bg":      { title: "618年中大促", date: "6.1 - 6.18", benefit: "满300减50 · 前100名赠礼" },
};
const cfg = CONFIG[stem];
if (!cfg) { console.error(`no KV config for "${stem}"`); process.exit(2); }

const W = 750, H = 600;
mkdirSync("images", { recursive: true });
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

// pad the subject raster 800→800×1000 (transparent below): the drop shadow
// renders inside the layer's raster — without room below the feet the
// offset+blur band clips and the shadow vanishes
const padSubject = async () => {
  const sub = await loadImage(readFileSync("input/subject.png"));
  const cv = createCanvas(800, 1000);
  cv.getContext("2d").drawImage(sub, 0, 0);
  writeFileSync("input/subject-padded.png", cv.toBuffer("image/png"));
};
await padSubject();

// ── bg: vertical deep-red gradient + a radial gold glow center-top ──
const bg = createCanvas(W, H);
{
  const x = bg.getContext("2d");
  const v = x.createLinearGradient(0, 0, 0, H);
  v.addColorStop(0, "#8f1212");
  v.addColorStop(0.55, "#a31818");
  v.addColorStop(1, "#7a0e0e");
  x.fillStyle = v;
  x.fillRect(0, 0, W, H);
  const g = x.createRadialGradient(W / 2, 150, 20, W / 2, 150, 330);
  g.addColorStop(0, "rgba(255, 205, 90, 0.50)");
  g.addColorStop(1, "rgba(255, 205, 90, 0)");
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
}
writeFileSync("images/kv-bg-grad.png", bg.toBuffer("image/png")); // NOT kv-bg.png — importImage writes that name and would clobber the gradient

// ── the 鎏金 gold-type rasterizer: vertical gold gradient fill + dark
//    stroke + warm glow (the campaign campaign key style) ──
const goldType = (id, content, size, boxW, y) => {
  const h = Math.ceil(size * 1.5) + 16;
  const cv = createCanvas(boxW, h);
  const x = cv.getContext("2d");
  x.font = `bold ${size}px ${FONT}`;
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.shadowColor = "rgba(255, 190, 60, 0.55)";
  x.shadowBlur = 14;
  x.lineWidth = 5;
  x.strokeStyle = "#6e0d0d";
  x.strokeText(content, boxW / 2, h / 2);
  x.shadowBlur = 0;
  const grad = x.createLinearGradient(0, h / 2 - size / 2, 0, h / 2 + size / 2);
  grad.addColorStop(0, "#fff3c4");
  grad.addColorStop(0.5, "#ffd34d");
  grad.addColorStop(1, "#b8860b");
  x.fillStyle = grad;
  x.fillText(content, boxW / 2, h / 2);
  const file = `images/kv-${id}.png`;
  writeFileSync(file, cv.toBuffer("image/png"));
  return { file, w: boxW, h, y };
};

const blocks = [
  { id: "title", content: cfg.title, size: 84, boxW: 670, y: 118 },
  { id: "date", content: cfg.date, size: 40, boxW: 400, y: 238 },
  { id: "benefit", content: cfg.benefit, size: 34, boxW: 560, y: 306 },
].map((b) => ({ ...b, r: goldType(b.id, b.content, b.size, b.boxW, b.y) }));

// ── ops: bg → product hero (shadow straight down) → text lockup ──
const ops = [
  { op: "importImage", as: "kv-bg", fill: { width: W, height: H, background: "#8f1212" } },
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/kv-bg-grad.png" } },
  {
    op: "addLayer",
    layer: { id: "subject", kind: "image", transform: { x: 395, y: 236, width: 310, height: 388 } }, // 800×1000 → the sole lands ~y535, the raster runs to 624 (canvas-clipped) — the shadow band 531..571 stays visible
    imageSource: "input/subject-padded.png",
  },
  {
    op: "updateLayer",
    id: "subject",
    // the effect params live in the RASTER's scale (800×1000 → rendered at
// 0.388): 50/36 raster ≈ 19/14 render px — a grounded listing shadow.
// ANGLE CONVENTION (measured 2026-11-09, the A/B in T01-kv/runs): angle 90
// drops the shadow BELOW the subject; −90 renders it ABOVE (the listing
// T03 comment "straight down = −90" is wrong for the current engine —
// filed to that direction's fix queue)
    patch: { effects: { shadow: { angle: 90, distance: 50, blur: 36, color: [25, 0, 0], opacity: 0.6 } } },
  },
  ...blocks.map((b) => ({
    op: "addLayer",
    layer: {
      id: `kv-${b.id}`, kind: "image",
      imageFile: b.r.file,
      transform: { x: Math.round((W - b.boxW) / 2), y: b.r.y - Math.round((b.r.h - b.size * 1.25) / 2) },
      text: {
        content: b.content, font: FONT, size: b.size, color: [255, 211, 77],
        align: "center", boxW: b.boxW, bold: true, lineHeight: 1.2,
        originX: Math.round((W - b.boxW) / 2), originY: b.r.y,
      },
    },
  })),
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));

// ── the DECLARED design (the sidecar spec the instrument verifies) ──
const spec = {
  canvas: { W, H },
  bg: { top: [143, 18, 18], bottom: [122, 14, 14] },
  glow: { cx: W / 2, cy: 150, r: 330, strength: 15 },
  slots: {
    title: { box: [40, 92, 710, 212] },
    date: { box: [175, 218, 575, 268] },
    benefit: { box: [95, 288, 655, 334] },
    product: { box: [405, 247, 700, 540] },
  },
  goldHue: [35, 55],
};
writeFileSync("kv-spec.json", JSON.stringify(spec, null, 2));
console.log(`KV ops for ${stem}: "${cfg.title}" — bg gradient + glow, product hero with shadow, gold lockup (F11 rasters + live specs)`);
