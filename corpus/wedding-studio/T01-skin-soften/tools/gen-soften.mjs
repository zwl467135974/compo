#!/usr/bin/env node
// gen-soften.mjs — the T01 磨皮 generator v2: the REAL PS retouch flow.
// Blurring the low after separation does nothing (the high re-adds the
// detail exactly) — the softening comes from a DOUBLE-HIGH structure:
// the original high CONCEALS the skin (full texture outside), a 50%-opacity
// high copy carries the attenuated texture INSIDE the skin windows, and a
// masked gaussian adjustment evens the low's color/light under the skin.
// usage: gen-soften.mjs <rawPortraitPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-soften.mjs <rawPortraitPath>"); process.exit(2); }
const W = 1600, H = 2275;

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW) },
  freqRadius: 10,
  blurRadius: 12,
  highSoftOpacity: 0.5,
  skinWindows: [[545, 280, 140, 50], [525, 415, 80, 55], [660, 415, 80, 55], [585, 355, 80, 55]],
  textureWindows: [{ name: "beard", box: [560, 480, 190, 110] }, { name: "hair", box: [500, 200, 250, 100] }],
  bgWindow: [80, 1900, 300, 160],
  reconstructWindow: [560, 480, 190, 110],
  bands: { skinLow: 0.3, skinHigh: 0.75, textureMin: 0.85, toneMax: 4, bgMax: 7, reconMax: 9 },
  // toneMax 4: the low's even-out crosses the nose's highlight/shadow
  // boundary — a blur shifts the window mean a little (measured −3.9)
  // bgMax/reconMax = the double-JPEG codec floor (raw jpeg in, deliverable
  // jpeg out — measured Δ7–9 on textured windows, T03-export's signature)
  // bgMax/reconMax = the double-JPEG codec floor (raw jpeg in, deliverable
  // jpeg out — the uniform-structureless floor, T03-export's signature)
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

const skinShapes = SPEC.skinWindows.map(([x, y, w, h]) => ({ shape: "rect", x, y, width: w, height: h, color: "#ffffff" }));
const antiSkinShapes = [{ shape: "rect", x: 0, y: 0, width: W, height: H, color: "#ffffff" },
  ...SPEC.skinWindows.map(([x, y, w, h]) => ({ shape: "rect", x, y, width: w, height: h, color: "#000000" }))];

const ops = [
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: 0, y: 0 } } },
  { op: "frequencySeparate", id: "photo", radius: SPEC.freqRadius },
  // 1. the low's color/light evened under the skin mask
  { op: "addLayer", layer: { id: "soften", kind: "adjustment", adjustment: { type: "gaussian-blur", radius: SPEC.blurRadius }, above: "photo" } },
  { op: "setMask", id: "soften", fill: skinShapes },
  // 2. the original high CONCEALS the skin windows (texture untouched elsewhere)
  { op: "setMask", id: "photo-high", fill: antiSkinShapes },
  // 3. the attenuated high copy INSIDE the skin (the actual softening)
  { op: "addLayer", layer: { id: "highsoft", kind: "image", imageFile: "images/photo-high.png", blendMode: "linear-light", opacity: SPEC.highSoftOpacity, above: "photo-high" } },
  { op: "setMask", id: "highsoft", fill: skinShapes },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("soften-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-soften v2: freq ${SPEC.freqRadius} + soften r${SPEC.blurRadius} (masked) + high-conceal + highsoft @${SPEC.highSoftOpacity}`);
