#!/usr/bin/env node
// gen-ba.mjs — the T03 before/after plate generator: BEFORE (the raw) and
// AFTER (the T02 composite) panels + the divider + the labels.
// usage: gen-ba.mjs <raw> <composed> <outDir>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const RAW = process.argv[2], COMP = process.argv[3], OUT = process.argv[4];
if (!RAW || !COMP || !OUT) { console.error("usage: gen-ba.mjs <raw> <composed> <outDir>"); process.exit(2); }
const W = 3200, H = 1100, FONT = '"Microsoft YaHei", system-ui, sans-serif';

const SPEC = {
  canvas: { W, H },
  before: { file: "before.jpg", w: 1600, h: 1064, box: [100, 40, 1500, 960] },
  after: { file: "after.jpg", w: 1600, h: 1064, box: [1600, 40, 1500, 960] },
  divider: { x: 1550, w: 2, color: [180, 178, 175] },
  labels: [
    { text: "BEFORE · 原始", color: [50, 50, 55], x: 100, window: [850, 1008, 500, 60] },
    { text: "AFTER · 黄昏氛围", color: [50, 50, 55], x: 1600, window: [2350, 1008, 500, 60] },
  ],
  gradeWindow: [400, 300, 700, 500],
  gradeMin: { luma: 8, warmth: 8 },
  safeZone: 40, shaftWin: [1700, 80, 400, 200],
};

mkdirSync(join(OUT, "images"), { recursive: true });
copyFileSync(RAW, join(OUT, "images", SPEC.before.file));
copyFileSync(COMP, join(OUT, "images", SPEC.after.file));

(async () => {
  const ops = [];
  for (const P of [SPEC.before, SPEC.after]) {
    const img = await loadImage(join(OUT, "images", P.file));
    // cover-crop 1500×1000 from 1600×1064: scale max(1500/1600, 1000/1064) = 0.9958
    const s = Math.max(1500 / img.width, 1000 / img.height);
    const dw = Math.round(img.width * s), dh = Math.round(img.height * s);
    const cv = createCanvas(1500, 960), x = cv.getContext("2d");
    x.drawImage(img, (1500 - dw) / 2, (960 - dh) / 2, dw, dh);
    writeFileSync(join(OUT, "images", P.file.replace(".jpg", "-crop.jpg")), cv.toBuffer("image/jpeg", 95));
    ops.push({ op: "addLayer", layer: { id: P.file.replace(".jpg", "-layer"), kind: "image", imageFile: `images/${P.file.replace(".jpg", "-crop.jpg")}`, transform: { x: P.box[0], y: P.box[1] } } });
  }

  // the divider asset
  {
    const cv = createCanvas(SPEC.divider.w, 1000), x = cv.getContext("2d");
    x.fillStyle = `rgb(${SPEC.divider.color.join(",")})`; x.fillRect(0, 0, SPEC.divider.w, 1000);
    writeFileSync(join(OUT, "images", "divider.png"), cv.toBuffer("image/png"));
  }
  ops.push({ op: "addLayer", layer: { id: "divider", kind: "image", imageFile: "images/divider.png", transform: { x: SPEC.divider.x, y: 40 } } });

  for (const L of SPEC.labels) {
    ops.push({ op: "addLayer", layer: { id: `label-${L.x}`, kind: "image", text: { content: L.text, font: FONT, size: 44, color: L.color, align: "center", bold: true, boxW: 1500 }, transform: { x: L.x, y: 1008 } } });
  }

  // the bg asset (the plate behind everything)
  {
    const cv = createCanvas(W, H), x = cv.getContext("2d");
    x.fillStyle = "rgb(242,241,239)"; x.fillRect(0, 0, W, H);
    writeFileSync(join(OUT, "images", "plate-bg.png"), cv.toBuffer("image/png"));
  }
  ops.unshift({ op: "addLayer", layer: { id: "platebg", kind: "image", imageFile: "images/plate-bg.png", transform: { x: 0, y: 0 } } });

  writeFileSync(join(OUT, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(OUT, "ba-spec.json"), JSON.stringify(SPEC, null, 2));
  console.log(`gen-ba: ${W}x${H} — BEFORE + divider + AFTER panels`);
})();
