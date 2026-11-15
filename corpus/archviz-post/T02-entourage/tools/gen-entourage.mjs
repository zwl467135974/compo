#!/usr/bin/env node
// gen-entourage.mjs v3 — the T02 前景叶幕框式合成 generator: the leaf
// cluster's corner region drawn over the graded scene's top-left with a
// declared radial fade (the framing-foliage device). The base + the fade
// assets, ops = [bg, foliage overlay]. usage: gen-entourage.mjs <scene>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const SCENE = process.argv[2];
if (!SCENE) { console.error("usage: gen-entourage.mjs <scene>"); process.exit(2); }
const W = 1600, H = 1064;

const SPEC = {
  canvas: { W, H },
  scene: { file: basename(SCENE) },
  foliage: { file: "raw-foliage-leaves.jpg", srcRegion: [0, 0, 900, 700] },
  overlay: { at: [0, 0], fadeCenter: [0, 0], fadeR: 520, alpha: 0.92 },
  cornerWindow: [40, 40, 500, 380], darkFoliageMin: 0.3, // the SILHOUETTE framing: the corner's dark-foliage mass (the rain-wet leaves read dark)
  fadeBands: [[40, 40, 400, 300], [300, 200, 300, 250], [560, 120, 260, 200]],
  fadeDeclineMin: 8,
  centerWindow: [560, 430, 420, 280], centerMaxDelta: 6,
};

mkdirSync("images", { recursive: true });
copyFileSync(SCENE, `images/${SPEC.scene.file}`);
// the leaf source is copied by the RUNNER into images/ (the gen receives the scene only)

(async () => {
  const scene = await loadImage(SCENE);
  const leaves = await loadImage("images/raw-foliage-leaves.jpg");

  // the foliage overlay asset: the leaf photo's corner region with a radial
  // alpha fade (the leaves dissolve toward the scene)
  const [sx, sy, sw, sh] = SPEC.foliage.srcRegion;
  const cv = createCanvas(sw, sh), x = cv.getContext("2d");
  x.drawImage(leaves, sx, sy, sw, sh, 0, 0, sw, sh);
  const fade = x.createRadialGradient(SPEC.overlay.fadeCenter[0], SPEC.overlay.fadeCenter[1], SPEC.overlay.fadeR * 0.25, SPEC.overlay.fadeCenter[0], SPEC.overlay.fadeCenter[1], SPEC.overlay.fadeR);
  fade.addColorStop(0, "rgba(0,0,0,0)");
  fade.addColorStop(1, "rgba(0,0,0,1)"); // the removal INCREASES outward: the leaves hug the corner
  x.globalCompositeOperation = "destination-out";
  x.fillStyle = fade;
  x.fillRect(0, 0, sw, sh);
  x.globalCompositeOperation = "source-over";
  // the grade: the wet dark leaves carry the scene's green register
  // (saturation x1.35 via the pixel pass below)
  const idata = x.getImageData(0, 0, sw, sh), idd = idata.data;
  for (let i = 0; i < idd.length; i += 4) {
    const l = 0.299 * idd[i] + 0.587 * idd[i + 1] + 0.114 * idd[i + 2];
    idd[i] = Math.max(0, Math.min(255, l + (idd[i] - l) * 1.35));
    idd[i + 1] = Math.max(0, Math.min(255, l + (idd[i + 1] - l) * 1.35));
    idd[i + 2] = Math.max(0, Math.min(255, l + (idd[i + 2] - l) * 1.35));
  }
  x.putImageData(idata, 0, 0);
  writeFileSync("images/foliage-overlay.png", cv.toBuffer("image/png"));

  const ops = [
    { op: "addLayer", layer: { id: "base", kind: "image", imageFile: `images/${SPEC.scene.file}`, transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { id: "foliage", kind: "image", imageFile: "images/foliage-overlay.png", transform: { x: SPEC.overlay.at[0], y: SPEC.overlay.at[1] }, opacity: SPEC.overlay.alpha } },
  ];
  writeFileSync("ops.json", JSON.stringify(ops, null, 2));
  writeFileSync("entourage-spec.json", JSON.stringify(SPEC, null, 2));
  console.log(`gen-entourage v3: the foliage framing overlay (${sw}x${sh} at ${SPEC.overlay.at}, fade r${SPEC.overlay.fadeR})`);
})();
