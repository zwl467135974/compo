#!/usr/bin/env node
// gen-cut.mjs — the T02 暗底抠图 generator: dark hero field + the watch
// ML-matte cutout. usage: gen-cut.mjs <rawWatchPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { basename } from "node:path";
import { createCanvas } from "@napi-rs/canvas";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-cut.mjs <rawWatchPath>"); process.exit(2); }
const W = 1290, H = 1290;

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1600, h: 1064 },
  matte: { threshold: 0.22, feather: 2 },
  field: { top: [26, 30, 38], bottom: [52, 44, 52], probes: [[40, 40], [1250, 40], [40, 1250]], tol: 12 },
  watchExtent: [200, 100, 1050, 850],
  scale: 0.806, offY: 216,
  fpWindows: { dial: [620, 560, 180, 160], bracelet: [330, 430, 160, 120] }, // placed off the MEASURED metal distribution (scratch/find-metal.mjs)
  extentProbes: [[740, 265, "crown"], [430, 500, "strap-body"], [955, 735, "bracelet-side"]], // placed off the measured metal map
  woodFringe: { rbMin: 40, rMin: 70 },
  
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

{
  const cv = createCanvas(W, H);
  const x = cv.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, `rgb(${SPEC.field.top.join(",")})`);
  g.addColorStop(1, `rgb(${SPEC.field.bottom.join(",")})`);
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  writeFileSync("images/field.png", cv.toBuffer("image/png"));
}

const ops = [
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/field.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: 0, y: SPEC.offY, width: Math.round(1600 * SPEC.scale), height: Math.round(1064 * SPEC.scale) } } },
  { op: "setMask", id: "photo", subject: { threshold: SPEC.matte.threshold, feather: SPEC.matte.feather } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("cut-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-cut: ${W}x${H} field + matte (t ${SPEC.matte.threshold}) watch centered`);
