#!/usr/bin/env node
// gen-db.mjs — the T02 双光源重塑 generator: writes the manifest
// directly (the TS `new` is not needed; the strokes render only
// through the native engine) + the transparent paint layer asset +
// the seed-pinned airbrush stroke ops.
// usage: gen-db.mjs <raw-portrait>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename } from "node:path";

const SRC = process.argv[2];
if (!SRC) { console.error("usage: gen-db.mjs <raw-portrait>"); process.exit(2); }

const SPEC = {
  raw: { file: basename(SRC), w: 1600, h: 1067 },
  brush: { size: 230, hardness: 0, spacing: 0.08, flow: 0.12, opacity: 0.35 },
  dodgeWindows: [[640, 140, 240, 110], [960, 340, 200, 110]],
  burnWindows: [[930, 560, 180, 90], [700, 700, 180, 90]],
  neutralWindows: [[1350, 60, 180, 120], [30, 30, 160, 110]],
  dodgeMin: 10, dodgeMax: 45, burnMax: -10, burnMin: -45, neutralMax: 3, textureRatio: [0.7, 1.1], burnTextureRatio: [0.7, 1.18],
};

mkdirSync("images", { recursive: true });
copyFileSync(SRC, `images/${SPEC.raw.file}`);
{
  const cv = createCanvas(SPEC.raw.w, SPEC.raw.h);
  writeFileSync("images/db.png", cv.toBuffer("image/png")); // transparent paint layer
}

// the airbrush passes: 3 horizontal sweeps per window at ±25% offsets,
// each pass a few points (spacing handles the dabs)
function passes(w, vertical) {
  const pts = [];
  const [x, y, ww, hh] = w;
  const rows = vertical ? [-0.25, 0, 0.25].map(f => Math.round(y + hh / 2 + f * hh)) : null;
  if (!vertical) {
    for (const f of [-0.15, 0.15]) {
      const yy = Math.round(y + hh / 2 + f * hh);
      pts.push([{ x: x + 10, y: yy }, { x: x + ww / 2, y: yy }, { x: x + ww - 10, y: yy }]);
    }
  } else {
    for (const yy of rows) {
      pts.push([{ x: x + ww / 2, y: yy }, { x: x + ww / 2, y: yy }]);
    }
  }
  return pts;
}

const strokes = [];
let seed = 31;
for (const [i, w] of SPEC.dodgeWindows.entries()) {
  for (const pts of passes(w, false)) {
    strokes.push({ op: "strokePath", id: "db", seed: seed++,
      brush: { ...SPEC.brush, color: [255, 255, 255, 1] }, points: pts });
  }
}
for (const [i, w] of SPEC.burnWindows.entries()) {
  for (const pts of passes(w, false)) {
    strokes.push({ op: "strokePath", id: "db", seed: seed++,
      brush: { ...SPEC.brush, color: [0, 0, 0, 1] }, points: pts });
  }
}

const manifest = {
  format: "compo-project", version: 13,
  canvas: { width: SPEC.raw.w, height: SPEC.raw.h },
  layers: [
    { id: "base", kind: "image", name: "raw", imageFile: `images/${SPEC.raw.file}`, transform: { x: 0, y: 0 } },
    { id: "db", kind: "image", name: "dodge-burn", imageFile: "images/db.png", transform: { x: 0, y: 0 }, blendMode: "soft-light" },
  ],
};
writeFileSync("manifest.json", JSON.stringify(manifest, null, 2));
writeFileSync("ops.json", JSON.stringify(strokes, null, 2));
writeFileSync("db-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-db: manifest + ${strokes.length} seed-pinned airbrush strokes (white dodge / black burn) on soft-light`);
