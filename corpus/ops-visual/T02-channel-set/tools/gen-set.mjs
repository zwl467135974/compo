#!/usr/bin/env node
// gen-set.mjs — the T02 channel-variant generator: the T01 KV register
// parametrized across the channel size matrix. Writes a project per
// channel. usage: gen-set.mjs <rawHero> <variantsRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const RAW = process.argv[2], ROOT = process.argv[3];
if (!RAW || !ROOT) { console.error("usage: gen-set.mjs <rawHero> <variantsRoot>"); process.exit(2); }
const FONT = '"Microsoft YaHei", system-ui, sans-serif';
const RAWW = 1600, RAWH = 1068;

// the KV register: title/subtitle/chip constants rescaled per channel;
// the hero cover-crops per ratio (the cup band kept: raw center-lower)
const CHANNELS = [
  { stem: "wx900", W: 900, H: 383, capSize: 64, capY: 118, subSize: 30, subY: 208, chip: [60, 262, 230, 56], label: 26, labelInkMin: 0.03, safe: 40, heroShift: 0.42 },
  { stem: "alipay1404", W: 1404, H: 400, capSize: 84, capY: 120, subSize: 38, subY: 248, chip: [80, 285, 260, 64], label: 32, safe: 50, heroShift: 0.42 },
  { stem: "h5_750", W: 750, H: 360, capSize: 56, capY: 100, subSize: 26, subY: 178, chip: [45, 225, 200, 48], label: 24, safe: 30, heroShift: 0.45 },
];

for (const R of CHANNELS) {
  const dir = join(ROOT, R.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(RAW, join(dir, "images", basename(RAW)));

  // cover-crop: the raw fills the channel; the crop band keeps the cup
  // (heroShift 0.42-0.45 = the vertical crop center as a fraction of the crop height)
  const s = Math.max(R.W / RAWW, R.H / RAWH);
  const scaledW = Math.round(RAWW * s), scaledH = Math.round(RAWH * s);
  const cropX = Math.round((scaledW - R.W) / 2);
  const cropY = Math.round((scaledH - R.H) * R.heroShift);

  // scrim asset: dark panel gradient from the LEFT (the copy side)
  {
    const cv = createCanvas(R.W, R.H), x = cv.getContext("2d");
    const g = x.createLinearGradient(0, 0, Math.round(R.W * 0.62), 0);
    g.addColorStop(0, "rgba(16,18,24,0.72)");
    g.addColorStop(1, "rgba(16,18,24,0)");
    x.fillStyle = g; x.fillRect(0, 0, Math.round(R.W * 0.62), R.H);
    writeFileSync(join(dir, "images", "scrim.png"), cv.toBuffer("image/png"));
  }
  // chip asset
  {
    const b = R.chip;
    const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
    x.fillStyle = "rgb(42,110,86)";
    x.beginPath(); x.roundRect(0, 0, b[2], b[3], Math.round(b[3] / 2)); x.fill();
    writeFileSync(join(dir, "images", "chip.png"), cv.toBuffer("image/png"));
  }

  const textLayer = (id, t, extra = {}) => ({
    id, kind: "image",
    text: { content: t.text, font: FONT, size: t.size, color: t.color ?? [255, 255, 255], align: "left", bold: true, boxW: t.boxW ?? Math.round(t.size * (t.text.length + 1) * 1.2) },
    transform: { x: t.pos[0], y: t.pos[1] },
    ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
  });

  const ops = [
    { op: "addLayer", layer: { id: "hero", kind: "image", imageFile: `images/${basename(RAW)}`, transform: { x: -cropX, y: -cropY, width: scaledW, height: scaledH } } },
    { op: "addLayer", layer: { id: "scrim", kind: "image", imageFile: "images/scrim.png", transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { id: "chip", kind: "image", imageFile: "images/chip.png", transform: { x: R.chip[0], y: R.chip[1] } } },
    { op: "addLayer", layer: { ...textLayer("chipLabel", { text: "3.15 — 4.15", size: R.label, color: [255, 255, 255], pos: [R.chip[0] + 18, R.chip[1] + Math.round(R.chip[3] * 0.2)], boxW: Math.round(R.chip[2] * 0.82) }) } },
    { op: "addLayer", layer: { ...textLayer("title", { text: "慢煮时光", size: R.capSize, pos: [Math.round(R.safe * 1.2), R.capY], boxW: Math.round(R.W * 0.5) }, { shadow: { angle: 90, distance: 4, blur: 10, color: [0, 0, 0], opacity: 0.5 } }) } },
    { op: "addLayer", layer: { ...textLayer("subtitle", { text: "春季手冲特调 · 门店开业", size: R.subSize, color: [224, 228, 234], pos: [Math.round(R.safe * 1.2), R.subY], boxW: Math.round(R.W * 0.5) }) } },
  ];
  const spec = {
    stem: R.stem, W: R.W, H: R.H, raw: { file: basename(RAW), w: RAWW, h: RAWH },
    fit: { s, cropX, cropY },
    scrim: { kind: "left", extent: Math.round(R.W * 0.62), checkWindow: [Math.round(R.safe), Math.round(R.H * 0.55), Math.round(R.W * 0.3), Math.round(R.H * 0.3)], minDelta: 15 },
    title: { text: "慢煮时光", size: R.capSize, pos: [Math.round(R.safe * 1.2), R.capY], window: [Math.round(R.safe), R.capY, Math.round(R.W * 0.45), Math.round(R.capSize * 1.45)], inkMin: 0.06 },
    chip: { box: R.chip, color: [42, 110, 86], shareMin: 0.4, labelInkMin: R.labelInkMin ?? 0.05, window: [R.chip[0] - 5, R.chip[1] - 5, R.chip[2] + 10, R.chip[3] + 10] },
    safeZone: R.safe,
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-set [${R.stem}]: ${R.W}x${R.H} crop(${cropX},${cropY}) title ${R.capSize}px`);
}
