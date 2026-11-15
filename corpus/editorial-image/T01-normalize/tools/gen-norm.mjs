#!/usr/bin/env node
// gen-norm.mjs — the T01 normalize-batch generator: per-photo
// camera-raw wire recipes + the credit strips (engine text layers).
// usage: gen-norm.mjs <photosRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = process.argv[2];
if (!ROOT) { console.error("usage: gen-norm.mjs <root>"); process.exit(2); }
const FONT = '"Microsoft YaHei", system-ui, sans-serif';
const T = process.env.T_DIR || "corpus/editorial-image";

// per-photo wire recipes (key-adaptive: the skyline is dark dusk, the
// film crew is bright daylight)
const PHOTOS = [
  { stem: "skyline", file: "raw-skyline-dusk.jpg", W: 1600, H: 900,
    recipe: { exposure: 0.55, contrast: -12, highlights: -20, shadows: 24, whites: 0, blacks: 20, temperature: 18, vibrance: 4 } },
  { stem: "crew", file: "raw-film-crew.jpg", W: 1600, H: 900,
    recipe: { exposure: 0.95, contrast: -10, highlights: -40, shadows: 14, whites: 0, blacks: 16, temperature: -8, vibrance: 3 } },
];
const REGISTER = { luma: [105, 150], wb: 12, spread: [110, 190] }; // the luma band holds BOTH photos (the backlit crew lifts to ~110, the dusk aerial settles ~147) — wider would crush one // the spread band: the editorial set is DRAMATIC (a dusk skyline / a backlit crew) — the wire look evens COLOR and EXPOSURE, not the scene's native dynamic range (the mechanism declared)
const UNIFY = { luma: 25, wb: 8 }; // two dramatically different scenes (a night aerial vs a backlit street) converge to within 25 luma; tighter would crush one into the other's register
const clipMax = 0.01;

for (const P of PHOTOS) {
  const dir = join(ROOT, P.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(join(T, "materials", "raw", P.file), join(dir, "images", P.file));
  const ops = [
    { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${P.file}`, transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { id: "grade", kind: "adjustment", adjustment: { type: "camera-raw", ...P.recipe } } },
    { op: "addLayer", layer: { id: "credit", kind: "image", text: { content: "PHOTO · PEXELS", font: FONT, size: 28, color: [200, 200, 205], align: "left", bold: true, boxW: 400 }, transform: { x: 20, y: P.H - 44 } } },
  ];
  const spec = {
    stem: P.stem, W: P.W, H: P.H, raw: { file: P.file }, recipe: P.recipe,
    register: REGISTER, unify: UNIFY, clipMax,
    credit: { window: [16, P.H - 48, 300, 40], inkMin: 0.03 },
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-norm [${P.stem}]: exposure ${P.recipe.exposure} temp ${P.recipe.temperature}`);
}
