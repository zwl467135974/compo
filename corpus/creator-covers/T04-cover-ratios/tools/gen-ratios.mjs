#!/usr/bin/env node
// gen-ratios.mjs — the T04 multi-ratio generator: one design system,
// three declared re-compositions (公众号首图 900×383 / 次图 200×200 /
// 视频号竖版 1080×1440). Writes a project dir per variant under
// <root>/<stem>/ with ops.json + spec.json.
// usage: node gen-ratios.mjs <rawPhotoPath> <variantsRoot>
import { writeFileSync, mkdirSync, copyFileSync } from "node:fs";
import { createCanvas } from "@napi-rs/canvas";
import { basename, join } from "node:path";

const RAW = process.argv[2], ROOT = process.argv[3];
if (!RAW || !ROOT) { console.error("usage: gen-ratios.mjs <rawPhotoPath> <variantsRoot>"); process.exit(2); }
const FONT = '"Microsoft YaHei", system-ui, sans-serif';
const RAWW = 1920, RAWH = 1293;

// cover-fit: scale = max(W/rw, H/rh); the crop offset picks the declared zone
const coverFit = (W, H, zone) => {
  const s = Math.max(W / RAWW, H / RAWH);
  const x0 = Math.round(zone.cx * s - W / 2), y0 = Math.round(zone.cy * s - H / 2);
  return { s, x0: Math.max(0, Math.min(x0, RAWW * s - W)), y0: Math.max(0, Math.min(y0, RAWH * s - H)) };
};

// zone.cx/cy = the scene point kept centered (raw coords)
const RATIOS = [
  {
    stem: "wide", W: 900, H: 383, zone: { cx: 1050, cy: 540 }, safeZone: 40,
    scrim: { kind: "left", extent: 500, alphaMax: 0.6, checkWindow: [120, 330, 200, 45], minDelta: 12 },
    badge: { box: [60, 96, 190, 50], color: [240, 180, 60], label: { text: "地理志 · VOL.3", size: 26, color: [30, 30, 34] }, window: [55, 91, 200, 60], shareMin: 0.45, inkMin: 0.06 },
    title: { text: "当湖水遇上火山", size: 54, boxW: 480, pos: [60, 230], window: [55, 220, 560, 110], inkMin: 0.10 },
  },
  {
    stem: "square", W: 200, H: 200, zone: { cx: 1050, cy: 500 }, safeZone: 16,
    scrim: { kind: "bottom", extent: 90, alphaMax: 0.7, checkWindow: [183, 145, 15, 45], minDelta: 8 },
    badge: null, // the extreme-simplification variant: no badge, the title IS the brand
    title: { text: "地理志", size: 52, boxW: 164, pos: [18, 112], window: [10, 105, 180, 84], inkMin: 0.12 },
  },
  {
    stem: "vertical", W: 1080, H: 1440, zone: { cx: 1100, cy: 540 }, safeZone: 80,
    scrim: { kind: "bottom", extent: 740, alphaMax: 0.75, checkWindow: [200, 980, 300, 120], minDelta: 12 },
    badge: { box: [80, 180, 300, 78], color: [240, 180, 60], label: { text: "地理志 · VOL.3", size: 40, color: [30, 30, 34] }, window: [75, 175, 310, 88], shareMin: 0.45, inkMin: 0.06 },
    // 直排 via a per-glyph layer stack — the CLI rasterizer ignores
    // direction: "vertical" (ISSUES #14); the stack IS the 直排 look
    title: { text: "当湖水遇上火山", size: 100, glyphs: { x: 850, y0: 300, pitch: 108 }, window: [840, 280, 140, 900], inkMin: 0.12 },
  },
];

