#!/usr/bin/env node
// gen-poster.mjs — the T01 全出血海报 generator: the Spoon Graphics
// Summer Sounds grammar at PRINT discipline — bleed canvas 1276×1790
// (A4 trim 1240×1754 + 18px bleed), the inverted-teal painted bg, the
// paper multiply, the orange acrylic sweep, the white square frame
// weaving with the sweep, the three-tier type.
// usage: gen-poster.mjs <materials-dir>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const MAT = process.argv[2];
if (!MAT) { console.error("usage: gen-poster.mjs <materials-dir>"); process.exit(2); }
const W = 1276, H = 1790, BLEED = 18;
const TRIM = { x: BLEED, y: BLEED, w: 1240, h: 1754 };
const SAFE = { x: 77, y: 77, w: 1122, h: 1636 };
const SANS = '"Segoe UI", "Microsoft YaHei", system-ui, sans-serif';
const SCRIPT = '"Mistral", "Brush Script MT", cursive';

// the bg cover: mercury-rising 2259×3237 → scale, centered, invert (the
// tutorial's 反相 recipe: red paint → teal, white paper → deep navy)
const bgScale = Math.max(W / 2259, H / 3237); // 0.5649
const bgH = Math.round(3237 * bgScale);
const bgYoff = Math.round((bgH - H) / 2);     // 19

// the sweep: summer-harvest 1600×2314 → 1.05, lower-left, +22° cw
const sweep = { file: "summer-harvest.png", scale: 1.05, rotation: 22,
  x: -450, y: 620, w: Math.round(1600 * 1.05), h: Math.round(2314 * 1.05),
  windows: [[80, 1000, 480, 560], [520, 620, 420, 420]], rbMin: 60, shareMin: 0.08 };

// the frame: a white square (path+stroke) weaving with the sweep — the
// paint reads OVER the frame inside the declared weave region (masked out)
const frame = { x: 140, y: 403, w: 1005, h: 1015, stroke: 24,
  weave: { x: 100, y: 940, w: 90, h: 320 },
  edgeWindows: [[128, 480, 24, 400], [400, 391, 400, 24], [1133, 500, 24, 400], [400, 1406, 400, 24]],
  whiteMin: 0.4 };

// the paper cover: 1600×2230 → max(1276/1600, 1790/2230), centered
const ppScale = Math.max(W / 1600, H / 2230); // 0.8027
const ppW = Math.round(1600 * ppScale);
const ppXoff = Math.round((ppW - W) / 2);

const SPEC = {
  canvas: { W, H }, TRIM, BLEED, SAFE,
  bg: { file: "mercury-rising.jpg", scale: bgScale, xoff: 0, yoff: bgYoff, invert: true,
    window: [900, 120, 300, 200],
    tealCheck: { window: [900, 120, 300, 200], rGap: 30 } },
  paper: { file: "paper-texture.jpg", opacity: 0.6, scale: ppScale, xoff: ppXoff, yoff: 0 },
  paint: { windows: sweep.windows, rbMin: sweep.rbMin, shareMin: sweep.shareMin },
  frame,
  type: {
    headline: { lines: ["SUMMER", "SOUNDS", "FESTIVAL"], size: 130, color: [255, 255, 255],
      x: 290, y: 560, lineH: 150, window: [280, 540, 720, 520], inkMin: 0.08 },
    year: { text: "2016", font: SCRIPT, size: 260, color: [255, 255, 255], x: 420, y: 950,
      window: [300, 920, 680, 340], inkMin: 0.06 },
    small: [
      { name: "presents", text: "P R E S E N T S", size: 36, x: 157, boxW: 960, y: 300,
        window: [500, 285, 280, 60], inkMin: 0.02 },
      { name: "artists-a", text: "ELIZA REYNOLDS", size: 30, x: 224, y: 1490,
        window: [224, 1485, 330, 180], inkMin: 0.02 },
      { name: "artists-b", text: "MERCURY RISING", size: 30, x: 750, y: 1490,
        window: [750, 1485, 330, 180], inkMin: 0.02 },
    ],
    badge: { text: "SS · 16", size: 34, color: [25, 45, 60], cx: 638, cy: 178, r: 71 },
    blocks: [
      { name: "badge-text", x: 588, y: 155, w: 100, h: 46 },
      { name: "presents", x: 500, y: 290, w: 280, h: 55 },
      { name: "headline", x: 285, y: 545, w: 730, h: 520 },
      { name: "year", x: 350, y: 930, w: 640, h: 330 },
      { name: "artists-a", x: 224, y: 1485, w: 330, h: 180 },
      { name: "artists-b", x: 750, y: 1485, w: 330, h: 180 },
    ],
  },
};

mkdirSync("images", { recursive: true });
for (const f of ["mercury-rising.jpg", "summer-harvest.png", "paper-texture.jpg"])
  copyFileSync(join(MAT, f), `images/${f}`);

