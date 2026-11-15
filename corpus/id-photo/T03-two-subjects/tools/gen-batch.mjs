#!/usr/bin/env node
// gen-batch.mjs — the T03 two-subject batch generator: per-subject crop
// geometry × three bg colors. Writes a project per photo.
// usage: gen-batch.mjs <photosRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { basename, join } from "node:path";

const ROOT = process.argv[2];
if (!ROOT) { console.error("usage: gen-batch.mjs <photosRoot>"); process.exit(2); }
const W = 885, H = 1239;

// per-subject: the raw + the crop geometry (the head placed at the crown
// band — crown at 12% of the crop height, face centered)
const SUBJECTS = [
  { stem: "man", file: "raw-man-gray.jpg", w: 1600, h: 2400,
    crown: 270, chin: 1230, centerX: 800,
    fpWindows: { forehead: [330, 420, 200, 80], chin: [360, 680, 180, 70] },
    glassesWin: [430, 400, 220, 90],
    bgProbes: [[30, 30], [W - 30, 30], [30, Math.round(H * 0.35)], [W - 30, Math.round(H * 0.35)]] },
  { stem: "woman", file: "raw-woman-white.jpg", w: 1600, h: 2400,
    crown: 370, chin: 1140, centerX: 660,
    fpWindows: { forehead: [500, 690, 240, 80], chin: [540, 1050, 200, 70] },
    glassesWin: [560, 660, 220, 90],
    // her wavy hair spreads to the frame edge on the right below 0.2H —
    // the right-side bg probe sits at 0.16H where the wall genuinely shows
    bgProbes: [[30, 30], [W - 30, 30], [30, Math.round(H * 0.35)], [W - 30, Math.round(H * 0.16)]] },
];
const BGS = [
  { stem: "white", color: [255, 255, 255] },
  { stem: "blue", color: [67, 142, 219] },
  { stem: "red", color: [201, 40, 45] },
];

for (const S of SUBJECTS) {
  // the crop geometry from the head measures: cropH = headH / 0.62; crown at 12%
  const headH = S.chin - S.crown;
  const cropH = Math.round(headH / 0.62);
  const scale = Math.round((H / cropH) * 1000) / 1000;
  const cropW = Math.round(W / scale);
  const x0 = Math.round(S.centerX - cropW / 2);
  const y0 = Math.round(S.crown - 0.12 * cropH);
  const fit = { scale, x0, y0, cropW, cropH };

  for (const B of BGS) {
    const dir = join(ROOT, `${S.stem}-${B.stem}`);
    mkdirSync(join(dir, "images"), { recursive: true });
    copyFileSync(join(process.env.T_DIR, "materials", "raw", S.file), join(dir, "images", S.file));

    // the bg fill asset
    {
      const { createCanvas } = await import("@napi-rs/canvas");
      const cv = createCanvas(W, H), x = cv.getContext("2d");
      x.fillStyle = `rgb(${B.color.join(",")})`; x.fillRect(0, 0, W, H);
      writeFileSync(join(dir, "images", "bg.png"), cv.toBuffer("image/png"));
    }

    const ops = [
      { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/bg.png", transform: { x: 0, y: 0 } } },
      { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${S.file}`, transform: { x: -x0, y: -y0, width: Math.round(S.w * scale), height: Math.round(S.h * scale) } } },
      { op: "setMask", id: "photo", subject: { threshold: 0.35, feather: 2 } },
    ];
    const spec = {
      stem: `${S.stem}-${B.stem}`, subject: S.stem, W, H,
      raw: { file: S.file, w: S.w, h: S.h }, fit,
      color: B.color, whiteBg: B.stem === "white", bgTol: 12,
      bgProbes: S.bgProbes,
      fpWindows: S.fpWindows, glassesWin: S.glassesWin,
      crownProbeX: Math.round(W / 2) + 40, crownBand: [0.08, 0.2],
      fringeRows: [[150, 400, 60, 160], [590, 400, 60, 160]],
      headSpanX: [Math.round((S.centerX - 350) * scale - x0), Math.round((S.centerX + 350) * scale - x0)],
    };
    writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
    writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
    console.log(`gen-batch [${S.stem}-${B.stem}]: s${scale} crop(${x0},${y0})`);
  }
}
