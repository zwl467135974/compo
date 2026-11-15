#!/usr/bin/env node
// gen-layout.mjs — the T03 图文版式 generator: the photo top + the
// headline + the body + the credit as ENGINE TEXT LAYERS.
// usage: gen-layout.mjs <normalizedSkyline>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const SRC = process.argv[2];
if (!SRC) { console.error("usage: gen-layout.mjs <skyline>"); process.exit(2); }
const W = 1200, H = 800, FONT = '"Microsoft YaHei", system-ui, sans-serif';

// the photo band 1200×520: the normalized skyline scaled 0.75, source
// rows starting at y0=60 — the band's row r is source (x0 + r/s, y0 + r/s),
// which is exactly the mapping accept/layout.mjs uses for the fingerprint.
const BAND = 520;
const FIT = { scale: 1200 / 1600, x0: 0, y0: 60 };

const SPEC = {
  canvas: { W, H },
  photo: { file: basename(SRC), w: 1600, h: 900 },
  fit: { scale: FIT.scale, x0: FIT.x0, y0: FIT.y0 },
  headline: { text: "城市天际线 · 黄昏", size: 56, color: [40, 40, 44], x: 60, y: 555, boxW: 1080,
    window: [50, 548, 560, 85], inkMin: 0.05 },
  body: [
    { text: "暮色降临，天际线的轮廓在余晖中逐渐清晰。", size: 28, x: 60, y: 645, window: [50, 638, 640, 48], grayMin: 0.03 },
    { text: "城市的灯火与晚霞交织，勾勒出一天的句点。", size: 28, x: 60, y: 690, window: [50, 683, 640, 48], grayMin: 0.03 },
  ],
  credit: { text: "PHOTO · PEXELS · 山雾编辑部", size: 24, color: [160, 160, 168], x: 60, y: 748,
    window: [50, 742, 420, 44], inkMin: 0.03 },
  safeZone: 40,
};

mkdirSync("images", { recursive: true });
copyFileSync(SRC, `images/${SPEC.photo.file}`);

(async () => {
  // the photo band asset: the EXACT source region (x0, y0, 1600, 520/s)
  // scaled to 1200×520 — no centering math, the mapping stays declared.
  {
    const img = await loadImage(SRC);
    const cv = createCanvas(W, BAND), x = cv.getContext("2d");
    x.drawImage(img, FIT.x0, FIT.y0, img.width, BAND / FIT.scale, 0, 0, W, BAND);
    writeFileSync("images/photoband.png", cv.toBuffer("image/png"));
  }

  const textLayer = (id, t) => ({
    id, kind: "image",
    text: { content: t.text, font: FONT, size: t.size, color: t.color, align: t.align ?? "left", bold: t.bold ?? false, boxW: t.boxW ?? 1000 },
    transform: { x: t.x, y: t.y },
  });

  const ops = [
    { op: "addLayer", layer: { id: "photoband", kind: "image", imageFile: "images/photoband.png", transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: textLayer("headline", SPEC.headline) },
    ...SPEC.body.map((b, i) => ({ op: "addLayer", layer: textLayer(`body${i}`, { ...b, color: [95, 95, 100], boxW: 660 }) })),
    { op: "addLayer", layer: textLayer("credit", { ...SPEC.credit, boxW: 460 }) },
  ];
  writeFileSync("ops.json", JSON.stringify(ops, null, 2));
  writeFileSync("layout-spec.json", JSON.stringify(SPEC, null, 2));
  console.log(`gen-layout: ${W}x${H} — photoband ${BAND} + headline + 2 body lines + credit`);
})();
