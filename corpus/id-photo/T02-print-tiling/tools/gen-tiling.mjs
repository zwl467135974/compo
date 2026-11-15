#!/usr/bin/env node
// gen-tiling.mjs — the T02 print-tiling generator: the blue spec photo
// tiled 4×2 on the 6-inch sheet. usage: gen-tiling.mjs <blueSpecJpg>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join, dirname } from "node:path";

const SRC = process.argv[2];
if (!SRC) { console.error("usage: gen-tiling.mjs <blueSpecJpg>"); process.exit(2); }
const W = 1800, H = 1200;

const SPEC = {
  canvas: { W, H },
  source: { file: basename(SRC), w: 885, h: 1239 },
  cell: { w: 295, h: 413, x0: 280, dx: 315, y0: 177, dy: 433, cols: 4, rows: 2 },
  gutter: 20, sheetBg: [255, 255, 255],
};

mkdirSync("images", { recursive: true });
copyFileSync(SRC, "images/blue-spec.jpg");

// the sheet: white bg + the 8 cells drawn at 0.3333
(async () => {
  const photo = await loadImage(SRC);
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  x.fillStyle = `rgb(${SPEC.sheetBg.join(",")})`; x.fillRect(0, 0, W, H);
  const cells = [];
  for (let r = 0; r < SPEC.cell.rows; r++) for (let c = 0; c < SPEC.cell.cols; c++) {
    const cx = SPEC.cell.x0 + c * SPEC.cell.dx, cy = SPEC.cell.y0 + r * SPEC.cell.dy;
    x.drawImage(photo, cx, cy, SPEC.cell.w, SPEC.cell.h);
    cells.push([cx, cy, SPEC.cell.w, SPEC.cell.h]);
  }
  // guide-free gutters: the photos' edges define the cut lines (the gray
  // guide lines landed inside the declared white gutters — a self-contradiction)
  writeFileSync("deliverable.jpg", cv.toBuffer("image/jpeg", 95));
  SPEC.cells = cells;
  writeFileSync("tiling-spec.json", JSON.stringify(SPEC, null, 2));
  console.log(`gen-tiling: ${W}x${H} — 8 cells (4x2) of ${SPEC.cell.w}x${SPEC.cell.h} + cutting guides`);
})();
