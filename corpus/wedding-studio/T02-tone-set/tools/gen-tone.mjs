#!/usr/bin/env node
// gen-tone.mjs — the T02 tone-unification generator: per-photo
// key-adaptive camera-raw recipes landing in the declared airy-warm
// register. Writes a project per photo. usage: gen-tone.mjs <setRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";

const ROOT = process.argv[2];
if (!ROOT) { console.error("usage: gen-tone.mjs <setRoot>"); process.exit(2); }

// per-photo key-adaptive recipes (the sunny portrait vs the heavy-contrast
// sunset beach get DIFFERENT sliders toward the SAME register)
const PHOTOS = [
  { stem: "groom", file: "raw-groom.jpg", W: 1600, H: 2275,
    recipe: { exposure: 1.7, contrast: -25, highlights: -20, shadows: 20, whites: -5, blacks: 30, temperature: 10, vibrance: 5, saturation: -10 },
    textureWindow: [500, 200, 250, 100], // the hair
    spreadBand: [0, 190] }, // sunny noon portrait: high scene dynamic range
  { stem: "beach", file: "raw-beach-couple.jpg", W: 1600, H: 1068,
    recipe: { exposure: 0.3, contrast: -18, highlights: -14, shadows: 24, whites: -10, blacks: 12, temperature: 6, vibrance: 8, saturation: -4 },
    textureWindow: [700, 100, 400, 200], // the clouds
    spreadBand: [0, 130] }, // sunset beach: moderate scene dynamic range
];

// the declared airy-warm register + the unification deltas
// luma/warmth/sat are the UNIFIED axes (cross-photo deltas); CONTRAST is
// content-relative — a noon portrait vs a sunset beach carry different
// scene dynamic ranges, so the spread band is declared per photo
const REGISTER = { luma: [135, 165], warmth: [1.10, 1.22], sat: [0.18, 0.30] };
const UNIFY = { luma: 15, warmth: 0.06, sat: 0.05 };
const clipMax = 0.01, textureMin = 0.85;

for (const P of PHOTOS) {
  const dir = join(ROOT, P.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(join(process.env.T_DIR, "materials", "raw", P.file), join(dir, "images", P.file));
  const ops = [
    { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${P.file}`, transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { id: "grade", kind: "adjustment", adjustment: { type: "camera-raw", ...P.recipe } } },
  ];
  const spec = {
    stem: P.stem, W: P.W, H: P.H, raw: { file: P.file }, recipe: P.recipe,
    register: REGISTER, spreadBand: P.spreadBand, unify: UNIFY, clipMax, textureMin, textureWindow: P.textureWindow,
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-tone [${P.stem}]: exposure ${P.recipe.exposure} temp ${P.recipe.temperature} shadows ${P.recipe.shadows}`);
}
