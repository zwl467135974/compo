#!/usr/bin/env node
// gen-flat.mjs — the T02 包装刀线版 generator: the straight tuck-end
// flat at print discipline. Structure: the navy artwork base bleeds
// past every outer cut (the print rule: artwork extends past each cut
// edge), the void and the glue-flap envelope are carved back to bare
// stock; the dieline overlay (cut solid magenta / crease dashed blue,
// the Catalpha conventions) is a canvas-drawn asset (ISSUE #17 route);
// the panel artwork and the dimension labels (ENGINE TEXT LAYERS,
// annotated on the void's bare stock) are engine layers.
// usage: gen-flat.mjs <materials-dir>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { join } from "node:path";

const MAT = process.argv[2];
if (!MAT) { console.error("usage: gen-flat.mjs <materials-dir>"); process.exit(2); }

// the mm→px table (150dpi): 1mm = 5.9055px
const MM = (v) => Math.round(v * 150 / 25.4);
const W = MM(80), D = MM(50), H = MM(120), GLUE = MM(15), TUCK = MM(20); // 472 295 709 89 118
const FW = GLUE + D + W + D + W;            // flat width  1623
const FH = TUCK + D + H + D + TUCK;         // flat height 1535
const BLEED = MM(3);                        // 18
const CANW = FW + 2 * BLEED, CANH = FH + 2 * BLEED; // 1659×1571
const OX = BLEED, OY = BLEED;
const BODY_Y = TUCK + D;                    // 413
const BODY_B = BODY_Y + H;                  // 1122
const X0 = GLUE, X1 = GLUE + D, X2 = GLUE + D + W, X3 = GLUE + 2 * D + W; // 89 384 856 1151

// cut segments (flat coords) with the per-segment bleed expectation —
// 'ink' = the artwork bleeds past (non-white outside), 'stock' = bare
// stock continues (white outside). Outline chained first, then the two
// internal slits.
const CUT = [
  { seg: [[X0, TUCK], [X1, TUCK]], kind: "ink" },       // D1 dust flap top
  { seg: [[X1, TUCK], [X1, BODY_Y]], kind: "stock" },   // the void's left edge
  { seg: [[X2, BODY_Y], [X2, TUCK]], kind: "stock" },   // the void's right edge
  { seg: [[X2, TUCK], [X3, TUCK]], kind: "ink" },       // D2 dust flap top
  { seg: [[FW, 0], [FW, FH - TUCK]], kind: "ink" },     // the right edge
  { seg: [[FW, FH - TUCK], [X3, FH - TUCK]], kind: "ink" },   // the bottom edge (back+dust)
  { seg: [[X3, FH - TUCK], [X3, FH]], kind: "ink" },    // the bottom tuck's right edge
  { seg: [[X3, FH], [X1, FH]], kind: "ink" },           // the bottom tuck edge
  { seg: [[X1, FH], [X1, FH - TUCK]], kind: "ink" },    // the bottom tuck's left edge
  { seg: [[X1, FH - TUCK], [X0, FH - TUCK]], kind: "ink" },   // the bottom dust flap edge
  { seg: [[X0, FH - TUCK], [X0, BODY_B]], kind: "ink" },      // up D1's left edge (bottom dust)
  { seg: [[X0, BODY_B], [0, BODY_B]], kind: "stock" },  // the glue flap's bottom edge
  { seg: [[0, BODY_B], [0, BODY_Y]], kind: "stock" },   // the glue flap's free edge
  { seg: [[0, BODY_Y], [X0, BODY_Y]], kind: "stock" },  // the glue flap's top edge
  { seg: [[X0, BODY_Y], [X0, TUCK]], kind: "ink" },     // up D1's left edge (top dust)
];
const SLITS = [
  { seg: [[X3, 0], [X3, BODY_Y]], kind: "ink" },        // slit A: the closure's left cut (full run)
  { seg: [[X2, BODY_B], [X2, FH - TUCK]], kind: "ink" },// slit B: the bottom closure's right cut
];
const CREASES = [
  [X0, BODY_Y, X0, BODY_B], [X1, BODY_Y, X1, BODY_B], [X2, BODY_Y, X2, BODY_B], [X3, BODY_Y, X3, BODY_B],
  [X0, BODY_Y, FW, BODY_Y], [X0, BODY_B, FW, BODY_B],
  [X3, TUCK, FW, TUCK], [X1, FH - TUCK, X2, FH - TUCK], [X1, BODY_Y, X2, BODY_Y],
];