// the graphics assets (the corpus's proven asset route — the engine's
// editable-shape rasterization rides the editor's shape tool, not ops):
// the frame square with the stroke INSET so the full 24px band stays in
// the raster, the badge disc, the artist divider bar
{
  const cv = createCanvas(frame.w, frame.h), x = cv.getContext("2d");
  const i = frame.stroke / 2;
  x.strokeStyle = "#ffffff"; x.lineWidth = frame.stroke;
  x.strokeRect(i, i, frame.w - frame.stroke, frame.h - frame.stroke);
  writeFileSync("images/frame.png", cv.toBuffer("image/png"));

  const bc = createCanvas(SPEC.type.badge.r * 2, SPEC.type.badge.r * 2), bx = bc.getContext("2d");
  bx.fillStyle = "#ffffff"; bx.beginPath();
  bx.arc(SPEC.type.badge.r, SPEC.type.badge.r, SPEC.type.badge.r, 0, Math.PI * 2); bx.fill();
  writeFileSync("images/badge.png", bc.toBuffer("image/png"));

  const dc = createCanvas(220, 3), dx = dc.getContext("2d");
  dx.fillStyle = "#ffffff"; dx.fillRect(0, 0, 220, 3);
  writeFileSync("images/divider.png", dc.toBuffer("image/png"));
}

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: t.font ?? SANS, size: t.size, color: t.color ?? [255, 255, 255],
    align: t.align ?? "left", bold: t.bold ?? false, boxW: t.boxW ?? 1000, letterSpacing: t.letterSpacing },
  transform: { x: t.x, y: t.y },
  ...extra,
});
const divider = (id, x, y) => ({ id, kind: "image", imageFile: "images/divider.png",
  transform: { x, y } });

const artistsA = ["ELIZA REYNOLDS", "SEAGRASS", "THE AMBUSH SQUAD"];
const artistsB = ["MERCURY RISING", "DJ FIZZ", "JAMES CARTER"];

const ops = [
  // 1. the painted background, full bleed, inverted to the teal register
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/mercury-rising.jpg",
    transform: { x: 0, y: -bgYoff, width: W, height: bgH } } },
  { op: "addLayer", layer: { id: "invert", kind: "adjustment", adjustment: { type: "invert" } } },
  // 2. the paper grain, multiply at 60%
  { op: "addLayer", layer: { id: "paper", kind: "image", imageFile: "images/paper-texture.jpg",
    transform: { x: -ppXoff, y: 0, width: ppW, height: Math.round(2230 * ppScale) },
    blendMode: "multiply", opacity: 0.6 } },
  // 3. the orange sweep, lower-left, tilted
  { op: "addLayer", layer: { id: "sweep", kind: "image", imageFile: "images/summer-harvest.png",
    transform: { x: sweep.x, y: sweep.y, width: sweep.w, height: sweep.h, rotation: sweep.rotation } } },
  // 4. the white square frame + the weave (erase where the sweep crosses)
  { op: "addLayer", layer: { id: "frame", kind: "image", imageFile: "images/frame.png",
    transform: { x: frame.x, y: frame.y, width: frame.w, height: frame.h } } },
  { op: "setMask", id: "frame", region: frame.weave, invert: true },
  // 5. the badge disc + mark
  { op: "addLayer", layer: { id: "badge", kind: "image", imageFile: "images/badge.png",
    transform: { x: SPEC.type.badge.cx - SPEC.type.badge.r, y: SPEC.type.badge.cy - SPEC.type.badge.r, width: SPEC.type.badge.r * 2, height: SPEC.type.badge.r * 2 } } },
  { op: "addLayer", layer: textLayer("badge-text", { ...SPEC.type.badge, align: "center", bold: true, x: SPEC.type.badge.cx - 80, boxW: 160, y: SPEC.type.badge.cy - 24 }) },
  // 6. the type tiers
  { op: "addLayer", layer: textLayer("presents", { ...SPEC.type.small[0], align: "center", letterSpacing: 8 }) },
  ...SPEC.type.headline.lines.map((line, i) =>
    ({ op: "addLayer", layer: textLayer(`headline${i}`, { text: line, size: SPEC.type.headline.size, x: SPEC.type.headline.x, y: SPEC.type.headline.y + i * SPEC.type.headline.lineH, bold: true }) })),
  { op: "addLayer", layer: textLayer("year", { ...SPEC.type.year, font: SPEC.type.year.font, bold: true }) },
  ...artistsA.map((n, i) => ({ op: "addLayer", layer: textLayer(`artist-a${i}`, { text: n, size: 30, bold: true, x: 224, y: 1490 + i * 65, boxW: 400 }) })),
  ...artistsB.map((n, i) => ({ op: "addLayer", layer: textLayer(`artist-b${i}`, { text: n, size: 30, bold: true, x: 750, y: 1490 + i * 65, boxW: 400 }) })),
  ...artistsA.map((n, i) => ({ op: "addLayer", layer: divider(`div-a${i}`, 224, 1490 + i * 65 + 48) })),
  ...artistsB.map((n, i) => ({ op: "addLayer", layer: divider(`div-b${i}`, 750, 1490 + i * 65 + 48) })),
];

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("poster-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-poster: ${W}x${H} (bleed ${BLEED}, trim ${TRIM.w}×${TRIM.h}) — bg+invert, paper×0.6, sweep ${sweep.rotation}°, frame+weave, 3-tier type`);
