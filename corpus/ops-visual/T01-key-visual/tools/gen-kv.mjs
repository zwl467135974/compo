#!/usr/bin/env node
// gen-kv.mjs — the T01 campaign-KV generator: hero cover-crop + scrim +
// title/subtitle + dates chip + brand mark. usage: gen-kv.mjs <raw>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-kv.mjs <raw>"); process.exit(2); }
const W = 1080, H = 1440, FONT = '"Microsoft YaHei", system-ui, sans-serif';

// cover-crop FULL-BLEED: scale = max(1080/1600, 1440/1068) = 1.349 → the
// photo covers the whole canvas (v1's 0.675 left white gaps top/bottom and
// the scrim over white canvas read gray); the cup lands center-right-low
const S = { scale: 1.349, x0: 539, y0: 0, w: Math.round(1600 * 1.349), h: Math.round(1068 * 1.349) };

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1600, h: 1068 },
  fit: S,
  scrim: { y0: 700, alphaMax: 0.68 },
  title: { text: "慢煮时光", size: 130, color: [255, 255, 255], pos: [0, 880], boxW: W, align: "center", window: [290, 870, 500, 190], inkMin: 0.06, stripAbove: { box: [240, 830, 600, 36], fieldMax: 0.35 } },
  subtitle: { text: "春季手冲特调 · 第二家门店开业", size: 52, color: [228, 232, 238], pos: [0, 1080], boxW: W, align: "center", window: [140, 1070, 800, 105], inkMin: 0.04 },
  badge: { box: [410, 1005, 260, 76], color: [42, 110, 86], label: { text: "3.15 — 4.15", size: 40, color: [255, 255, 255], pos: [430, 1017], boxW: 320 }, window: [405, 1000, 270, 86], shareMin: 0.4, inkMin: 0.05 }, // label boxW 320: no wrap (the 160 box wrapped "4.15" out of the chip in run5)
  brand: { text: "山雾咖啡 BRAND", size: 36, color: [200, 205, 212], pos: [0, 1330], boxW: W, align: "center", window: [340, 1320, 400, 70], inkMin: 0.03 },
  safeZone: 60,
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

// scrim asset (bottom gradient)
{
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, SPEC.scrim.y0, 0, H);
  g.addColorStop(0, "rgba(20,22,26,0)");
  g.addColorStop(1, `rgba(20,22,26,${SPEC.scrim.alphaMax})`);
  x.fillStyle = g; x.fillRect(0, SPEC.scrim.y0, W, H - SPEC.scrim.y0);
  writeFileSync("images/scrim.png", cv.toBuffer("image/png"));
}
// dates chip asset
{
  const b = SPEC.badge.box;
  const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
  x.fillStyle = `rgb(${SPEC.badge.color.join(",")})`;
  x.beginPath(); x.roundRect(0, 0, b[2], b[3], 38); x.fill();
  writeFileSync("images/chip.png", cv.toBuffer("image/png"));
}

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: FONT, size: t.size, color: t.color, align: t.align ?? "center", bold: true, boxW: t.boxW ?? W },
  transform: { x: t.pos[0] ?? 0, y: t.pos[1] },
  ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
});

const ops = [
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: -S.x0, y: -S.y0, width: S.w, height: S.h } } },
  { op: "addLayer", layer: { id: "scrim", kind: "image", imageFile: "images/scrim.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "chip", kind: "image", imageFile: "images/chip.png", transform: { x: SPEC.badge.box[0], y: SPEC.badge.box[1] } } },
  { op: "addLayer", layer: { ...textLayer("chipLabel", SPEC.badge.label) } },
  { op: "addLayer", layer: { ...textLayer("title", SPEC.title) } },
  { op: "addLayer", layer: { ...textLayer("subtitle", SPEC.subtitle) } },
  { op: "addLayer", layer: { ...textLayer("brand", SPEC.brand) } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("kv-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-kv: ${W}x${H} — hero + scrim + chip + title/subtitle/brand`);