for (const R of RATIOS) {
  const fit = coverFit(R.W, R.H, R.zone);
  mkdirSync(join(ROOT, R.stem, "images"), { recursive: true });
  copyFileSync(RAW, join(ROOT, R.stem, "images", basename(RAW)));

  // scrim asset
  {
    const cv = createCanvas(R.W, R.H), x = cv.getContext("2d");
    const g = R.scrim.kind === "left"
      ? x.createLinearGradient(0, 0, R.scrim.extent, 0)
      : x.createLinearGradient(0, R.H - R.scrim.extent, 0, R.H);
    g.addColorStop(0, `rgba(0,0,0,${R.scrim.alphaMax})`);
    g.addColorStop(1, "rgba(0,0,0,0)");
    x.fillStyle = g;
    if (R.scrim.kind === "left") x.fillRect(0, 0, R.scrim.extent, R.H);
    else x.fillRect(0, R.H - R.scrim.extent, R.W, R.scrim.extent);
    writeFileSync(join(ROOT, R.stem, "images", "scrim.png"), cv.toBuffer("image/png"));
  }
  // badge asset
  if (R.badge) {
    const b = R.badge.box;
    const cv = createCanvas(b[2], b[3]), x = cv.getContext("2d");
    x.fillStyle = `rgb(${R.badge.color.join(",")})`;
    x.beginPath(); x.roundRect(0, 0, b[2], b[3], 8); x.fill();
    writeFileSync(join(ROOT, R.stem, "images", "badge.png"), cv.toBuffer("image/png"));
  }

  const textLayer = (id, t, extra = {}) => ({
    id, kind: "image",
    text: { content: t.text, font: FONT, size: t.size, color: t.color ?? [255, 255, 255], align: "left", bold: true, ...(t.boxW ? { boxW: t.boxW } : {}) },
    transform: { x: t.pos[0], y: t.pos[1] },
    ...(extra && Object.keys(extra).length ? { effects: extra } : {}),
  });

  const ops = [{ op: "addLayer", layer: { id: "photo", kind: "image", imageFile: `images/${basename(RAW)}`, transform: { x: -fit.x0, y: -fit.y0, width: Math.round(RAWW * fit.s), height: Math.round(RAWH * fit.s) } } }];
  ops.push({ op: "addLayer", layer: { id: "scrim", kind: "image", imageFile: "images/scrim.png", transform: { x: 0, y: 0 } } });
  if (R.badge) {
    ops.push({ op: "addLayer", layer: { id: "badge", kind: "image", imageFile: "images/badge.png", transform: { x: R.badge.box[0], y: R.badge.box[1] } } });
    ops.push({ op: "addLayer", layer: { ...textLayer("badgelabel", { text: R.badge.label.text, size: R.badge.label.size, color: R.badge.label.color, pos: [R.badge.box[0] + 12, R.badge.box[1] + Math.round(R.badge.box[3] * 0.18)] }) } });
  }
  if (R.title.glyphs) {
    [...R.title.text].forEach((ch, i) => {
      ops.push({ op: "addLayer", layer: { ...textLayer(`t${i}`, { text: ch, size: R.title.size, pos: [R.title.glyphs.x, R.title.glyphs.y0 + i * R.title.glyphs.pitch], boxW: Math.round(R.title.size * 1.2) }, { shadow: { angle: 90, distance: 4, blur: 10, color: [0, 0, 0], opacity: 0.6 } }) } });
    });
  } else {
    ops.push({ op: "addLayer", layer: { ...textLayer("title", R.title, { shadow: { angle: 90, distance: 4, blur: 10, color: [0, 0, 0], opacity: 0.6 } }) } });
  }

  const spec = { stem: R.stem, W: R.W, H: R.H, raw: { file: basename(RAW), w: RAWW, h: RAWH }, fit, scrim: R.scrim, badge: R.badge, title: R.title, safeZone: R.safeZone, ratioBand: [0.9, 1.1] };
  writeFileSync(join(ROOT, R.stem, "ops.json"), JSON.stringify(ops, null, 2));
  writeFileSync(join(ROOT, R.stem, "spec.json"), JSON.stringify(spec, null, 2));
  console.log(`gen-ratios [${R.stem}]: ${R.W}x${R.H} fit s=${fit.s.toFixed(3)} off(${fit.x0},${fit.y0})`);
}
