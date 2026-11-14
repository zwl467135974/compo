#!/usr/bin/env node
// gen-spread.mjs — the T03 album-spread generator: two T02-toned pages,
// a white gutter strip, a caption. Emits ops.json + spread-spec.json.
// usage: gen-spread.mjs <groomDeliverable> <beachDeliverable>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename } from "node:path";

const GROOM = process.argv[2], BEACH = process.argv[3];
if (!GROOM || !BEACH) { console.error("usage: gen-spread.mjs <groomDeliverable> <beachDeliverable>"); process.exit(2); }
const W = 3000, H = 1500, FONT = '"Microsoft YaHei", system-ui, sans-serif';

const SPEC = {
  canvas: { W, H },
  left: { file: "groom-toned.jpg", w: 1600, h: 2275, fit: { scale: 0.9375, x0: 0, y0: 200 } },
  right: { file: "beach-toned.jpg", w: 1600, h: 1068, fit: { scale: 1.4045, x0: 373, y0: 0 } },
  gutter: { box: [1495, 0, 10, 1500] },
  caption: { text: "我们的婚礼 · 2026", size: 44, color: [70, 70, 75], pos: [2200, 1370], boxW: 620, window: [2190, 1390, 570, 90], darkMin: 0.05 },
  warmthDeltaMax: 0.10, // crop-weighted: page crops shift the warm population (skin vs sunset sky)
  safeZone: 60,
};

mkdirSync("images", { recursive: true });
// distinct image names — both inputs arrive as "deliverable.jpg" and the
// second copy would silently overwrite the first (the basename collision
// the fingerprints caught in run 1)
copyFileSync(GROOM, `images/${SPEC.left.file}`);
copyFileSync(BEACH, `images/${SPEC.right.file}`);

// gutter strip asset
{
  const b = SPEC.gutter.box;
  const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
  x.fillStyle = "rgb(250,250,250)"; x.fillRect(0, 0, b[2], b[3]);
  writeFileSync("images/gutter.png", cv.toBuffer("image/png"));
}

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: FONT, size: t.size, color: t.color, align: "left", bold: true, boxW: t.boxW },
  transform: { x: t.pos[0], y: t.pos[1] },
  ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
});

const L = SPEC.left, R = SPEC.right;
const ops = [
  { op: "addLayer", layer: { id: "groom", kind: "image", imageFile: `images/${L.file}`, transform: { x: -L.fit.x0, y: -L.fit.y0, width: Math.round(L.w * L.fit.scale), height: Math.round(L.h * L.fit.scale) } } },
  { op: "addLayer", layer: { id: "beach", kind: "image", imageFile: `images/${R.file}`, transform: { x: 1500 - R.fit.x0, y: -R.fit.y0, width: Math.round(R.w * R.fit.scale), height: Math.round(R.h * R.fit.scale) } } },
  { op: "addLayer", layer: { id: "gutter", kind: "image", imageFile: "images/gutter.png", transform: { x: SPEC.gutter.box[0], y: 0 } } },
  { op: "addLayer", layer: { ...textLayer("caption", SPEC.caption) } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("spread-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-spread: ${W}x${H} — left groom (face kept) + right beach + gutter + caption`);
