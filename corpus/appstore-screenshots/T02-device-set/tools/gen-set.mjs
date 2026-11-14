#!/usr/bin/env node
// gen-set.mjs — the T02 device-size set generator: the T01 design system
// parametrized per store size. Writes a project per size under
// <root>/<stem>/. usage: gen-set.mjs <appshotPath> <variantsRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const RAW = process.argv[2], ROOT = process.argv[3];
if (!RAW || !ROOT) { console.error("usage: gen-set.mjs <appshotPath> <variantsRoot>"); process.exit(2); }
const FONT = '"Microsoft YaHei", system-ui, sans-serif';
const TOP = [24, 52, 96], BOTTOM = [96, 168, 200];

// per size: caption/subtitle geometry + the card box + how the input maps
// into the card (no crop when the card aspect == 0.5625; cover-crop
// otherwise, upper-weighted)
const SIZES = [
  { stem: "s69", W: 1290, H: 2796, capSize: 130, capY: 200, subSize: 58, subY: 470, card: [145, 620, 1000, 1778] },
  { stem: "s69b", W: 1320, H: 2868, capSize: 133, capY: 205, subSize: 59, subY: 481, card: [148, 634, 1023, 1819] },
  { stem: "s65", W: 1242, H: 2208, capSize: 118, capY: 180, subSize: 53, subY: 425, card: [166, 520, 910, 1618] },
  { stem: "ipad", W: 2064, H: 2752, capSize: 150, capY: 210, subSize: 66, subY: 500, card: [282, 600, 1500, 2000],
    // the ONLY upscale variant (1.2077 vs the others' ≤0.82 downscale) — a
    // different resample regime, so its fingerprint budget declares the mechanism
    fpBudget: 20 },
];

const shot = await loadImage(RAW);
const RAWW = 1242, RAWH = 2208, AR = RAWW / RAWH; // 0.5625

for (const R of SIZES) {
  const dir = join(ROOT, R.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(RAW, join(dir, "images", basename(RAW)));

  const [cx, cy, cw, ch] = R.card;
  const cardAR = cw / ch;
  // cover-fit the input into the card: scale = max; upper-weighted crop
  const fitS = Math.max(cw / RAWW, ch / RAWH);
  const scaledW = Math.round(RAWW * fitS), scaledH = Math.round(RAWH * fitS);
  const cropX = Math.round((scaledW - cw) / 2);
  const cropY = cardAR < AR ? 0 : Math.round((scaledH - ch) * 0.25); // wider cards keep the upper content
  const fit = { scale: fitS, x0: cropX, y0: cropY, scaledW, scaledH };

  // bg gradient asset
  {
    const cv = createCanvas(R.W, R.H), x = cv.getContext("2d");
    const g = x.createLinearGradient(0, 0, 0, R.H);
    g.addColorStop(0, `rgb(${TOP.join(",")})`); g.addColorStop(1, `rgb(${BOTTOM.join(",")})`);
    x.fillStyle = g; x.fillRect(0, 0, R.W, R.H);
    writeFileSync(join(dir, "images", "bg.png"), cv.toBuffer("image/png"));
  }
  // rounded card asset (cover-fitted input)
  {
    const cv = createCanvas(cw, ch), x = cv.getContext("2d");
    x.beginPath(); x.roundRect(0, 0, cw, ch, 48); x.clip();
    x.drawImage(shot, cropX, cropY, cw, ch, 0, 0, cw, ch);
    writeFileSync(join(dir, "images", "card.png"), cv.toBuffer("image/png"));
  }

  const textLayer = (id, t, extra = {}) => ({
    id, kind: "image",
    text: { content: t.text, font: FONT, size: t.size, color: t.color, align: "center", bold: true, boxW: R.W },
    transform: { x: 0, y: t.y },
    ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
  });

  const ops = [
    { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/bg.png", transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { id: "card", kind: "image", imageFile: "images/card.png", transform: { x: cx, y: cy }, effects: { shadow: { angle: 90, distance: 20, blur: 60, color: [0, 0, 20], opacity: 0.5 } } } },
    { op: "addLayer", layer: textLayer("caption", { text: "记录每一段山路", size: R.capSize, color: [255, 255, 255], y: R.capY }) },
    { op: "addLayer", layer: textLayer("subtitle", { text: "离线地图 · 轨迹记录 · 一键分享", size: R.subSize, color: [220, 232, 240], y: R.subY }) },
  ];
  const probes = [[60, 100], [60, R.H - 150], [60, Math.round(R.H / 2)]];
  const spec = {
    stem: R.stem, W: R.W, H: R.H, raw: { file: basename(RAW), w: RAWW, h: RAWH },
    gradient: { top: TOP, bottom: BOTTOM, probes, tol: 12 },
    caption: { window: [Math.round(R.W * 0.15), R.capY, Math.round(R.W * 0.7), Math.round(R.capSize * 1.4)], inkMin: 0.06 },
    subtitle: { window: [Math.round(R.W * 0.15), R.subY, Math.round(R.W * 0.7), Math.round(R.subSize * 1.5)], inkMin: 0.04 },
    card: { box: R.card, fit, fpBudget: R.fpBudget ?? 18, shadow: { angle: 90, distance: 20, blur: 60, color: [0, 0, 20], opacity: 0.5 } },
    safeZone: 70,
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-set [${R.stem}]: ${R.W}x${R.H} card ${cw}x${ch} fit s=${fitS.toFixed(3)} crop(${cropX},${cropY})`);
}
