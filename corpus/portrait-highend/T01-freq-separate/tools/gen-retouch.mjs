#!/usr/bin/env node
// gen-retouch.mjs — the T01 质感分离匀肤 generator: frequencySeparate
// splits the portrait into 低频/高频; a skin-masked gaussian-blur
// adjustment inserted BETWEEN them evens the low's tonal patches; the
// high rides untouched (the texture-preservation contract).
// usage: gen-retouch.mjs <raw-portrait>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { basename } from "node:path";

const SRC = process.argv[2];
if (!SRC) { console.error("usage: gen-retouch.mjs <raw-portrait>"); process.exit(2); }

const SPEC = {
  raw: { file: basename(SRC), w: 1600, h: 1067 },
  freqRadius: 6, blurRadius: 56,
  skinWindows: [[600, 180, 260, 150], [900, 380, 240, 160], [880, 560, 220, 120]],
  localityWindows: [[30, 30, 180, 120], [1350, 60, 200, 140], [60, 860, 220, 160]],
  block: 32, textureRatio: [0.85, 1.05], evenOut: 0.75, localityMax: 3, bandMax: 6,
};

mkdirSync("images", { recursive: true });
copyFileSync(SRC, `images/${SPEC.raw.file}`);

const skinShapes = SPEC.skinWindows.map(([x, y, w, h]) => ({ shape: "rect", x, y, width: w, height: h, color: "#ffffff" }));

const ops = [
  { op: "addLayer", layer: { id: "base", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: 0, y: 0 } } },
  // the split: 低频 keeps the id, 高频 rides above (linear light)
  { op: "frequencySeparate", id: "base", radius: SPEC.freqRadius },
  // the even-out: blur the LOW only — inserted between 低频 and 高频,
  // masked to the declared skin windows
  { op: "addLayer", layer: { id: "even", kind: "adjustment", adjustment: { type: "gaussian-blur", radius: SPEC.blurRadius } }, above: "base" },
  { op: "setMask", id: "even", fill: skinShapes },
];

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("retouch-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-retouch: ${SPEC.raw.w}x${SPEC.raw.h} — freq ${SPEC.freqRadius} + even-out blur ${SPEC.blurRadius} masked to ${SPEC.skinWindows.length} skin windows`);
