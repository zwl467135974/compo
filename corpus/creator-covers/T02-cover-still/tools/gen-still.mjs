#!/usr/bin/env node
// gen-still.mjs — the T02 全幅剧照封面 generator: full-bleed documentary
// still + camera-raw exposure adjustment + giant translucent episode
// numeral + title lockup, all engine surfaces (text layers, adjustment
// layer). Emits ops.json + still-spec.json.
// usage: node gen-still.mjs <rawStillPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-still.mjs <rawStillPath>"); process.exit(2); }

const W = 1920, H = 1080;
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

// the raw is 1920×1280; cover-crop rows 100..1180 → the photo layer sits
// at y = −100, 1:1 scale
const CROP = { y0: 100 };

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1920, h: 1280, cropY0: CROP.y0 },
  exposure: -0.7, // the declared tone device (full-canvas adjustment layer)
  numeral: {
    text: "3", size: 620, opacity: 0.32, pos: [1000, 120],
    window: [1000, 120, 460, 700], liftMin: 30, inkMin: 0.08, hotMax: 0.4,
  },
  title: {
    text: "绝壁登顶", size: 170, pos: [1050, 470], boxW: 760,
    window: [1040, 455, 780, 250], inkMin: 0.15,
    shadow: { angle: 90, distance: 8, blur: 16, color: [0, 0, 0], opacity: 0.7 },
  },
  subtitle: {
    text: "全程实录 · 第三期", size: 52, color: [235, 235, 240], pos: [1060, 730],
    window: [1050, 715, 640, 110], inkMin: 0.05,
  },
  fingerprints: [ // final-coord windows mapped to raw (fy + cropY0)
    { name: "ridge", fin: [700, 250, 220, 140] },
    { name: "slope", fin: [1500, 820, 220, 140] },
  ],
  exposureBand: [0.4, 0.85], // deliverable mean ∈ [lo, hi] × raw mapped mean
  safeZone: 80,
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: FONT, size: t.size, color: t.color ?? [255, 255, 255], align: "left", boxW: t.boxW ?? Math.round(t.size * (t.text.length + 1) * 1.2), bold: true },
  transform: { x: t.pos[0], y: t.pos[1] },
  ...(t.opacity != null ? { opacity: t.opacity } : {}),
  ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
});

const ops = [
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: 0, y: -CROP.y0 } } },
  { op: "addLayer", layer: { id: "tone", kind: "adjustment", adjustment: { type: "camera-raw", exposure: SPEC.exposure } } },
  { op: "addLayer", layer: { ...textLayer("numeral", SPEC.numeral) } },
  { op: "addLayer", layer: { ...textLayer("title", SPEC.title, SPEC.title.shadow) } },
  { op: "addLayer", layer: { ...textLayer("subtitle", SPEC.subtitle) } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("still-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-still: ${W}x${H} declared — full-bleed + exposure ${SPEC.exposure} + numeral ${SPEC.numeral.size}px@${SPEC.numeral.opacity} + lockup`);
