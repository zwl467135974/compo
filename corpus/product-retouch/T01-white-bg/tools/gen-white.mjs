#!/usr/bin/env node
// gen-white.mjs v2 — the T01 白底图 generator: the ML matte separates the
// shoes from the studio bg (the hand-polygon cannot hug near-white-on-white
// edges at zoom precision — run 4's gray patches proved it); the composite
// rides on a pure-white canvas, the natural shadow removed (the pure-cutout
// convention). usage: gen-white.mjs <rawPhotoPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-white.mjs <rawPhotoPath>"); process.exit(2); }
const W = 1600, H = 2000;

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW) },
  matte: { threshold: 0.25, feather: 2 },
  bgZones: [[30, 30, 200, 150], [1370, 30, 200, 150], [30, 1820, 200, 150], [1370, 1820, 200, 150], [20, 900, 90, 200], [1490, 900, 90, 200]],
  shoeWindows: { leftSole: [330, 800, 140, 220], rightUpper: [950, 700, 180, 200], rightSole: [1080, 1180, 110, 240] }, // rightSole interior — the silhouette boundary transition is judged at zoom, not sampled
  soleBrightWindow: [330, 800, 140, 220],
  // the subject's rough extent — the residue + edge-ring zones live here
  subjectExtent: [180, 350, 1220, 1330],
  ringBand: 8,
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

// pure-white canvas
{
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  x.fillStyle = "#ffffff"; x.fillRect(0, 0, W, H);
  writeFileSync("images/bg-white.png", cv.toBuffer("image/png"));
}

const ops = [
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/bg-white.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: 0, y: 0 } } },
  { op: "setMask", id: "photo", subject: { threshold: SPEC.matte.threshold, feather: SPEC.matte.feather } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("white-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-white v2: ML matte (t ${SPEC.matte.threshold} f ${SPEC.matte.feather}) over pure white`);
