#!/usr/bin/env node
// gen-callouts.mjs — the T03 annotated-hero generator: the product at
// center, selling-point callout chips alternating left/right, each tied
// to an anchor dot on the product by a leader line.
// usage: node gen-callouts.mjs [variant]
// Declares callout-spec.json — the instrument verifies render == declaration.
// Type is code-drawn; the engine composites. Flat surfaces (the ISSUES #3
// convention: no layer shadows).
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const variant = process.argv[2] === "variant";
const W = 800, H = 800;
mkdirSync("images", { recursive: true });
const FONT = '"Microsoft YaHei", system-ui, sans-serif';
const hex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;

const FIELD = variant ? { top: [208, 226, 246], bot: [178, 204, 238] } : { top: [252, 226, 168], bot: [248, 204, 130] };
const CHIP = variant ? [36, 96, 208] : [206, 26, 26];
const STAGE = [255, 255, 255];
const STAGE_BOX = [140, 120, 520, 560];

const SLOTS = variant
  ? {
      product: "watch-gray-bg",
      chips: [
        { title: "心率监测", sub: "24h 连续记录", anchor: [430, 300], chip: [40, 210], side: "left" },
        { title: "7天续航", sub: "一次充电无忧", anchor: [470, 500], chip: [40, 430], side: "left" },
        { title: "50m 防水", sub: "游泳可佩戴", anchor: [440, 620], chip: [470, 640], side: "right" },
        { title: "NFC 支付", sub: "抬手即刷", anchor: [480, 360], chip: [470, 130], side: "right" },
      ],
    }
  : {
      product: "headphones-yellow-bg",
      chips: [
        { title: "主动降噪", sub: "-42dB 深度静音", anchor: [350, 200], chip: [40, 150], side: "left" },
        { title: "40小时续航", sub: "快充10分钟听3小时", anchor: [360, 420], chip: [40, 400], side: "left" },
        { title: "蓝牙5.3", sub: "双设备同连", anchor: [420, 560], chip: [460, 620], side: "right" },
        { title: "Hi-Res 认证", sub: "母带级声场", anchor: [430, 180], chip: [460, 120], side: "right" },
      ],
    };

const spec = {
  rung: variant ? "variant" : "standard",
  canvas: { W, H },
  field: FIELD,
  stage: { box: STAGE_BOX, fill: STAGE, r: 20 },
  product: { stem: SLOTS.product, box: [190, 150, 420, 480] },
  chips: [],
};

// chip pill: 250×64, rounded 32; leader: chip edge → elbow → anchor dot
const chipAsset = (title, sub) => {
  const cv = createCanvas(250, 64), x = cv.getContext("2d");
  x.beginPath(); x.roundRect(0, 0, 250, 64, 32);
  x.fillStyle = rgb(CHIP); x.fill();
  x.beginPath(); x.arc(32, 32, 18, 0, Math.PI * 2);
  x.fillStyle = "#ffffff"; x.fill();
  x.beginPath(); x.arc(32, 32, 8, 0, Math.PI * 2);
  x.fillStyle = rgb(CHIP); x.fill();
  x.textBaseline = "middle";
  x.font = `bold 21px ${FONT}`;
  x.textAlign = "left";
  x.fillStyle = "#ffffff";
  x.fillText(title, 58, 24);
  x.font = `13px ${FONT}`;
  x.fillStyle = "rgba(255,255,255,0.85)";
  x.fillText(sub, 58, 46);
  return cv.toBuffer("image/png");
};
const lineAsset = (x1, y1, x2, y2) => {
  const w = Math.abs(x2 - x1) + 6, h = Math.abs(y2 - y1) + 6;
  const cv = createCanvas(w, h), x = cv.getContext("2d");
  x.strokeStyle = rgb(CHIP);
  x.lineWidth = 3;
  x.beginPath();
  x.moveTo(x1 - Math.min(x1, x2) + 3, y1 - Math.min(y1, y2) + 3);
  x.lineTo(x2 - Math.min(x1, x2) + 3, y2 - Math.min(y1, y2) + 3);
  x.stroke();
  return { buf: cv.toBuffer("image/png"), w, h, ox: Math.min(x1, x2) - 3, oy: Math.min(y1, y2) - 3 };
};
const dotAsset = () => {
  const cv = createCanvas(14, 14), x = cv.getContext("2d");
  x.beginPath(); x.arc(7, 7, 6, 0, Math.PI * 2);
  x.fillStyle = rgb(CHIP); x.fill();
  x.beginPath(); x.arc(7, 7, 3, 0, Math.PI * 2);
  x.fillStyle = "#ffffff"; x.fill();
  return cv.toBuffer("image/png");
};

