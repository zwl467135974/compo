#!/usr/bin/env node
// gen-develop.mjs — the T01 ACR-development generator: stage a real photo
// as a layer, apply the DECLARED camera-raw recipe via an adjustment layer
// (Photoshop's measured tables — the industry oracle bundled in-engine).
// usage: node gen-develop.mjs <stem> <ext>
// The recipe is KEY-ADAPTIVE: the photo's histogram picks the tier
// (high / low / bimodal / bright-calm), and every instrument clause reads
// its DECLARED per-key band from develop-spec.json.
import { writeFileSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const stem = process.argv[2] || "raw-sky-clouds";
const ext = process.argv[3] || ".webp";
mkdirSync("images", { recursive: true });

const RAW = join(dirname(fileURLToPath(import.meta.url)), "../../materials/raw");
copyFileSync(join(RAW, stem + ext), "images/photo.png");

// read the histogram FIRST (the photographer's move): mean, bright tail,
// dark side — the three signals that pick the tier
const { createCanvas, loadImage } = await import("@napi-rs/canvas");
const probe = await loadImage(readFileSync(join(RAW, stem + ext)));
const pc = createCanvas(probe.width, probe.height);
const px = pc.getContext("2d");
px.drawImage(probe, 0, 0);
const pd = px.getImageData(0, 0, probe.width, probe.height).data;
let lumSum = 0, n = 0, bright = 0, dark = 0;
for (let i = 0; i < pd.length; i += 4) {
  const L = 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2];
  lumSum += L; n++;
  if (L >= 200) bright++;
  if (L < 96) dark++; // 96, not 60: deep-blue sky px sit at luma 60-90
                      // (blue's low HSL weight) — 60 classified the whole
                      // bimodal dark side as mid
}
const meanLum = lumSum / n;
const brightShare = bright / n;
const darkShare = dark / n;
const HIGH_KEY = meanLum > 150 || brightShare > 0.25;
const BIMODAL = brightShare > 0.02 && darkShare > 0.25; // dark ground + bright sky
const BRIGHT_CALM = !BIMODAL && meanLum >= 130 && darkShare <= 0.25;
const LOW_KEY = meanLum < 90;
const key = HIGH_KEY ? "high" : LOW_KEY ? "low" : BIMODAL ? "bimodal" : BRIGHT_CALM ? "bright-calm" : "flat";

// the per-key recipes: the SKELETON is shared (the camera-raw slider set);
// the signs and magnitudes follow the key
const RECIPE = HIGH_KEY
  ? { exposure: -0.15, contrast: 18, highlights: -30, shadows: 15, temperature: 12, vibrance: 12 }
  : LOW_KEY
    // a 66-mean photo needs 2x the exposure of a 113-mean one (the lift
    // magnitude follows the histogram depth)
    ? { exposure: 1.05, contrast: 30, highlights: -30, shadows: 40, temperature: 12, vibrance: 22 }
    : BIMODAL
      // luma-dark sky + bright clouds punish ANY positive exposure (v5:
      // +11.5 highlight move at +0.2 EV) — exposure 0, shadows open, and
      // the blue population saturates through the HSL mixer's blue band
      // (the global vibrance/temperature fight cancels on a blue field)
      ? { exposure: 0, contrast: 40, highlights: -35, shadows: 30, temperature: 20, vibrance: 30,
          mixer: { saturation: [0, 0, 0, 0, 0, 25, 0, 0] } }
      : BRIGHT_CALM
        // already-bright, no dark side: gentle polish only (verify-NO-HARM)
        ? { exposure: 0, contrast: 20, highlights: -12, shadows: 10, temperature: 12, vibrance: 14 }
        : { exposure: 0.15, contrast: 36, highlights: -40, shadows: 20, temperature: 12, vibrance: 26 };
const EXPECT = HIGH_KEY
  ? { midLift: [-14, 14], chromaMin: -14, hiMax: 6, spreadMin: 10 }
  : LOW_KEY
    // a +1 EV lift MOVES the highlight band up (the no-clip clause is the
    // hard protection) and can legitimately shrink the spread
    ? { midLift: [20, 70], chromaMin: 3, hiMax: 18, spreadMin: -6 }
    : BIMODAL
      // the bimodal branch declares CHROMA GROWTH with LUMA PRESERVATION
      // (saturating blues darkens their luma) and the spread grows from the
      // shadow opening while the bright end stays PINNED by protection
      ? { midLift: [-14, 14], chromaMin: 6, hiMax: 12, spreadMin: 7 }
      : BRIGHT_CALM
        ? { midLift: [-10, 10], chromaMin: -5, hiMax: 8, spreadMin: -8, asymmetrySkip: true }
        : { midLift: [8, 48], chromaMin: 6, hiMax: 6, spreadMin: 10 };

writeFileSync("develop-spec.json", JSON.stringify({
  recipe: RECIPE, key, meanLum: Math.round(meanLum),
  brightShare: Math.round(brightShare * 100) / 100,
  darkShare: Math.round(darkShare * 100) / 100,
  expect: EXPECT, stem, ext,
}, null, 2));

writeFileSync("ops.json", JSON.stringify([
  { op: "importImage", as: "photo", source: "images/photo.png" },
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: "images/photo.png" } },
  { op: "addLayer", layer: { id: "develop", kind: "adjustment", adjustment: { type: "camera-raw", ...RECIPE } } },
]));
console.log(`gen-develop [${stem}${ext} | key ${key}]: recipe declared (${Object.entries(RECIPE).map(([k, v]) => k + " " + (v > 0 ? "+" : "") + v).join(", ")})`);