const SPEC = {
  canvas: { W: CANW, H: CANH }, flat: { w: FW, h: FH, x: OX, y: OY }, BLEED,
  MM: { W, D, H, GLUE, TUCK },
  cut: { color: [236, 0, 140], width: 5, segments: [...CUT, ...SLITS] },
  crease: { color: [0, 60, 220], width: 4, dash: 12, gap: 8, segments: CREASES },
  void: { x: OX + X1, y: OY + TUCK, w: W, h: D },
  glue: { x: OX, y: OY + BODY_Y, w: GLUE, h: H },   // the glue flap's white envelope incl. its bands
  artwork: {
    front: { file: "mercury-rising.jpg", invert: true, srcW: 2259, srcH: 3237,
      t: { x: OX + X1, y: OY + BODY_Y, w: W, h: H },
      window: [OX + X1 + 80, OY + BODY_Y + 300, 220, 200] },
    sideA: { file: "summer-harvest.png", srcW: 1600, srcH: 2314,
      t: { x: OX + X0, y: OY + BODY_Y, w: D, h: H },
      window: [OX + X0 + 70, OY + BODY_Y + 300, 130, 240] },
    sideB: { file: "summer-harvest.png", srcW: 1600, srcH: 2314,
      t: { x: OX + X2, y: OY + BODY_Y, w: D, h: H },
      window: [OX + X2 + 70, OY + BODY_Y + 300, 130, 240] },
  },
  type: { brand: {}, labels: [], safe: MM(12) },
};

// the type: the brand block inside the front panel's 12mm safe inset;
// the dimension labels stacked on the VOID's bare stock (annotations
// live on stock — conventional and instrumentable)
{
  const f = SPEC.artwork.front.t;
  SPEC.type.brand.x = f.x + SPEC.type.safe; SPEC.type.brand.y = f.y + 150;
  SPEC.type.brand.window = [f.x + SPEC.type.safe, f.y + 140, f.w - 2 * SPEC.type.safe, 200];
  const vx = SPEC.void.x, vy = SPEC.void.y;
  SPEC.type.labels = [
    { text: "80 mm", x: vx + 18, y: vy + 60, window: [vx + 8, vy + 52, 110, 46] },
    { text: "50 mm", x: vx + 18, y: vy + 120, window: [vx + 8, vy + 112, 110, 46] },
    { text: "120 mm", x: vx + 18, y: vy + 180, window: [vx + 8, vy + 172, 130, 46] },
  ];
  // the void's bare-stock core, excluding the label strip
  SPEC.void.core = { x: vx + 160, y: vy + 20, w: SPEC.void.w - 180, h: SPEC.void.h - 40 };
}

mkdirSync("images", { recursive: true });
for (const f of ["mercury-rising.jpg", "summer-harvest.png", "paper-texture.jpg"])
  copyFileSync(join(MAT, f), `images/${f}`);

