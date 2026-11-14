#!/usr/bin/env node
// gen-shot.mjs — the T01 store-screenshot generator: brand gradient +
// caption block + the app screenshot in a rounded-corner card asset with
// a shadow effect. Emits ops.json + shot-spec.json.
// usage: gen-shot.mjs <appshotPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-shot.mjs <appshotPath>"); process.exit(2); }
const W = 1290, H = 2796, FONT = '"Microsoft YaHei", system-ui, sans-serif';

const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1242, h: 2208 },
  gradient: {
    top: [24, 52, 96], bottom: [96, 168, 200],
    probes: [[100, 100], [100, 2650], [60, 1400]],
    mid: [Math.round(24 + (96 - 24) * 0.47), Math.round(52 + (168 - 52) * 0.47), Math.round(96 + (200 - 96) * 0.47)],
    tol: 12,
  },
  caption: { text: "记录每一段山路", size: 130, color: [255, 255, 255], pos: [0, 200], boxW: 1290, align: "center", window: [200, 190, 890, 190], inkMin: 0.06 },
  subtitle: { text: "离线地图 · 轨迹记录 · 一键分享", size: 58, color: [220, 232, 240], pos: [0, 470], boxW: 1290, align: "center", window: [200, 460, 890, 110], inkMin: 0.04 },
  card: { box: [145, 620, 1000, 1778], r: 48, scale: 0.805, shadow: { angle: 90, distance: 20, blur: 60, color: [0, 0, 20], opacity: 0.5 } },
  safeZone: 70,
};

const shot = await loadImage(RAW);
mkdirSync("images", { recursive: true });
copyFileSync(RAW, `images/${SPEC.raw.file}`);

// bg gradient asset
{
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, `rgb(${SPEC.gradient.top.join(",")})`);
  g.addColorStop(1, `rgb(${SPEC.gradient.bottom.join(",")})`);
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  writeFileSync("images/bg.png", cv.toBuffer("image/png"));
}
// rounded card asset: the appshot drawn at its native aspect (input aspect
// == card aspect → the whole photo, scale 0.805, no crop)
{
  const [cw, ch] = [SPEC.card.box[2], SPEC.card.box[3]];
  const cv = createCanvas(cw, ch), x = cv.getContext("2d");
  x.beginPath(); x.roundRect(0, 0, cw, ch, SPEC.card.r); x.clip();
  x.drawImage(shot, 0, 0, cw, ch);
  writeFileSync("images/card.png", cv.toBuffer("image/png"));
}

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: FONT, size: t.size, color: t.color, align: t.align, bold: true, boxW: t.boxW },
  transform: { x: t.pos[0], y: t.pos[1] },
  ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
});

const b = SPEC.card.box;
const ops = [
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/bg.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "card", kind: "image", imageFile: "images/card.png", transform: { x: b[0], y: b[1] }, effects: { shadow: SPEC.card.shadow } } },
  { op: "addLayer", layer: { ...textLayer("caption", SPEC.caption) } },
  { op: "addLayer", layer: { ...textLayer("subtitle", SPEC.subtitle) } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("shot-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-shot: ${W}x${H} declared — gradient + caption + rounded card ${b[2]}x${b[3]}`);
