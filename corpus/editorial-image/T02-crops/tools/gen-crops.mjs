#!/usr/bin/env node
// gen-crops.mjs — the T02 layout-crop generator: 4 crops from the two
// normalized photos, each with a declared crop window + the fingerprint
// window. usage: gen-crops.mjs <normalizedRoot> <cropsRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { join } from "node:path";

const NORM = process.argv[2], ROOT = process.argv[3];
if (!NORM || !ROOT) { console.error("usage: gen-crops.mjs <normRoot> <cropsRoot>"); process.exit(2); }

// per crop: the source photo + the crop rect (source px) + the fingerprint
// window (crop-local px) pinning the kept content
const CROPS = [
  { stem: "skyline-169", src: "skyline", W: 1600, H: 900, crop: [0, 0, 1600, 900], fp: [700, 100, 600, 400] },
  { stem: "skyline-11", src: "skyline", W: 900, H: 900, crop: [500, 0, 900, 900], fp: [250, 100, 400, 400] },
  { stem: "crew-169", src: "crew", W: 1600, H: 900, crop: [0, 0, 1600, 900], fp: [400, 100, 800, 400] },
  { stem: "crew-45", src: "crew", W: 864, H: 1080, crop: [368, 0, 864, 1080], fp: [300, 100, 500, 400] },
];

for (const R of CROPS) {
  const dir = join(ROOT, R.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(join(NORM, R.src, "deliverable.jpg"), join(dir, "images", "source.jpg"));

  const ops = [
    { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: "images/source.jpg", transform: { x: -R.crop[0], y: -R.crop[1] } } },
  ];
  const spec = {
    stem: R.stem, W: R.W, H: R.H, crop: R.crop, fp: R.fp,
    source: { file: "source.jpg", w: 1600, h: 900 },
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-crops [${R.stem}]: ${R.W}x${R.H} crop(${R.crop.join(",")})`);
}
