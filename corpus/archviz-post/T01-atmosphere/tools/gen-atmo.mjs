#!/usr/bin/env node
// gen-atmo.mjs — the T01 氛围光影 generator: camera-raw dusk register +
// volumetric light + mist. usage: gen-atmo.mjs <rawPhotoPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-atmo.mjs <raw>"); process.exit(2); }
const W = 1600, H = 1064;

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1600, h: 1064 },
  recipe: {
    cameraRaw: { temperature: 12, exposure: -0.15, contrast: 6, highlights: -8, shadows: 10 },
    photoFilter: { color: [236, 138, 60], density: 25, preserveLuminosity: true }, // the golden-hour warmth on the sunlit surfaces (a blue sky's R-B barely moves under temperature — measured Δ1.4)
    // the lens-effects one-settings struct validates ALL fields — pass the
    // full struct with defaults for the unused optics (the schema lesson)
    // the FULL one-settings struct — the loader requires all ~25 fields
    // (ISSUES #16); the declared values: threshold/volumetricDecay/
    // mistStrength/mistSize carry the atmosphere, the rest ride the
    // documented defaults
    lensEffects: { effect: "volumetric", threshold: 62,
      flareAmount: 30, flareLength: 40, flareBlue: 40,
      starAmount: 30, starLength: 12, starPoints: 6, starAngle: 0,
      mistStrength: 22, mistSize: 60,
      prismAmount: 20, prismCopies: 3, prismOffset: 15, prismAngle: 0, prismBlur: 20, prismFringe: 30,
      bokehRadius: 2, bokehBrightness: 50, bokehRing: 100, bokehShape: "round",
      volumetricAmount: 60, volumetricDecay: 93, volumetricLength: 45, volumetricX: -1, volumetricY: -1 },
  },
  skyWindow: [1100, 60, 420, 260],
  shaftWindow: [520, 240, 380, 240],
  facadeWindows: [[420, 560, 260, 180], [980, 620, 240, 160]],
  mistWindow: [640, 300, 300, 180],
  bands: { warmthMin: 15, shaftMin: 10, textureMin: 0.85, mistMax: 0.92, lumaBand: [-25, 15] },
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

const ops = [
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "grade", kind: "adjustment", adjustment: { type: "camera-raw", ...SPEC.recipe.cameraRaw } } },
  { op: "addLayer", layer: { id: "warm", kind: "adjustment", adjustment: { type: "photo-filter", color: SPEC.recipe.photoFilter.color, density: SPEC.recipe.photoFilter.density, preserveLuminosity: SPEC.recipe.photoFilter.preserveLuminosity } } },
  { op: "addLayer", layer: { id: "lens", kind: "adjustment", adjustment: { type: "lens-effects", ...SPEC.recipe.lensEffects } } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("atmo-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-atmo: ${W}x${H} — dusk grade + volumetric + mist declared`);
