#!/usr/bin/env node
// frame-ops.mjs — the T04 benefit-frame template generator
// usage: node frame-ops.mjs <material-stem>  → writes ops.json + text PNGs
// Fixed layout (the instrument verifies these slots): headline y44 size 66,
// product scaled 0.66 centered (y 170..698), spec pair y 726 size 42.
// Copy is per-material real listing language.
//
// AGENT-SIDE TEXT RASTERIZATION (fix-queue F11): compo has no Node-side
// text rasterizer yet — a text layer needs imageFile pixels PLUS the live
// text spec (the loader validates the spec; the editor re-rasterizes on
// edit). This generator draws the glyphs with @napi-rs/canvas (the same
// Skia the render path uses) and pairs the PNG with the spec, so the layer
// stays live for the editor while the agent stays op-driven.

import { createCanvas } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync } from "node:fs";

const CONFIG = {
  "headphones-yellow-bg": { headline: "静界·主动降噪", spec1: "40小时长续航", spec2: "Hi-Res 音质认证", bg: "#101418", text: [244, 244, 244], accent: [214, 178, 106] },
  "perfume-pink-bg":      { headline: "黑金限量款",     spec1: "东方木质调",   spec2: "留香12小时",    bg: "#1a1512", text: [238, 230, 218], accent: [217, 179, 108] },
  "sneaker-red-bg":       { headline: "轻量缓震跑鞋",   spec1: "网面透气",     spec2: "回弹大底",      bg: "#f4f0ea", text: [28, 28, 30],    accent: [176, 42, 38] },
  "sneaker-soft-bg":      { headline: "英伦麂皮",       spec1: "复古楦型",     spec2: "软底舒适",      bg: "#eef0f2", text: [28, 28, 30],    accent: [42, 98, 92] },
  "display-multi-object": { headline: "出行三件套",     spec1: "一盒收纳",     spec2: "随行随用",      bg: "#101820", text: [240, 240, 240], accent: [120, 190, 200], scale: 0.8 },
};

const stem = process.argv[2];
const cfg = CONFIG[stem];
if (!cfg) { console.error(`no frame config for "${stem}"`); process.exit(2); }
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

mkdirSync("images", { recursive: true });

// rasterize one text block at its slot size; canvas = slot box, glyphs
// centered per the spec's align
const rasterize = (id, content, size, color, boxW, bold) => {
  const h = Math.ceil(size * 1.3) + 8;
  const cv = createCanvas(boxW, h);
  const x = cv.getContext("2d");
  x.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
  x.font = `${bold ? "bold " : ""}${size}px ${FONT}`;
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillText(content, boxW / 2, h / 2);
  const file = `images/text-${id}.png`;
  writeFileSync(file, cv.toBuffer("image/png"));
  return { file, w: boxW, h };
};

const blocks = [
  { id: "headline", content: cfg.headline, size: 66, color: cfg.text, boxW: 720, y: 44 },
  { id: "spec1", content: cfg.spec1, size: 42, color: cfg.accent, boxW: 330, y: 726 },
  { id: "spec2", content: cfg.spec2, size: 42, color: cfg.accent, boxW: 330, y: 726 },
].map((b) => {
  const r = rasterize(b.id, b.content, b.size, b.color, b.boxW, true);
  return { ...b, raster: r };
});

const ops = [
  { op: "importImage", as: "frame-bg", fill: { width: 800, height: 800, background: cfg.bg } },
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/frame-bg.png" } },
  { op: "addLayer", layer: { id: "subject", kind: "image", transform: { x: Math.round(400 - 400 * (cfg.scale ?? 0.66)), y: Math.round(400 - 400 * (cfg.scale ?? 0.66)), width: Math.round(800 * (cfg.scale ?? 0.66)), height: Math.round(800 * (cfg.scale ?? 0.66)) } }, imageSource: "input/subject.png" },
  ...blocks.map((b) => ({
    op: "addLayer",
    layer: {
      id: b.id, kind: "image",
      imageFile: b.raster.file,
      transform: { x: b.id === "headline" ? 40 : b.id === "spec1" ? 60 : 410, y: b.y },
      text: {
        content: b.content, font: FONT, size: b.size, color: b.color,
        align: "center", boxW: b.boxW, bold: true, lineHeight: 1.2,
        originX: b.id === "headline" ? 40 : b.id === "spec1" ? 60 : 410,
        originY: b.y,
      },
    },
  })),
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
console.log(`frame ops for ${stem}: bg ${cfg.bg}, headline "${cfg.headline}" (text rasterized agent-side — F11)`);
