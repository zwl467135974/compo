#!/usr/bin/env node
// gen-plate.mjs — the T01 step-plate generator: three cover-fitted panels
// + numbered badge chips + stage names + caption bands + the plate header.
// usage: gen-plate.mjs <stage1> <stage2> <stage3> <outDir>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const STAGES = process.argv.slice(2, 5);
const OUT = process.argv[5];
if (STAGES.length < 3 || !OUT) { console.error("usage: gen-plate.mjs <s1> <s2> <s3> <outDir>"); process.exit(2); }
const W = 3000, H = 1600, FONT = '"Microsoft YaHei", system-ui, sans-serif';

const NAMES = ["01 · 原始拍摄", "02 · 抠图合成", "03 · 光影重建"];
const SPEC = {
  canvas: { W, H },
  stages: STAGES.map((s) => basename(s)),
  header: {
    title: { text: "手表精修 · 三步流程", size: 76, color: [40, 40, 44], y: 55, boxW: W, window: [980, 50, 1040, 130], inkMin: 0.05 },
    sub: { text: "the compo pipeline, three steps", size: 38, color: [130, 130, 138], y: 172, boxW: W, window: [1050, 165, 900, 80], inkMin: 0.02 },
  },
  panels: [
    { box: [150, 330, 420, 420] }, { box: [840, 330, 420, 420] }, { box: [1530, 330, 420, 420] },
  ],
  badges: [
    { box: [162, 342, 56, 56], numeral: "1" }, { box: [852, 342, 56, 56], numeral: "2" }, { box: [1542, 342, 56, 56], numeral: "3" },
  ],
  badge: { color: [42, 110, 86], shareMin: 0.4, numeralInkMin: 0.03, window: [] }, // numeral band 3%: the digit ink varies by glyph ('1' is the thinnest at 3.6%); a missing digit reads ~0.5%
  names: [
    { text: "原始拍摄", size: 46, color: [40, 40, 44], x: 150, y: 800, boxW: 420, window: [150, 792, 420, 86], darkMin: 0.04 },
    { text: "抠图合成", size: 46, color: [40, 40, 44], x: 840, y: 800, boxW: 420, window: [840, 792, 420, 86], darkMin: 0.04 },
    { text: "光影重建", size: 46, color: [40, 40, 44], x: 1530, y: 800, boxW: 420, window: [1530, 792, 420, 86], darkMin: 0.04 },
  ],
  captions: [
    { en: "RAW CAPTURE · 原片直出", cn: "保留环境光", x: 160, y: 940, window: [150, 930, 430, 120], grayMin: 0.025 },
    { en: "MATTE CUTOUT · 主体分离", cn: "纯净抠图", x: 850, y: 940, window: [840, 930, 430, 120], grayMin: 0.025 },
    { en: "LIGHT REBUILD · 光影重建", cn: "场景合成", x: 1540, y: 940, window: [1530, 930, 430, 120], grayMin: 0.025 },
  ],
  capWin: { grayMin: 0.025 },
  safeZone: 60,
};
// fix the badge window references (declared per badge)
SPEC.badge.windows = SPEC.badges.map((b) => [b.box[0] - 5, b.box[1] - 5, b.box[2] + 10, b.box[3] + 10]);

mkdirSync(join(OUT, "images"), { recursive: true });
STAGES.forEach((s, i) => copyFileSync(s, join(OUT, "images", `stage${i + 1}.png`)));

// bg asset
{
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  x.fillStyle = "rgb(245,244,242)"; x.fillRect(0, 0, W, H);
  writeFileSync(join(OUT, "images", "bg.png"), cv.toBuffer("image/png"));
}

// panel assets: cover-fitted rounded crops
for (let i = 0; i < 3; i++) {
  const box = SPEC.panels[i].box;
  const img = await loadImage(STAGES[i]);
  const cv = createCanvas(box[2], box[3]), x = cv.getContext("2d");
  const s2 = Math.max(box[2] / img.width, box[3] / img.height);
  const dw = Math.round(img.width * s2), dh = Math.round(img.height * s2);
  x.beginPath(); x.roundRect(0, 0, box[2], box[3], 16); x.clip();
  x.drawImage(img, (box[2] - dw) / 2, (box[3] - dh) / 2, dw, dh);
  writeFileSync(join(OUT, "images", `panel${i + 1}.png`), cv.toBuffer("image/png"));
}
// badge chips: green circles + white numerals (drawn — a documentation
// device whose numerals are part of the declared plate design)
for (let i = 0; i < 3; i++) {
  const b = SPEC.badges[i].box;
  const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
  x.fillStyle = `rgb(${SPEC.badge.color.join(",")})`;
  x.beginPath(); x.arc(b[2] / 2, b[3] / 2, b[2] / 2, 0, Math.PI * 2); x.fill();
  x.fillStyle = "#ffffff"; x.font = `bold 34px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillText(String(i + 1), b[2] / 2, b[3] / 2 + 2);
  writeFileSync(join(OUT, "images", `badge${i + 1}.png`), cv.toBuffer("image/png"));
}

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: FONT, size: t.size, color: t.color ?? [60, 60, 66], align: t.align ?? "center", bold: t.bold ?? true, boxW: t.boxW ?? 500 },
  transform: { x: t.x ?? 0, y: t.y },
  ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
});

const ops = [
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/bg.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { ...textLayer("hTitle", { ...SPEC.header.title, x: 0 }) } },
  { op: "addLayer", layer: { ...textLayer("hSub", { ...SPEC.header.sub, x: 0, bold: false }) } },
  { op: "addLayer", layer: { id: "panel1", kind: "image", imageFile: "images/panel1.png", transform: { x: SPEC.panels[0].box[0], y: SPEC.panels[0].box[1] } } },
  { op: "addLayer", layer: { id: "panel2", kind: "image", imageFile: "images/panel2.png", transform: { x: SPEC.panels[1].box[0], y: SPEC.panels[1].box[1] } } },
  { op: "addLayer", layer: { id: "panel3", kind: "image", imageFile: "images/panel3.png", transform: { x: SPEC.panels[2].box[0], y: SPEC.panels[2].box[1] } } },
  { op: "addLayer", layer: { id: "badge1", kind: "image", imageFile: "images/badge1.png", transform: { x: SPEC.badges[0].box[0], y: SPEC.badges[0].box[1] } } },
  { op: "addLayer", layer: { id: "badge2", kind: "image", imageFile: "images/badge2.png", transform: { x: SPEC.badges[1].box[0], y: SPEC.badges[1].box[1] } } },
  { op: "addLayer", layer: { id: "badge3", kind: "image", imageFile: "images/badge3.png", transform: { x: SPEC.badges[2].box[0], y: SPEC.badges[2].box[1] } } },
];
SPEC.names.forEach((n, i) => ops.push({ op: "addLayer", layer: { ...textLayer(`name${i + 1}`, n) } }));
SPEC.captions.forEach((c, i) => {
  ops.push({ op: "addLayer", layer: { ...textLayer(`capEn${i}`, { text: c.en, size: 30, color: [120, 120, 128], x: c.x, y: c.y, boxW: 410, bold: false }) } });
  ops.push({ op: "addLayer", layer: { ...textLayer(`capCn${i}`, { text: c.cn, size: 30, color: [90, 90, 96], x: c.x, y: c.y + 44, boxW: 410, bold: false }) } });
});
writeFileSync(join(OUT, "ops.json"), JSON.stringify(ops, null, 2));
writeFileSync(join(OUT, "plate-spec.json"), JSON.stringify(SPEC, null, 2));
console.log(`gen-plate: ${W}x${H} — 3 panels + badges + names + captions + header`);
