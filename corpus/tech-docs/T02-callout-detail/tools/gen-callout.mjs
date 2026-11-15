#!/usr/bin/env node
// gen-callout.mjs — the T02 annotated-detail generator: the hero detail
// crop + three callout chips + leader lines + captions.
// usage: gen-callout.mjs <heroJpg>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join, dirname } from "node:path";

const HERO = process.argv[2];
if (!HERO) { console.error("usage: gen-callout.mjs <heroJpg>"); process.exit(2); }
const W = 900, H = 900, FONT = '"Microsoft YaHei", system-ui, sans-serif';

// the detail crop of the hero: (600, 300, 900, 900)
const CROP = { x: 600, y: 300, w: 900, h: 900 };

// three callouts: the chip pos + the feature point (in DETAIL coords)
// + the caption
const CALLOUTS = [
  { numeral: "1", chip: [700, 120], feature: [560, 330], cap: ["表冠 CROWN", "金属质感 · 细节保留"], line: { color: [60, 60, 66], width: 2 } },
  { numeral: "2", chip: [90, 760], feature: [230, 560], cap: ["表链 BRACELET", "链节完整 · 无断口"], line: { color: [60, 60, 66], width: 2 } },
  { numeral: "3", chip: [720, 760], feature: [610, 560], cap: ["表盘 DIAL", "刻度清晰 · 对比保留"], line: { color: [60, 60, 66], width: 2 } },
];

const SPEC = {
  canvas: { W, H },
  hero: { file: basename(HERO), crop: CROP },
  callouts: CALLOUTS.map((c) => ({
    chip: { box: [c.chip[0], c.chip[1], 64, 64], color: [42, 110, 86], numeral: c.numeral,
      window: [c.chip[0] - 4, c.chip[1] - 4, 72, 72], shareMin: 0.4, numeralInkMin: 0.04 },
    feature: c.feature, caption: c.cap,
    capWindow: [c.chip[0] - 10, c.chip[1] + 70, 280, 90], grayMin: 0.03,
    line: { from: [c.chip[0] + 32, c.chip[1] + 66], to: c.feature, width: c.line.width, color: c.line.color, inkMin: 0.55 },
  })),
  fingerprintWin: [250, 350, 350, 300],
};

mkdirSync("images", { recursive: true });
const hero = await loadImage(HERO);
const cv = createCanvas(W, H), x = cv.getContext("2d");
x.drawImage(hero, CROP.x, CROP.y, CROP.w, CROP.h, 0, 0, W, H);

// leader lines + callout chips drawn INTO the base (the base becomes the
// bg layer; the captions ride the engine text layers)
for (const c of CALLOUTS) {
  x.strokeStyle = `rgb(${c.line.color.join(",")})`;
  x.lineWidth = c.line.width;
  x.beginPath();
  x.moveTo(c.chip[0] + 32, c.chip[1] + 66);
  x.lineTo(c.feature[0], c.feature[1]);
  x.stroke();
  x.fillStyle = "rgb(42,110,86)";
  x.beginPath(); x.arc(c.chip[0] + 32, c.chip[1] + 32, 32, 0, Math.PI * 2); x.fill();
  x.fillStyle = "#ffffff"; x.font = `bold 30px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(c.numeral, c.chip[0] + 32, c.chip[1] + 34);
}
writeFileSync("images/base.png", cv.toBuffer("image/png"));
copyFileSync(HERO, "images/hero-full.jpg");

// caption text: engine TEXT LAYERS (the captions are documentation text —
// the engine's text rasterizer is the surface under test)
const ops = [
  { op: "addLayer", layer: { id: "base", kind: "image", imageFile: "images/base.png", transform: { x: 0, y: 0 } } },
];
CALLOUTS.forEach((c, i) => {
  ops.push({ op: "addLayer", layer: { id: `cap${i}a`, kind: "image", text: { content: c.cap[0], font: FONT, size: 30, color: [55, 55, 60], align: "left", bold: true, boxW: 280 }, transform: { x: c.chip[0] - 10, y: c.chip[1] + 76 } } });
  ops.push({ op: "addLayer", layer: { id: `cap${i}b`, kind: "image", text: { content: c.cap[1], font: FONT, size: 26, color: [95, 95, 102], align: "left", boxW: 280 }, transform: { x: c.chip[0] - 10, y: c.chip[1] + 112 } } });
});
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("callout-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-callout: ${W}x${H} detail + 3 callouts (chips + leader lines + engine-text captions)`);
