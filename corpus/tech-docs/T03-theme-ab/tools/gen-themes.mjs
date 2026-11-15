#!/usr/bin/env node
// gen-themes.mjs — the T03 theme A/B generator: the T01 step-plate
// structure in two declared themes (light/dark). Writes a project per
// theme. usage: gen-themes.mjs <s1> <s2> <s3> <themesRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const STAGES = process.argv.slice(2, 5);
const ROOT = process.argv[5];
if (STAGES.length < 3 || !ROOT) { console.error("usage: gen-themes.mjs <s1> <s2> <s3> <root>"); process.exit(2); }
const W = 3000, H = 1600, FONT = '"Microsoft YaHei", system-ui, sans-serif';

const THEMES = [
  { stem: "light", bg: [245, 244, 242], type: [40, 40, 44], sub: [130, 130, 138], cap: [120, 120, 128], polarity: "dark-ink" },
  { stem: "dark", bg: [26, 28, 32], type: [235, 235, 238], sub: [170, 175, 182], cap: [170, 175, 182], polarity: "light-ink" },
];
const PANELS = [{ box: [150, 330, 420, 420] }, { box: [840, 330, 420, 420] }, { box: [1530, 330, 420, 420] }];
const BADGES = [{ box: [162, 342, 56, 56], numeral: "1" }, { box: [852, 342, 56, 56], numeral: "2" }, { box: [1542, 342, 56, 56], numeral: "3" }];
const NAMES = ["原始拍摄", "抠图合成", "光影重建"];
const CAPS = [["RAW CAPTURE · 原片直出", "保留环境光"], ["MATTE CUTOUT · 主体分离", "纯净抠图"], ["LIGHT REBUILD · 光影重建", "场景合成"]];

for (const TH of THEMES) {
  const dir = join(ROOT, TH.stem);
  mkdirSync(join(dir, "images"), { recursive: true });

  // bg
  {
    const cv = createCanvas(W, H), x = cv.getContext("2d");
    x.fillStyle = `rgb(${TH.bg.join(",")})`; x.fillRect(0, 0, W, H);
    writeFileSync(join(dir, "images", "bg.png"), cv.toBuffer("image/png"));
  }
  // panels (cover-fitted rounded crops)
  for (let i = 0; i < 3; i++) {
    const img = await loadImage(STAGES[i]);
    const box = PANELS[i].box;
    const cv = createCanvas(box[2], box[3]), x = cv.getContext("2d");
    const s2 = Math.max(box[2] / img.width, box[3] / img.height);
    const dw = Math.round(img.width * s2), dh = Math.round(img.height * s2);
    x.beginPath(); x.roundRect(0, 0, box[2], box[3], 16); x.clip();
    x.drawImage(img, (box[2] - dw) / 2, (box[3] - dh) / 2, dw, dh);
    writeFileSync(join(dir, "images", `panel${i + 1}.png`), cv.toBuffer("image/png"));
  }
  // badge chips
  for (let i = 0; i < 3; i++) {
    const b = BADGES[i].box;
    const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
    x.fillStyle = "rgb(42,110,86)";
    x.beginPath(); x.arc(b[2] / 2, b[3] / 2, b[2] / 2, 0, Math.PI * 2); x.fill();
    x.fillStyle = "#ffffff"; x.font = `bold 34px ${FONT}`;
    x.textAlign = "center"; x.textBaseline = "middle";
    x.fillText(String(i + 1), b[2] / 2, b[3] / 2 + 2);
    writeFileSync(join(dir, "images", `badge${i + 1}.png`), cv.toBuffer("image/png"));
  }

  const textLayer = (id, t, extra = {}) => ({
    id, kind: "image",
    text: { content: t.text, font: FONT, size: t.size, color: t.color, align: "center", bold: t.bold ?? true, boxW: t.boxW ?? 500 },
    transform: { x: t.x ?? 0, y: t.y }, // the helper MUST honor t.x — the hardcoded 0 sent labels to the canvas edge (the T03-phases lesson, third occurrence)
    ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
  });

  const ops = [
    { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/bg.png", transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { ...textLayer("hTitle", { text: "手表精修 · 三步流程", size: 76, color: TH.type, y: 55, boxW: W }) } },
    { op: "addLayer", layer: { ...textLayer("hSub", { text: "the compo pipeline, three steps", size: 38, color: TH.sub, y: 172, boxW: W, bold: false }) } },
  ];
  for (let i = 0; i < 3; i++) {
    ops.push({ op: "addLayer", layer: { id: `panel${i}`, kind: "image", imageFile: `images/panel${i + 1}.png`, transform: { x: PANELS[i].box[0], y: PANELS[i].box[1] } } });
    ops.push({ op: "addLayer", layer: { id: `badge${i}`, kind: "image", imageFile: `images/badge${i + 1}.png`, transform: { x: BADGES[i].box[0], y: BADGES[i].box[1] } } });
    ops.push({ op: "addLayer", layer: { ...textLayer(`name${i}`, { text: NAMES[i], size: 46, color: TH.type, x: PANELS[i].box[0], y: 800, boxW: 420 }) } });
    ops.push({ op: "addLayer", layer: { ...textLayer(`capA${i}`, { text: CAPS[i][0], size: 30, color: TH.cap, x: PANELS[i].box[0], y: 940, boxW: 420, bold: false }) } });
    ops.push({ op: "addLayer", layer: { ...textLayer(`capB${i}`, { text: CAPS[i][1], size: 30, color: TH.cap, x: PANELS[i].box[0], y: 985, boxW: 420, bold: false }) } });
  }
  const spec = {
    stem: TH.stem, W, H, theme: { bg: TH.bg, polarity: TH.polarity }, stages: STAGES.map((s) => basename(s)),
    panels: PANELS, badges: BADGES,
    badge: { color: [42, 110, 86], shareMin: 0.4, numeralInkMin: 0.03, windows: BADGES.map((b) => [b.box[0] - 5, b.box[1] - 5, b.box[2] + 10, b.box[3] + 10]) },
    names: NAMES.map((n, i) => ({ text: n, window: [PANELS[i].box[0], 792, 420, 86], inkMin: 0.04, polarity: TH.polarity })),
    caps: NAMES.map((n, i) => ({ window: [PANELS[i].box[0], 932, 420, 120], inkMin: 0.025, polarity: TH.polarity })),
    titleWin: [980, 50, 1040, 130], titleInkMin: 0.05, subWin: [1050, 165, 900, 80], subInkMin: 0.02,
    safeZone: 60,
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-themes [${TH.stem}]: bg [${TH.bg.join(",")}] polarity ${TH.polarity}`);
}
