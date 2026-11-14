#!/usr/bin/env node
// gen-develop.mjs — the T01 ACR-development generator: stage a real photo
// as a layer, apply the DECLARED camera-raw recipe via an adjustment layer
// (Photoshop's measured tables — the industry oracle bundled in-engine).
// usage: node gen-develop.mjs <stem> <ext>
import { writeFileSync, mkdirSync, copyFileSync, readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const stem = process.argv[2] || "raw-sky-clouds";
const ext = process.argv[3] || ".webp";
const W = 720, H = 1280; // real size written per-photo below via manifest? the CLI new needs it — read the source size first
mkdirSync("images", { recursive: true });

const RAW = join(dirname(fileURLToPath(import.meta.url)), "../../materials/raw");
copyFileSync(join(RAW, stem + ext), "images/photo.png");

// the DECLARED recipe — a photographer reads the histogram FIRST, then
// picks the signs: a flat raw lifts (+exposure), a high-key photo protects
// (−exposure, stronger highlight recovery). The skeleton (the slider set)
// is shared; the values adapt to the photo's key, and the decision is
// declared in the spec with its evidence.
const { createCanvas: _cc, loadImage: _li } = await import("@napi-rs/canvas");
const probe = await _li(readFileSync(join(RAW, stem + ext)));
const pc = _cc(probe.width, probe.height), px2 = pc.getContext("2d");
px2.drawImage(probe, 0, 0);
const pd = px2.getImageData(0, 0, probe.width, probe.height).data;
let lumSum = 0, n = 0, bright = 0;
for (let i = 0; i < pd.length; i += 4) { const L = 0.299 * pd[i] + 0.587 * pd[i + 1] + 0.114 * pd[i + 2]; lumSum += L; n++; if (L >= 200) bright++; }
const meanLum = lumSum / n;
const brightShare = bright / n;
// TWO signals: the mean hides a BIMODAL histogram (the sky photo reads
// 113 — bright sky balanced by dark land) — the highlight TAIL is the
// protection tell
const HIGH_KEY = meanLum > 150 || brightShare > 0.25;
const RECIPE = HIGH_KEY
  ? { exposure: -0.15, contrast: 18, highlights: -30, shadows: 15, temperature: 12, vibrance: 12 }
  : { exposure: 0.15, contrast: 36, highlights: -40, shadows: 20, temperature: 12, vibrance: 26 };
const EXPECT = HIGH_KEY
  ? { midLift: [-14, 14], chromaMin: -14 }
  : { midLift: [8, 48], chromaMin: 6 };
writeFileSync("develop-spec.json", JSON.stringify({ recipe: RECIPE, key: HIGH_KEY ? "high" : "flat", meanLum: Math.round(meanLum), brightShare: Math.round(brightShare * 100) / 100, expect: EXPECT, stem, ext }, null, 2));
writeFileSync("ops.json", JSON.stringify([
  { op: "importImage", as: "photo", source: "images/photo.png" },
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: "images/photo.png" } },
  { op: "addLayer", layer: { id: "develop", kind: "adjustment", adjustment: { type: "camera-raw", ...RECIPE } } },
]));
console.log(`gen-develop [${stem}${ext}]: recipe declared (${Object.entries(RECIPE).map(([k, v]) => k + " " + (v > 0 ? "+" : "") + v).join(", ")})`);
