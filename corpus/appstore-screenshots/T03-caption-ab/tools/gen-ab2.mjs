#!/usr/bin/env node
// gen-ab2.mjs — the T03 caption A/B generator: the T01 frame, four
// declared caption systems. Writes a project per variant.
// usage: gen-ab2.mjs <appshotPath> <variantsRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const RAW = process.argv[2], ROOT = process.argv[3];
if (!RAW || !ROOT) { console.error("usage: gen-ab2.mjs <appshotPath> <variantsRoot>"); process.exit(2); }
const W = 1290, H = 2796, FONT = '"Microsoft YaHei", system-ui, sans-serif';
const TOP = [24, 52, 96], BOTTOM = [96, 168, 200];
const GREEN = [52, 168, 90];

const VARIANTS = [
  { stem: "a", caption: "记录每一段山路", sub: "离线地图 · 轨迹记录 · 一键分享", badge: null },
  { stem: "b", caption: "山野在召唤", sub: "20000+ 条轨迹等你探索", badge: null },
  { stem: "c", caption: "拍下来，就出发", sub: "相机 · 识别 · 路线规划", badge: null },
  { stem: "d", caption: "山径 v3.0 全新上线", inkW: 1120, // mixed line: latin/digits are half-width (declared, not the len estimate)
    sub: "新增等高线与夜间模式", badge: { box: [545, 100, 200, 70], color: GREEN, label: { text: "NEW·V3", size: 40, color: [255, 255, 255], x: 535, y: 116, boxW: 220 }, shareMin: 0.4, inkMin: 0.04 } },
];

const shot = await loadImage(RAW);
for (const V of VARIANTS) {
  const dir = join(ROOT, V.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(RAW, join(dir, "images", basename(RAW)));

  // bg
  {
    const cv = createCanvas(W, H), x = cv.getContext("2d");
    const g = x.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, `rgb(${TOP.join(",")})`); g.addColorStop(1, `rgb(${BOTTOM.join(",")})`);
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    writeFileSync(join(dir, "images", "bg.png"), cv.toBuffer("image/png"));
  }
  // rounded card (the constant frame)
  const CARD = { box: [145, 620, 1000, 1778], r: 48, scale: 0.805 };
  {
    const cv = createCanvas(CARD.box[2], CARD.box[3]), x = cv.getContext("2d");
    x.beginPath(); x.roundRect(0, 0, CARD.box[2], CARD.box[3], CARD.r); x.clip();
    x.drawImage(shot, 0, 0, CARD.box[2], CARD.box[3]);
    writeFileSync(join(dir, "images", "card.png"), cv.toBuffer("image/png"));
  }
  // badge asset
  if (V.badge) {
    const b = V.badge.box;
    const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
    x.fillStyle = `rgb(${V.badge.color.join(",")})`;
    x.beginPath(); x.roundRect(0, 0, b[2], b[3], 35); x.fill();
    writeFileSync(join(dir, "images", "badge.png"), cv.toBuffer("image/png"));
  }

  const textLayer = (id, t, extra = {}) => ({
    id, kind: "image",
    text: { content: t.text, font: FONT, size: t.size, color: t.color, align: t.align ?? "center", bold: true, boxW: t.boxW ?? W },
    transform: { x: t.x ?? 0, y: t.y },
    ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
  });

  const ops = [
    { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/bg.png", transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { id: "card", kind: "image", imageFile: "images/card.png", transform: { x: CARD.box[0], y: CARD.box[1] }, effects: { shadow: { angle: 90, distance: 20, blur: 60, color: [0, 0, 20], opacity: 0.5 } } } },
    { op: "addLayer", layer: { ...textLayer("caption", { text: V.caption, size: 130, color: [255, 255, 255], y: 200 }) } },
    { op: "addLayer", layer: { ...textLayer("subtitle", { text: V.sub, size: 58, color: [220, 232, 240], y: 470 }) } },
  ];
  if (V.badge) {
    ops.splice(2, 0, { op: "addLayer", layer: { id: "badge", kind: "image", imageFile: "images/badge.png", transform: { x: V.badge.box[0], y: V.badge.box[1] } } });
    ops.splice(3, 0, { op: "addLayer", layer: { ...textLayer("badgelabel", { ...V.badge.label }) } });
  }

  const inkW = V.inkW ?? Math.round(V.caption.length * 130 * 1.05);
  const spec = {
    stem: V.stem, W, H, raw: { file: basename(RAW), w: 1242, h: 2208 },
    gradient: { top: TOP, bottom: BOTTOM, probes: [[60, 100], [60, H - 150], [60, Math.round(H / 2)]], tol: 12 },
    caption: { inkW, y: 200, window: [Math.round((W - inkW) / 2), 190, inkW, 185], inkMin: 0.06 },
    subtitle: { window: [200, 460, 890, 110], inkMin: 0.04 },
    badge: V.badge, card: CARD, safeZone: 70,
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-ab2 [${V.stem}]: "${V.caption}" + ${V.badge ? "badge" : "no badge"}`);
}
