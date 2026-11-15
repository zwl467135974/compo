#!/usr/bin/env node
// gen-phases.mjs — the T03 copy-phase generator: the T01 KV frame with
// three declared PHASE SYSTEMS (预热/爆发/返场 — badge text/color, subtitle,
// accent register per phase). usage: gen-phases.mjs <raw> <variantsRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const RAW = process.argv[2], ROOT = process.argv[3];
if (!RAW || !ROOT) { console.error("usage: gen-phases.mjs <raw> <variantsRoot>"); process.exit(2); }
const W = 1080, H = 1440, FONT = '"Microsoft YaHei", system-ui, sans-serif';
const S = { scale: 1.349, x0: 539, y0: 0, w: Math.round(1600 * 1.349), h: Math.round(1068 * 1.349) };

// per phase: badge text/color (the temporal code), subtitle, accent
const PHASES = [
  { stem: "warmup", name: "预热", badge: { text: "敬请期待", color: [200, 160, 60] },
    sub: "第二家门店 · 3.15 敬请期待", accent: [200, 160, 60] },
  { stem: "peak", name: "爆发", badge: { text: "开业中", color: [42, 110, 86] },
    sub: "开业特调 · 第二杯半价", accent: [42, 110, 86] },
  { stem: "encore", name: "返场", badge: { text: "返场一周", color: [150, 70, 60] },
    sub: "返场一周 · 错过再等一年", accent: [150, 70, 60] },
];

mkdirSync(ROOT, { recursive: true });
copyFileSync(RAW, join(ROOT, "..", "kv-src.jpg"));

for (const P of PHASES) {
  const dir = join(ROOT, P.stem);
  mkdirSync(join(dir, "images"), { recursive: true });
  copyFileSync(RAW, join(dir, "images", basename(RAW)));

  // scrim asset
  {
    const cv = createCanvas(W, H), x = cv.getContext("2d");
    const g = x.createLinearGradient(0, 700, 0, H);
    g.addColorStop(0, "rgba(20,22,26,0)"); g.addColorStop(1, "rgba(20,22,26,0.68)");
    x.fillStyle = g; x.fillRect(0, 700, W, H - 700);
    writeFileSync(join(dir, "images", "scrim.png"), cv.toBuffer("image/png"));
  }
  // badge chip asset (the phase color = the temporal code)
  {
    const cv = createCanvas(260, 76), x = cv.getContext("2d");
    x.fillStyle = `rgb(${P.badge.color.join(",")})`;
    x.beginPath(); x.roundRect(0, 0, 260, 76, 38); x.fill();
    writeFileSync(join(dir, "images", "chip.png"), cv.toBuffer("image/png"));
  }

  const textLayer = (id, t, extra = {}) => ({
    id, kind: "image",
    text: { content: t.text, font: FONT, size: t.size, color: t.color ?? [255, 255, 255], align: "center", bold: true, boxW: t.boxW ?? W },
    transform: { x: t.x ?? 0, y: t.y },
    ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
  });

  const ops = [
    { op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${basename(RAW)}`, transform: { x: -S.x0, y: -S.y0, width: S.w, height: S.h } } },
    { op: "addLayer", layer: { id: "scrim", kind: "image", imageFile: "images/scrim.png", transform: { x: 0, y: 0 } } },
    { op: "addLayer", layer: { id: "chip", kind: "image", imageFile: "images/chip.png", transform: { x: 410, y: 1005 } } },
    { op: "addLayer", layer: { ...textLayer("badgeLabel", { text: P.badge.text, size: 40, color: [255, 255, 255], x: 410, y: 1017, boxW: 260 }) } }, // x on the chip — the centered raster must sit over the pill
    { op: "addLayer", layer: { ...textLayer("title", { text: "慢煮时光", size: 130, y: 880 }) } },
    { op: "addLayer", layer: { ...textLayer("subtitle", { text: P.sub, size: 52, color: [228, 232, 238], y: 1080 }) } },
    { op: "addLayer", layer: { ...textLayer("brand", { text: "山雾咖啡 BRAND", size: 36, color: [200, 205, 212], y: 1330 }) } },
  ];
  const spec = {
    stem: P.stem, W, H, raw: { file: basename(RAW), w: 1600, h: 1068 }, fit: S,
    title: { window: [290, 870, 500, 190], inkMin: 0.06 },
    subtitle: { text: P.sub, window: [140, 1070, 800, 105], inkMin: 0.04 },
    badge: { text: P.badge.text, color: P.badge.color, box: [410, 1005, 260, 76], window: [405, 1000, 270, 86], shareMin: 0.4, labelInkMin: 0.04 },
    brand: { window: [340, 1320, 400, 70], inkMin: 0.03 },
    accent: P.accent, accentMin: 0.01,
    safeZone: 60,
  };
  writeFileSync(join(dir, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(dir, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-phases [${P.stem}]: badge ${P.badge.text} + accent [${P.accent.join(",")}]`);
}
