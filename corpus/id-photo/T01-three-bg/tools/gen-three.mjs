#!/usr/bin/env node
// gen-three.mjs — the T01 三底规格照 generator: the ML matte + three
// declared bg fills at the 一寸 spec crop. Writes a project per bg.
// usage: gen-three.mjs <rawPortrait> <photosRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const RAW = process.argv[2], ROOT = process.argv[3];
if (!RAW || !ROOT) { console.error("usage: gen-three.mjs <raw> <root>"); process.exit(2); }
const W = 885, H = 1239;

// the spec-crop geometry: the head (crown y≈270, chin y≈1230, center x≈800)
// placed at the crown band — the crop region 1106×1548 at (247, 84), scale 0.8
const BGS = [
  { stem: "white", color: [255, 255, 255] },
  { stem: "blue", color: [67, 142, 219] },
  { stem: "red", color: [201, 40, 45] },
];

mkdirSync(ROOT, { recursive: true });
copyFileSync(RAW, join(ROOT, "..", "raw-src.jpg"));

for (const B of BGS) {
  const dir = join(ROOT, B.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(RAW, join(dir, "images", basename(RAW)));

  // the bg fill asset
  {
    const cv = createCanvas(W, H), x = cv.getContext("2d");
    x.fillStyle = `rgb(${B.color.join(",")})`; x.fillRect(0, 0, W, H);
    writeFileSync(join(dir, "images", "bg.png"), cv.toBuffer("image/png"));
  }

  const ops = [
    { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/bg.png", transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${basename(RAW)}`, transform: { x: -247, y: -84, width: Math.round(1600 * 0.8), height: Math.round(2400 * 0.8) } } },
    { op: "setMask", id: "photo", subject: { threshold: 0.35, feather: 2 } },
  ];
  const spec = {
    stem: B.stem, W, H, color: B.color, raw: { file: basename(RAW), w: 1600, h: 2400 },
    fit: { scale: 0.8, x0: 247, y0: 84 },
    bgTol: 12, whiteBg: B.stem === "white",
    fpWindows: { forehead: [330, 420, 200, 80], chin: [360, 680, 180, 70] },
    crownBand: [0.08, 0.2],
    crownProbeX: Math.round(W / 2) + 40,
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-three [${B.stem}]: ${W}x${H} bg [${B.color.join(",")}] crop (247,84) s0.8`);
}