// ---- the canvas-drawn assets ----
(async () => {
  // 1. the base: the navy artwork field (bleeds past every outer cut),
  //    carved back to bare stock at the void and the glue envelope
  {
    const cv = createCanvas(CANW, CANH), x = cv.getContext("2d");
    x.fillStyle = "rgb(16,26,34)"; x.fillRect(0, 0, CANW, CANH);
    x.fillStyle = "#fafafa";
    x.fillRect(SPEC.void.x, SPEC.void.y, SPEC.void.w, SPEC.void.h);
    x.fillRect(SPEC.glue.x - BLEED, SPEC.glue.y - BLEED, SPEC.glue.w + BLEED, SPEC.glue.h + 2 * BLEED);
    writeFileSync("images/base.png", cv.toBuffer("image/png"));
  }
  // 2. the front teal: mercury-rising inverted (the declared recipe)
  {
    const img = await loadImage(join(MAT, "mercury-rising.jpg"));
    const cv = createCanvas(img.width, img.height), x = cv.getContext("2d");
    x.drawImage(img, 0, 0);
    const idata = x.getImageData(0, 0, img.width, img.height);
    for (let i = 0; i < idata.data.length; i += 4) {
      idata.data[i] = 255 - idata.data[i]; idata.data[i + 1] = 255 - idata.data[i + 1]; idata.data[i + 2] = 255 - idata.data[i + 2];
    }
    x.putImageData(idata, 0, 0);
    writeFileSync("images/front-teal.png", cv.toBuffer("image/png"));
  }
  // 3. the dieline overlay: creases dashed blue, the outline chained,
  //    the slits stroked individually
  {
    const cv = createCanvas(CANW, CANH), x = cv.getContext("2d");
    x.lineWidth = SPEC.crease.width;
    x.strokeStyle = `rgb(${SPEC.crease.color.join(",")})`;
    x.setLineDash([SPEC.crease.dash, SPEC.crease.gap]);
    for (const s of SPEC.crease.segments) {
      x.beginPath(); x.moveTo(s[0] + OX, s[1] + OY); x.lineTo(s[2] + OX, s[3] + OY); x.stroke();
    }
    x.setLineDash([]);
    x.lineWidth = SPEC.cut.width;
    x.strokeStyle = `rgb(${SPEC.cut.color.join(",")})`;
    x.lineCap = "round";
    for (const c of CUT) {
      x.beginPath(); x.moveTo(c.seg[0][0] + OX, c.seg[0][1] + OY); x.lineTo(c.seg[1][0] + OX, c.seg[1][1] + OY); x.stroke();
    }
    for (const s of SLITS) {
      x.beginPath(); x.moveTo(s.seg[0][0] + OX, s.seg[0][1] + OY); x.lineTo(s.seg[1][0] + OX, s.seg[1][1] + OY); x.stroke();
    }
    writeFileSync("images/dieline.png", cv.toBuffer("image/png"));
  }
})();

const textLayer = (id, t) => ({
  id, kind: "image",
  text: { content: t.text, font: t.font ?? '"Segoe UI", "Microsoft YaHei", sans-serif', size: t.size,
    color: t.color ?? [255, 255, 255], align: t.align ?? "left", bold: t.bold ?? false, boxW: t.boxW ?? 1000 },
  transform: { x: t.x, y: t.y },
});

const ops = [
  { op: "addLayer", layer: { id: "base", kind: "image", imageFile: "images/base.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "front", kind: "image", imageFile: "images/front-teal.png",
    transform: { x: SPEC.artwork.front.t.x, y: SPEC.artwork.front.t.y, width: SPEC.artwork.front.t.w, height: SPEC.artwork.front.t.h } } },
  { op: "addLayer", layer: { id: "sideA", kind: "image", imageFile: "images/summer-harvest.png",
    transform: { x: SPEC.artwork.sideA.t.x, y: SPEC.artwork.sideA.t.y, width: SPEC.artwork.sideA.t.w, height: SPEC.artwork.sideA.t.h } } },
  { op: "addLayer", layer: { id: "sideB", kind: "image", imageFile: "images/summer-harvest.png",
    transform: { x: SPEC.artwork.sideB.t.x, y: SPEC.artwork.sideB.t.y, width: SPEC.artwork.sideB.t.w, height: SPEC.artwork.sideB.t.h } } },
  { op: "addLayer", layer: textLayer("brand1", { text: "SUMMER SOUNDS", size: 44, bold: true, x: SPEC.type.brand.x, y: SPEC.type.brand.y }) },
  { op: "addLayer", layer: textLayer("brand2", { text: "ACRYLIC POSTER PACK", size: 30, bold: true, x: SPEC.type.brand.x, y: SPEC.type.brand.y + 58 }) },
  { op: "addLayer", layer: textLayer("prod", { text: "FESTIVAL 2016 · 160×230 MM", size: 22, x: SPEC.type.brand.x, y: SPEC.type.brand.y + 104 }) },
  ...SPEC.type.labels.map((l, i) => ({ op: "addLayer", layer: textLayer(`label${i}`, { text: l.text, size: 26, bold: true, color: [30, 30, 30], x: l.x, y: l.y }) })),
  { op: "addLayer", layer: { id: "dieline", kind: "image", imageFile: "images/dieline.png", transform: { x: 0, y: 0 } } },
];

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("flat-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-flat: ${CANW}x${CANH} — flat ${FW}×${FH} (W${W} D${D} H${H}) — ${CUT.length}+${SLITS.length} cuts, ${CREASES.length} creases, labels on the void`);
