#!/usr/bin/env node
// gen-exports.mjs — the T03 crop+watermark export generator: per photo, a
// declared ratio crop (the export canvas IS the crop window; the developed
// photo placed at the negative offset) + a shadowed © watermark stamp.
// usage: node gen-exports.mjs <stem> <developedDir> <cropJson>
// cropJson: { w, h, x0, y0, wm: { text, box } }  (crop rect in source coords)
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const stem = process.argv[2];
const devDir = process.argv[3];
const cropPath = process.argv[4];
if (!stem || !devDir || !cropPath) { console.error("usage: gen-exports.mjs <stem> <developedDir> <cropJson>"); process.exit(2); }
const CROP = JSON.parse(readFileSync(cropPath, "utf8"));
const W = CROP.w, H = CROP.h;
mkdirSync("images", { recursive: true });

const FONT = '"Microsoft YaHei", system-ui, sans-serif';
const wmText = "© compo 摄影工坊 2026";
const wmW = 230, wmH = 26;
const wmX = W - wmW - 12, wmY = H - wmH - 12;

copyFileSync(join(devDir, "deliverable.jpg"), "images/developed.jpg"); // keep the real extension — the loader decodes by name

const wmAsset = () => {
  const cv = createCanvas(wmW, wmH), x = cv.getContext("2d");
  x.font = `bold 16px ${FONT}`;
  x.textBaseline = "middle";
  x.textAlign = "left";
  // shadow for legibility on any background (light or dark)
  x.shadowColor = "rgba(0,0,0,0.85)";
  x.shadowBlur = 3;
  x.fillStyle = "rgba(255,255,255,0.92)";
  x.fillText(wmText, 2, wmH / 2);
  return cv.toBuffer("image/png");
};
writeFileSync("images/wm.png", wmAsset());

const spec = {
  stem,
  canvas: { W, H },
  crop: { x0: CROP.x0, y0: CROP.y0, w: W, h: H, ratio: CROP.ratio },
  watermark: { text: wmText, box: [wmX, wmY, wmW, wmH] },
  // 3 interior windows in EXPORT coordinates → the developed source's same
  // absolute windows (the crop offset maps them) — the placement pins
  windows: [
    [40, 40, 80, 40],
    [Math.floor(W / 2) - 40, Math.floor(H / 2) - 20, 80, 40],
    [W - 120, Math.floor(H / 2), 80, 40],
  ],
};
writeFileSync("export-spec.json", JSON.stringify(spec, null, 2));

const ops = [
  { op: "importImage", as: "developed", source: "images/developed.jpg" },
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: "images/developed.jpg", transform: { x: -CROP.x0, y: -CROP.y0 } } },
  { op: "addLayer", layer: { id: "wm", kind: "image", imageFile: "images/wm.png", transform: { x: wmX, y: wmY, width: wmW, height: wmH } } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
console.log(`gen-exports [${stem}]: crop ${W}x${H} (${CROP.ratio}) + watermark declared`);
