#!/usr/bin/env node
// gen-page.mjs — the T06 full-page assembly generator (the sidecar-spec
// pattern): the five closed modules' ARCHIVED deliverables butt-join
// 1:1 under a declared nav. page-spec.json declares order + band
// boundaries + fingerprint windows; the instrument pins the order by
// pixels. Bases rasterized (nav), bands composited via engine ops.
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync, readFileSync, copyFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const W = 60;
void W;
const PAGE_W = 750, NAV_H = 60;
mkdirSync("images", { recursive: true });
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

const DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "..");
const MODULES = [
  { id: "kv", rel: "T01-kv/runs/2026-11-09-headphones-yellow-bg/deliverable.jpg", h: 600 },
  { id: "countdown", rel: "T05-countdown/runs/2026-11-11-standard/deliverable.png", h: 300 },
  { id: "coupons", rel: "T02-couponstrip/runs/2026-11-11-draw/deliverable.png", h: 240 },
  { id: "grid", rel: "T03-categorygrid/runs/2026-11-11-compose/deliverable.png", h: 390 },
  { id: "floor", rel: "T04-productfloor/runs/2026-11-11-standard/deliverable.png", h: 544 },
];
for (const m of MODULES) m.file = join(DIR, m.rel);
const NAV_FILL = [255, 255, 255];
const NAV_INK = [30, 30, 30];

const pageH = NAV_H + MODULES.reduce((s, m) => s + m.h, 0);

// fingerprint windows per band: three (x,y,w,h) windows in the MODULE's
// own coordinates, chosen away from text edges (flat-ish areas of each
// module: KV bg band, countdown panel, coupon field, grid tile gap, floor field)
const WINDOWS = {
  kv: [[20, 20, 120, 60], [600, 40, 100, 80], [300, 520, 150, 60]],
  countdown: [[8, 260, 90, 30], [640, 8, 90, 40], [300, 120, 60, 60]],
  coupons: [[8, 8, 90, 30], [640, 200, 90, 30], [360, 100, 60, 50]],
  grid: [[130, 190, 70, 20], [420, 380, 70, 8], [620, 8, 60, 20]],
  floor: [[6, 6, 60, 16], [620, 6, 60, 16], [200, 228, 60, 8]],
};

const spec = {
  canvas: { W: PAGE_W, H: pageH },
  nav: { h: NAV_H, fill: NAV_FILL, ink: NAV_INK, title: { box: [16, 12, 220, 36], text: "618年中大促" }, items: [{ box: [520, 20, 60, 20], text: "首页" }, { box: [610, 20, 60, 20], text: "秒杀" }, { box: [690, 20, 48, 20], text: "直播" }] },
  bands: [],
};

const navAsset = () => {
  const cv = createCanvas(PAGE_W, NAV_H), x = cv.getContext("2d");
  x.fillStyle = "#ffffff";
  x.fillRect(0, 0, PAGE_W, NAV_H);
  x.font = `900 26px ${FONT}`;
  x.textBaseline = "middle";
  x.fillStyle = "#c41414";
  x.fillText(spec.nav.title.text, 16, NAV_H / 2 + 1);
  x.font = `bold 16px ${FONT}`;
  x.fillStyle = "#333333";
  for (const it of spec.nav.items) x.fillText(it.text, it.box[0], it.box[1] + 10);
  return cv.toBuffer("image/png");
};

const ops = [
  // a white page-floor under everything: any 1px seam gap would show
  // this, not black (the fill+layer pattern from T02's run-1 lesson)
  { op: "importImage", as: "page-floor", fill: { width: PAGE_W, height: pageH, background: "#ffffff" } },
  { op: "addLayer", layer: { id: "floor", kind: "image", imageFile: "images/page-floor.png", transform: { x: 0, y: 0, width: PAGE_W, height: pageH } } },
  { op: "addLayer", layer: { id: "nav", kind: "image", imageFile: "images/page-nav.png", transform: { x: 0, y: 0, width: PAGE_W, height: NAV_H } } },
];
writeFileSync("images/page-nav.png", navAsset());

let y = NAV_H;
for (const [i, m] of MODULES.entries()) {
  const img = await loadImage(readFileSync(m.file));
  if (img.width !== PAGE_W || img.height !== m.h) throw new Error(`module ${m.id} is ${img.width}x${img.height}, declared ${PAGE_W}x${m.h}`);
  copyFileSync(m.file, `images/band-${i}.png`);
  ops.push({ op: "addLayer", layer: { id: `band-${i}`, kind: "image", imageFile: `images/band-${i}.png`, transform: { x: 0, y, width: PAGE_W, height: m.h } } });
  spec.bands.push({ module: m.id, src: m.rel, at: y, h: m.h, windows: WINDOWS[m.id] });
  y += m.h;
}

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("page-spec.json", JSON.stringify(spec, null, 2));
console.log(`gen-page: ${MODULES.length} bands, page ${PAGE_W}x${pageH}, ops + page-spec.json written`);
