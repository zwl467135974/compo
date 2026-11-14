#!/usr/bin/env node
// gen-cover.mjs — the T01 人像大字封面 generator: cut-out subject over a
// declared gradient field + engine text layers (CJK) with stroke/shadow
// effects + a banner shape. Emits ops.json + cover-spec.json (the
// declared geometry the acceptance instrument reads).
// usage: node gen-cover.mjs <rawPhotoPath>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename } from "node:path";

const RAW = process.argv[2];
if (!RAW) { console.error("usage: gen-cover.mjs <rawPhotoPath>"); process.exit(2); }

const W = 1920, H = 1080;
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

// ── declared design ──
const SPEC = {
  canvas: { W, H },
  raw: { file: basename(RAW), w: 1920, h: 2880 },
  subject: {
    // cutout transform: raw (1920×2880) → scale 0.353 → 678×1017 at (1050, 90)
    scale: 0.353, w: Math.round(1920 * 0.353), h: Math.round(2880 * 0.353), x: 1050, y: 90,
    fingerprint: [ // source-coord windows mapped by scale+offset (high-alpha interiors)
      { name: "shirt", src: [560, 2150, 200, 200] },
      { name: "hair", src: [700, 1420, 160, 120] },
    ],
    edgeProbe: { box: [1320, 215, 30, 24], maxLuma: 120 }, // above-head: field, not wall
    bleedRect: [1050, 90, 678, 990], // the declared full-bleed rect (clipped at canvas bottom) — the safe-zone clause excludes it
  },
  field: {
    top: [42, 52, 70], bottom: [22, 28, 40], probes: [[100, 60], [100, 1020]], tol: 14,
    panels: [{ x: 900, w: 180, lumadelta: 8, sampleY: 400, refX: 700 }],
  },
  title: {
    safeZone: 80,
    l1: { text: "你小时候的梦想", size: 64, box: [120, 300, 640, 110], pos: [130, 320], inkMin: 0.04, stripAbove: { box: [130, 252, 600, 40], maxLuma: 110 } },
    banner: { box: [78, 524, 655, 228], color: [190, 40, 55], shareMin: 0.5 },
    l2a: { text: "理想职业", size: 130, pos: [120, 560], window: [110, 545, 560, 200], inkMin: 0.08, strokeMin: 0.015 },
    vs: { text: "vs", size: 72, color: [255, 200, 80], pos: [660, 612], window: [655, 605, 120, 100], inkMin: 0.04 },
    l2c: { text: "现实", size: 130, pos: [760, 560], window: [750, 545, 300, 200], inkMin: 0.10, stripAbove: { box: [110, 490, 545, 40], maxLuma: 110 } },
  },
};
const S = SPEC.subject;
const banner = SPEC.title.banner;
const l2a = SPEC.title.l2a, vs = SPEC.title.vs, l2c = SPEC.title.l2c, l1 = SPEC.title.l1;
const rim = { color: [25, 25, 35], opacity: 1 };

// ── bg asset: declared gradient + two translucent panels ──
const fieldAsset = () => {
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, `rgb(${SPEC.field.top.join(",")})`);
  g.addColorStop(1, `rgb(${SPEC.field.bottom.join(",")})`);
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  x.fillStyle = "rgba(255,255,255,0.07)";
  for (const p of SPEC.field.panels) x.fillRect(p.x, 0, p.w, H);
  return cv.toBuffer("image/png");
};

mkdirSync("images", { recursive: true });
writeFileSync("images/field.png", fieldAsset());
// banner strip: decorative geometry (canvas asset — the CJK TYPE rides the
// engine's text layers; this is not the surface under test)
{
  const cv = createCanvas(banner.box[2], banner.box[3]), x = cv.getContext("2d");
  x.fillStyle = `rgb(${banner.color.join(",")})`;
  x.fillRect(0, 0, banner.box[2], banner.box[3]);
  writeFileSync("images/banner.png", cv.toBuffer("image/png"));
}
copyFileSync(RAW, `images/${SPEC.raw.file}`); // keep the real extension — decode by name

const textLayer = (id, t, extra = {}) => ({
  id, kind: "image",
  text: { content: t.text, font: FONT, size: t.size, color: t.color ?? [255, 255, 255], align: "left", boxW: Math.round(t.size * (t.text.length + 1) * 1.2), bold: true },
  transform: { x: t.pos[0], y: t.pos[1] },
  ...(Object.keys(extra).length ? { effects: extra } : {}),
});

const ops = [
  { op: "importImage", as: "field", source: "images/field.png" },
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/field.png", transform: { x: 0, y: 0 } } },
  { op: "addLayer", layer: { id: "banner", kind: "image", imageFile: "images/banner.png", transform: { x: banner.box[0], y: banner.box[1] } } },
  { op: "addLayer", layer: { id: "l2a", ...textLayer("l2a", l2a, { stroke: { size: 10, color: rim.color, opacity: 1, inside: false, position: "outside" } }) } },
  { op: "addLayer", layer: textLayer("vs", vs) },
  { op: "addLayer", layer: textLayer("l2c", l2c, { stroke: { size: 10, color: rim.color, opacity: 1, inside: false, position: "outside" }, shadow: { angle: 90, distance: 6, blur: 12, color: [0, 0, 0], opacity: 0.6 } }) },
  { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${SPEC.raw.file}`, transform: { x: S.x, y: S.y, width: S.w, height: S.h } } },
  { op: "setMask", id: "photo", subject: { threshold: 0.5, feather: 2 } },
  { op: "reorderLayer", id: "photo", above: "bg" },
  { op: "addLayer", layer: { id: "l1", ...textLayer("l1", l1, { shadow: { angle: 90, distance: 4, blur: 8, color: [0, 0, 0], opacity: 0.6 } }) } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("cover-spec.json", JSON.stringify(SPEC, null, 2));
console.log(`gen-cover: ${W}x${H} declared — subject ${S.w}x${S.h}@(${S.x},${S.y}) + banner + 4 engine text layers`);
