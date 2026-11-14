#!/usr/bin/env node
// gen-xhs.mjs — the T06 小红书竖版 generator: bright-field full-bleed
// portrait + dark-on-light type + 荧光笔 strip + checklist chips.
// usage: node gen-xhs.mjs <rawPhotoPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-xhs.mjs <rawPhotoPath>"); process.exit(2); }
const W = 1080, H = 1440, FONT = '"Microsoft YaHei", system-ui, sans-serif';

// cover-crop: scale 0.5625 (width-bound), rows y0 100 — face upper-center
const S = { scale: 0.5625, w: Math.round(1920 * 0.5625), h: Math.round(2880 * 0.5625), x: 0, y: -100 };

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1920, h: 2880 },
  fit: S,
  title: {
    text: "不上班的第100天", size: 100, color: [35, 35, 40], pos: [90, 90], boxW: 920,
    window: [80, 75, 940, 140], darkMin: 0.08,
  },
  highlight: { box: [585, 105, 320, 110], color: [255, 214, 90], shareMin: 0.4 },
  subtitle: { text: "自由职业实录", size: 44, color: [90, 90, 98], pos: [640, 250], boxW: 300, window: [630, 240, 280, 80], grayMin: 0.04 },
  chips: [
    { box: [95, 1100, 320, 72], label: "接单渠道" },
    { box: [95, 1200, 320, 72], label: "报价表" },
    { box: [95, 1300, 320, 72], label: "避坑清单" },
  ],
  chip: { color: [250, 250, 250], shareMin: 0.5, labelColor: [35, 35, 40], inkMin: 0.05 },
  fingerprints: [{ name: "face", raw: [560, 800, 400, 300] }],
  ratioBand: [0.9, 1.1],
  safeZone: 60,
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

// 荧光笔 strip asset
{
  const b = SPEC.highlight.box;
  const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
  x.fillStyle = `rgb(${SPEC.highlight.color.join(",")})`;
  x.beginPath(); x.roundRect(0, 0, b[2], b[3], 14); x.fill();
  writeFileSync("images/highlight.png", cv.toBuffer("image/png"));
}
// checklist chips
for (let i = 0; i < SPEC.chips.length; i++) {
  const b = SPEC.chips[i].box;
  const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
  x.fillStyle = `rgb(${SPEC.chip.color.join(",")})`;
  x.beginPath(); x.roundRect(0, 0, b[2], b[3], 36); x.fill();
  x.strokeStyle = "rgb(60,150,90)";
  x.lineWidth = 5; x.lineCap = "round"; x.lineJoin = "round";
  x.beginPath(); x.moveTo(18, b[3] * 0.52); x.lineTo(34, b[3] * 0.72); x.lineTo(62, b[3] * 0.26); x.stroke();
  writeFileSync(`images/chip${i}.png`, cv.toBuffer("image/png"));
}

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: FONT, size: t.size, color: t.color, align: "left", bold: true, boxW: t.boxW ?? Math.round(t.size * (t.text.length + 1) * 1.2) },
  transform: { x: t.pos[0], y: t.pos[1] },
  ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
});

const ops = [
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: S.x, y: S.y, width: S.w, height: S.h } } },
  { op: "addLayer", layer: { id: "highlight", kind: "image", imageFile: "images/highlight.png", transform: { x: SPEC.highlight.box[0], y: SPEC.highlight.box[1] } } },
  { op: "addLayer", layer: { ...textLayer("title", SPEC.title) } },
  { op: "addLayer", layer: { ...textLayer("subtitle", SPEC.subtitle) } },
];
SPEC.chips.forEach((c, i) => {
  ops.push({ op: "addLayer", layer: { id: `chip${i}`, kind: "image", imageFile: `images/chip${i}.png`, transform: { x: c.box[0], y: c.box[1] } } });
  ops.push({ op: "addLayer", layer: { ...textLayer(`chipLabel${i}`, { text: c.label, size: 38, color: SPEC.chip.labelColor, pos: [c.box[0] + 70, c.box[1] + 16], boxW: 240 }) } });
});
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("xhs-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-xhs: ${W}x${H} declared — bright field + 荧光笔 + 3 chips`);
