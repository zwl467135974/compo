#!/usr/bin/env node
// gen-kgeo.mjs — the T03 知识区封面 generator: full-bleed scene + bottom
// scrim + badge tag + title lockup (engine text layers). Emits ops.json +
// kgeo-spec.json. usage: node gen-kgeo.mjs <rawPhotoPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-kgeo.mjs <rawPhotoPath>"); process.exit(2); }

const W = 1920, H = 1080;
const FONT = '"Microsoft YaHei", system-ui, sans-serif';
const CROP = { y0: 150 }; // raw 1920×1293 → rows 150..1230

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1920, h: 1293, cropY0: CROP.y0 },
  scrim: { y0: 540, alphaMax: 0.72, checkWindow: [300, 900, 300, 120], minDelta: 15 },
  badge: {
    box: [130, 590, 320, 84], color: [240, 180, 60], shareMin: 0.5,
    label: { text: "地理志 · VOL.3", size: 44, color: [30, 30, 34], inkMin: 0.08 },
    window: [125, 585, 330, 95],
  },
  title: { text: "当湖水遇上火山", size: 96, pos: [130, 700], boxW: 900, window: [120, 685, 820, 130], inkMin: 0.15 },
  subtitle: { text: "带你看懂地球的脾气", size: 48, color: [225, 228, 235], pos: [135, 845], window: [125, 830, 640, 100], inkMin: 0.05 },
  fingerprints: [ // upper zone — above the scrim
    { name: "peaks", fin: [1100, 180, 220, 140] },
    { name: "forest-left", fin: [400, 150, 220, 140] },
  ],
  ratioBand: [0.9, 1.1],
  safeZone: 80,
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

// scrim asset: vertical gradient, transparent → dark (decorative geometry)
{
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, SPEC.scrim.y0, 0, H);
  g.addColorStop(0, "rgba(0,0,0,0)");
  g.addColorStop(1, `rgba(0,0,0,${SPEC.scrim.alphaMax})`);
  x.fillStyle = g;
  x.fillRect(0, SPEC.scrim.y0, W, H - SPEC.scrim.y0);
  writeFileSync("images/scrim.png", cv.toBuffer("image/png"));
}
// badge asset: solid amber rect
{
  const b = SPEC.badge.box;
  const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
  x.fillStyle = `rgb(${SPEC.badge.color.join(",")})`;
  x.beginPath();
  x.roundRect(0, 0, b[2], b[3], 10);
  x.fill();
  writeFileSync("images/badge.png", cv.toBuffer("image/png"));
}

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: FONT, size: t.size, color: t.color ?? [255, 255, 255], align: "left", boxW: t.boxW ?? Math.round(t.size * (t.text.length + 1) * 1.2), bold: true },
  transform: { x: (t.pos ?? t.box)[0], y: (t.pos ?? t.box)[1] },
  ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
});

const b = SPEC.badge.box;
const ops = [
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: 0, y: -CROP.y0 } } },
  { op: "addLayer", layer: { id: "scrim", kind: "image", imageFile: "images/scrim.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "badge", kind: "image", imageFile: "images/badge.png", transform: { x: b[0], y: b[1] } } },
  { op: "addLayer", layer: { ...textLayer("badgelabel", { text: SPEC.badge.label.text, size: SPEC.badge.label.size, color: SPEC.badge.label.color, box: [b[0], b[1] + 20] }) } },
  { op: "addLayer", layer: { ...textLayer("title", SPEC.title) } },
  { op: "addLayer", layer: { ...textLayer("subtitle", SPEC.subtitle) } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("kgeo-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-kgeo: ${W}x${H} declared — full-bleed + scrim@${SPEC.scrim.y0} + badge + lockup`);
