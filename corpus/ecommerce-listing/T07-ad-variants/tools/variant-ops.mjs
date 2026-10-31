#!/usr/bin/env node
// variant-ops.mjs — the T07 ad-variant template generator
// usage: node variant-ops.mjs <stem> <a|b|c>  → ops.json + text PNGs in CWD
// 400×400 promo frame: product scaled 0.5 centered, promo headline top,
// angle line bottom. Same subject transform across variants (consistency).
import { createCanvas } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync } from "node:fs";

const CONFIG = {
  "headphones-yellow-bg": { a: { bg: "#8c1f1a", line: "限时直降" }, b: { bg: "#101418", line: "新品首发" }, c: { bg: "#1c2a3a", line: "赠品同送" }, product: "静界·主动降噪" },
  "perfume-pink-bg":      { a: { bg: "#2a1d10", line: "会员专享" }, b: { bg: "#8c1f1a", line: "节日礼遇" }, c: { bg: "#101418", line: "限量发售" }, product: "黑金限量款" },
  "sneaker-red-bg":       { a: { bg: "#101418", line: "立即抢购" }, b: { bg: "#8c1f1a", line: "爆款返场" }, c: { bg: "#243b2a", line: "新品首发" }, product: "轻量缓震跑鞋" },
  "sneaker-soft-bg":      { a: { bg: "#3a2a1a", line: "复古回归" }, b: { bg: "#101418", line: "本周主打" }, c: { bg: "#5a1a2a", line: "限时优惠" }, product: "英伦麂皮" },
  "display-multi-object": { a: { bg: "#101820", line: "套装直降" }, b: { bg: "#2a1a3a", line: "出行必备" }, c: { bg: "#8c1f1a", line: "节日礼盒" }, product: "出行三件套" },
};
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

const [stem, v] = [process.argv[2], process.argv[3]];
const material = CONFIG[stem];
const cfg = material?.[v];
if (!cfg) { console.error(`no variant config for "${stem}" "${v}"`); process.exit(2); }
const PRODUCT = material.product;
mkdirSync("images", { recursive: true });

const raster = (id, content, size, color, boxW) => {
  const h = Math.ceil(size * 1.3) + 6;
  const cv = createCanvas(boxW, h);
  const x = cv.getContext("2d");
  x.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
  x.font = `bold ${size}px ${FONT}`;
  x.textAlign = "center";
  x.textBaseline = "middle";
  x.fillText(content, boxW / 2, h / 2);
  const file = `images/text-${id}.png`;
  writeFileSync(file, cv.toBuffer("image/png"));
  return file;
};

const accent = v === "a" ? [255, 214, 130] : v === "b" ? [240, 240, 240] : [150, 220, 190];
const ops = [
  { op: "importImage", as: "v-bg", fill: { width: 400, height: 400, background: cfg.bg } },
  { op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/v-bg.png" } },
  { op: "addLayer", layer: { id: "subject", kind: "image", transform: { x: 100, y: 120, width: 200, height: 200 } }, imageSource: "input/subject.png" },
  { op: "addLayer", layer: {
      id: "promo", kind: "image", imageFile: raster(`promo-${v}`, cfg.line, 40, [255, 255, 255], 340), transform: { x: 30, y: 40 },
      text: { content: cfg.line, font: FONT, size: 40, color: [255, 255, 255], align: "center", boxW: 340, bold: true, originX: 30, originY: 40 },
  } },
  { op: "addLayer", layer: {
      id: "product-line", kind: "image", imageFile: raster(`prod-${v}`, cfg.product, 26, accent, 340), transform: { x: 30, y: 330 },
      text: { content: PRODUCT, font: FONT, size: 26, color: accent, align: "center", boxW: 340, bold: true, originX: 30, originY: 330 },
  } },
];
writeFileSync("ops.json", JSON.stringify(ops, null, 2));
console.log(`variant ${v} for ${stem}: bg ${cfg.bg}, "${cfg.line}"`);
