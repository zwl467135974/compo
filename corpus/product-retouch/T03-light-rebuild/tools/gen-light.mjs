#!/usr/bin/env node
// gen-light.mjs — the T03 光影重建 generator: the watch cutout on a light
// studio field + a synthesized contact shadow + a synthesized fading
// reflection (flipY + opacity + fade mask). usage: gen-light.mjs <raw>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-light.mjs <raw>"); process.exit(2); }
const W = 1290, H = 1290;

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1600, h: 1064 },
  field: [237, 235, 232],
  matte: { threshold: 0.35, feather: 1 },
  watch: { scale: 0.72, pos: [69, 170], w: Math.round(1600 * 0.72), h: Math.round(1064 * 0.72) },
  shadow: { cx: 645, cy: 905, rx: 430, ry: 65, color: [50, 48, 52], alpha: 0.42, window: [360, 860, 570, 90], maxStep: 18, dipMin: 18 },
  reflection: { opacity: 0.08, flipY: true, pos: [69, 940], fadeWindow: [500, 990, 260, 120], fadeMin: 3 },
  crownProbe: [835, 292], // placed off the rendered composite (the crown reads bright metal)
};

mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

// field asset
{
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  x.fillStyle = `rgb(${SPEC.field.join(",")})`; x.fillRect(0, 0, W, H);
  writeFileSync("images/field.png", cv.toBuffer("image/png"));
}
// contact-shadow asset: a soft radial-gradient ellipse
{
  const cv = createCanvas(W, 260), x = cv.getContext("2d");
  const g = x.createRadialGradient(SPEC.shadow.cx, 130, 10, SPEC.shadow.cx, 130, SPEC.shadow.rx);
  g.addColorStop(0, `rgba(${SPEC.shadow.color.join(",")},${SPEC.shadow.alpha})`);
  g.addColorStop(1, `rgba(${SPEC.shadow.color.join(",")},0)`);
  x.save();
  x.translate(SPEC.shadow.cx, 130);
  x.scale(1, SPEC.shadow.ry / SPEC.shadow.rx);
  x.translate(-SPEC.shadow.cx, -(130));
  x.fillStyle = g;
  x.beginPath(); x.arc(SPEC.shadow.cx, 130, SPEC.shadow.rx, 0, Math.PI * 2); x.fill();
  x.restore();
  writeFileSync("images/contact-shadow.png", cv.toBuffer("image/png"));
}
// fade mask asset, INVERTED (black at the reflection's top → white at its
// bottom): folded with mode "subtract" — subtract removes the fold's reveal,
// so the reflection dies toward the bottom (mode "intersect" does not exist)
{
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, SPEC.reflection.pos[1], 0, SPEC.reflection.pos[1] + 350);
  g.addColorStop(0, "#000000"); g.addColorStop(1, "#ffffff");
  x.fillStyle = g; x.fillRect(0, SPEC.reflection.pos[1], W, 360);
  writeFileSync("images/fade-mask.png", cv.toBuffer("image/png"));
}

const ops = [
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/field.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "cshadow", kind: "image", imageFile: "images/contact-shadow.png", transform: { x: 0, y: 775 } } },
  { op: "addLayer", layer: { id: "watch", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: SPEC.watch.pos[0], y: SPEC.watch.pos[1], width: SPEC.watch.w, height: SPEC.watch.h } } },
  { op: "setMask", id: "watch", subject: { threshold: SPEC.matte.threshold, feather: SPEC.matte.feather } },
  { op: "addLayer", layer: { id: "reflection", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: SPEC.watch.pos[0], y: SPEC.reflection.pos[1], width: SPEC.watch.w, height: SPEC.watch.h, flipY: true }, opacity: SPEC.reflection.opacity } },
  { op: "setMask", id: "reflection", subject: { threshold: 0.35, feather: 2 } },
  { op: "setMask", id: "reflection", file: "images/fade-mask.png", mode: "subtract" }, // fold: existing subject mask MINUS the inverted fade = dies toward the bottom
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("light-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-light: field + contact shadow + watch matte + flipY reflection @${SPEC.reflection.opacity} (fade-masked)`);