const ops = [
  { op: "importImage", as: "field-bg", fill: { width: W, height: H, background: hex(FIELD.top) } },
  { op: "addLayer", layer: { id: "field", kind: "image", imageFile: "images/field.png", transform: { x: 0, y: 0, width: W, height: H } } },
];

// field: the warm gradient base (the ops reference it — write it first)
{
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, rgb(FIELD.top)); g.addColorStop(1, rgb(FIELD.bot));
  x.fillStyle = g; x.fillRect(0, 0, W, H);
  writeFileSync("images/field.png", cv.toBuffer("image/png"));
}

// stage
{
  const pad = 8;
  const [sx, sy, sw, sh] = STAGE_BOX;
  const cv = createCanvas(sw + pad * 2, sh + pad * 2), x = cv.getContext("2d");
  x.beginPath(); x.roundRect(pad, pad, sw, sh, 20);
  x.fillStyle = rgb(STAGE); x.fill();
  writeFileSync("images/stage.png", cv.toBuffer("image/png"));
  ops.push({ op: "addLayer", layer: { id: "stage", kind: "image", imageFile: "images/stage.png", transform: { x: sx - pad, y: sy - pad, width: sw + pad * 2, height: sh + pad * 2 } } });
}

// the real cutout, fit into the stage center
const LISTING = join(dirname(fileURLToPath(import.meta.url)), "../../../ecommerce-listing/T02-transparent/runs");
const srcPath = join(LISTING, `2026-11-08-${SLOTS.product}`, "deliverable-transparent.png");
const img = await loadImage(readFileSync(srcPath));
copyFileSync(srcPath, "images/product.png");
const [bx, by, bw, bh] = spec.product.box;
const ih = bh, iw = Math.round((img.width * ih) / img.height);
const iw2 = Math.min(iw, bw), ih2 = Math.round((img.height * iw2) / img.width);
const ix = bx + Math.round((bw - iw2) / 2), iy = by + Math.round((bh - ih2) / 2);
ops.push({ op: "addLayer", layer: { id: "product", kind: "image", imageFile: "images/product.png", transform: { x: ix, y: iy, width: iw2, height: ih2 } } });
spec.product.placed = { at: [ix, iy], w: iw2, h: ih2 };

// chips + leaders + dots (chips ABOVE the product layer = annotated on it)
const dot = dotAsset();
writeFileSync("images/dot.png", dot);
for (const [i, ch] of SLOTS.chips.entries()) {
  const [cx, cy] = ch.chip;
  writeFileSync(`images/chip-${i}.png`, chipAsset(ch.title, ch.sub));
  ops.push({ op: "addLayer", layer: { id: `chip-${i}`, kind: "image", imageFile: `images/chip-${i}.png`, transform: { x: cx, y: cy, width: 250, height: 64 } } });
  // leader: from the chip's product-facing edge to the anchor
  const lx1 = ch.side === "left" ? cx + 250 : cx;
  const ly1 = cy + 32;
  const lx2 = ch.anchor[0], ly2 = ch.anchor[1];
  const L = lineAsset(lx1, ly1, lx2, ly2);
  writeFileSync(`images/leader-${i}.png`, L.buf);
  ops.push({ op: "addLayer", layer: { id: `leader-${i}`, kind: "image", imageFile: `images/leader-${i}.png`, transform: { x: L.ox, y: L.oy, width: L.w, height: L.h } } });
  ops.push({ op: "addLayer", layer: { id: `dot-${i}`, kind: "image", imageFile: "images/dot.png", transform: { x: lx2 - 7, y: ly2 - 7, width: 14, height: 14 } } });
  const seg = { from: [lx1, ly1], to: [lx2, ly2] };
  const mx = Math.round((lx1 + lx2) / 2), my = Math.round((ly1 + ly2) / 2);
  spec.chips.push({ title: ch.title, sub: ch.sub, box: [cx, cy, 250, 64], fill: CHIP, seg, mid: [mx, my], anchor: lx2 + "," + ly2 });
}

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("callout-spec.json", JSON.stringify(spec, null, 2));
console.log(`gen-callouts [${spec.rung}]: assets + ops.json + callout-spec.json written (${SLOTS.product})`);
