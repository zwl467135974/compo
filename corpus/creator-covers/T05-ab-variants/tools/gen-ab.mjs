#!/usr/bin/env node
// gen-ab.mjs — the T05 A/B variant-batch generator: the T01 design frame,
// four declared title systems. Writes a project per variant under
// <root>/<stem>/. usage: node gen-ab.mjs <rawPhotoPath> <variantsRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const RAW = process.argv[2], ROOT = process.argv[3];
if (!RAW || !ROOT) { console.error("usage: gen-ab.mjs <rawPhotoPath> <variantsRoot>"); process.exit(2); }
const W = 1920, H = 1080, FONT = '"Microsoft YaHei", system-ui, sans-serif';
const AMBER = [255, 200, 80], RED = [190, 40, 55], GREEN = [60, 160, 90], DARK = [25, 25, 35];

// the T01 subject transform
const S = { scale: 0.353, w: Math.round(1920 * 0.353), h: Math.round(2880 * 0.353), x: 1050, y: 90 };

// per-variant: L2 segments (x precomputed), device, accent color
const VARIANTS = [
  { stem: "a", accent: AMBER, accentMin: 0.005,
    segments: [{ text: "理想职业", size: 130, pos: [120, 560], color: [255, 255, 255] },
               { text: "vs", size: 72, pos: [660, 612], color: AMBER },
               { text: "现实", size: 130, pos: [760, 560], color: [255, 255, 255] }],
    device: { kind: "banner", box: [82, 524, 651, 228], color: RED, shareMin: 0.5 } },
  { stem: "b", accent: AMBER, accentMin: 0.005,
    // the long contrast pair runs smaller (10 glyphs at 130 cannot fit the
    // left zone — size 95 keeps the line inside the safe area, clear of the subject)
    segments: [{ text: "月薪3千", size: 95, pos: [110, 570], color: [215, 215, 222] },
               { text: "vs", size: 66, pos: [505, 620], color: AMBER },
               { text: "月薪3万", size: 95, pos: [600, 570], color: [255, 255, 255] }],
    device: { kind: "banner", box: [588, 552, 400, 195], color: RED, shareMin: 0.45 } },
  { stem: "c", accent: [240, 180, 60], accentMin: 0.005,
    segments: [{ text: "第一份工作", size: 90, pos: [110, 565], color: [255, 255, 255] },
               { text: "教会我的事", size: 90, pos: [585, 565], color: [240, 180, 60] }],
    device: { kind: "underline", box: [115, 705, 830, 14], color: [240, 180, 60], shareMin: 0.4 } },
  { stem: "d", accent: GREEN, accentMin: 0,
    segments: [{ text: "裸辞之后我后悔了吗", size: 100, pos: [110, 570], color: [255, 255, 255] }],
    device: { kind: "badge", box: [110, 470, 150, 60], color: GREEN, label: { text: "深度", size: 36, color: [20, 20, 24], pos: [128, 481] }, shareMin: 0.45, inkMin: 0.08 } },
];

mkdirSync(join(ROOT), { recursive: true });
copyFileSync(RAW, join(ROOT, "..", "raw-src.jpg")); // keep the source next to the variants for the instrument

for (const V of VARIANTS) {
  const dir = join(ROOT, V.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(RAW, join(dir, "images", basename(RAW)));

  // field asset (the T01 gradient + panels, byte-identical design)
  {
    const cv = createCanvas(W, H), x = cv.getContext("2d");
    const g = x.createLinearGradient(0, 0, 0, H);
    g.addColorStop(0, "rgb(42,52,70)"); g.addColorStop(1, "rgb(22,28,40)");
    x.fillStyle = g; x.fillRect(0, 0, W, H);
    x.fillStyle = "rgba(255,255,255,0.07)";
    x.fillRect(900, 0, 180, H); x.fillRect(1560, 0, 180, H);
    writeFileSync(join(dir, "images", "field.png"), cv.toBuffer("image/png"));
  }
  // device asset
  if (V.device.kind !== "none") {
    const b = V.device.box;
    const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
    x.fillStyle = `rgb(${V.device.color.join(",")})`;
    if (V.device.kind === "badge") { x.beginPath(); x.roundRect(0, 0, b[2], b[3], 8); x.fill(); }
    else x.fillRect(0, 0, b[2], b[3]);
    writeFileSync(join(dir, "images", "device.png"), cv.toBuffer("image/png"));
  }

  const textLayer = (id, t, extra = {}) => ({
    id, kind: "image",
    text: { content: t.text, font: FONT, size: t.size, color: t.color ?? [255, 255, 255], align: "left", bold: true, boxW: t.boxW ?? Math.round(t.size * (t.text.length + 1) * 1.2) },
    transform: { x: t.pos[0], y: t.pos[1] },
    ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
  });

  const ops = [
    { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/field.png", transform: { x: 0, y: 0 } } },
  ];
  if (V.device.kind !== "none") {
    const b = V.device.box;
    ops.push({ op: "addLayer", layer: { id: "device", kind: "image", imageFile: "images/device.png", transform: { x: b[0], y: b[1] } } });
    if (V.device.label) ops.push({ op: "addLayer", layer: textLayer("devicelabel", V.device.label) });
  }
  ops.push({ op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${basename(RAW)}`, transform: { x: S.x, y: S.y, width: S.w, height: S.h } } });
  ops.push({ op: "setMask", id: "photo", subject: { threshold: 0.5, feather: 2 } });
  V.segments.forEach((seg, i) => {
    const stroke = seg.color[0] > 230 && seg.color[1] > 230 ? { stroke: { size: 10, color: DARK, opacity: 1, inside: false, position: "outside" } } : {};
    ops.push({ op: "addLayer", layer: { ...textLayer(`s${i}`, seg, stroke) } });
  });
  ops.push({ op: "addLayer", layer: { ...textLayer("l1", { text: "你小时候的梦想", size: 64, pos: [130, 320], boxW: 700 }, { shadow: { angle: 90, distance: 4, blur: 8, color: [0, 0, 0], opacity: 0.6 } }) } });

  const spec = {
    stem: V.stem, W, H, raw: { file: basename(RAW), w: 1920, h: 2880 }, subject: S,
    l1: { window: [120, 300, 640, 110], inkMin: 0.04 },
    band: { box: [110, 520, 930, 260], inkMin: 0.10, accent: V.accent, accentMin: V.accentMin },
    segments: V.segments, device: V.device, safeZone: 80, ratioBand: null,
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-ab [${V.stem}]: ${V.segments.length} segments + ${V.device.kind}`);
}
