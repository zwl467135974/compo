#!/usr/bin/env node
// longpage-ops.mjs — the T05 detail-long-page template generator
// usage: node longpage-ops.mjs <material-stem>  → ops.json + longpage-spec.json
// + text PNGs (agent-side rasterization, F11 workaround). Declares the full
// design (module bands, text regions) into longpage-spec.json — the
// instrument verifies the render against the declaration.
import { createCanvas } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync } from "node:fs";

const W = 790;
const MODULES = [
  { id: "hero", y: 0, h: 790, bg: "#f5f2ee" },
  { id: "specs", y: 790, h: 420, bg: "#16181c" },
  { id: "detail", y: 1210, h: 520, bg: "#f5f2ee" },
  { id: "info", y: 1730, h: 270, bg: "#16181c" },
];
const H = MODULES.reduce((s, m) => s + m.h, 0);

const CONFIG = {
  "headphones-yellow-bg": { headline: "静界·主动降噪", specs: ["40小时长续航", "Hi-Res 音质认证", "双馈主动降噪"], detail1: "双馈主动降噪，地铁通勤也能安静听歌", detail2: "包耳设计，久戴不夹头", bg: "#f5f2ee", dark: false, text: [28, 28, 30], light: [238, 238, 240], accent: [176, 42, 38] },
  "perfume-pink-bg":      { headline: "黑金限量款",     specs: ["东方木质调", "留香12小时", "黑金瓶身"],       detail1: "前调柑橘，中调玫瑰，尾调檀木",         detail2: "黑金瓶身，夜间出席首选",        bg: "#f5f2ee", dark: false, text: [28, 28, 30], light: [238, 238, 240], accent: [176, 42, 38] },
  "sneaker-red-bg":       { headline: "轻量缓震跑鞋",   specs: ["网面透气", "回弹大底", "轻量编织"],           detail1: "Flyknit 编织鞋面，包裹感强",           detail2: "气垫中底，落地回弹",            bg: "#f5f2ee", dark: false, text: [28, 28, 30], light: [238, 238, 240], accent: [176, 42, 38] },
  "sneaker-soft-bg":      { headline: "英伦麂皮",       specs: ["复古楦型", "软底舒适", "反绒皮面"],           detail1: "反绒皮鞋面，质感细腻",                 detail2: "固特异缝制，耐穿耐走",          bg: "#f5f2ee", dark: false, text: [28, 28, 30], light: [238, 238, 240], accent: [42, 98, 92] },
  "display-multi-object": { headline: "出行三件套",     specs: ["一盒收纳", "随行随用", "三件齐配"],           detail1: "收纳盒+鞋袋+洗护包，三件齐配",         detail2: "出行必备，一盒装下",            bg: "#f5f2ee", dark: false, text: [28, 28, 30], light: [238, 238, 240], accent: [42, 98, 92] },
};
const GUARANTEES = ["正品保障", "七天无理由", "运费险"];
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

const stem = process.argv[2];
const cfg = CONFIG[stem];
if (!cfg) { console.error(`no longpage config for "${stem}"`); process.exit(2); }
mkdirSync("images", { recursive: true });

const rasterize = (id, content, size, color, boxW, bold, align = "center") => {
  // wrap greedily at boxW (the live text spec wraps in the editor; the
  // agent-side rasterization must match or the ink overflows the slot)
  const probe = createCanvas(boxW, 10).getContext("2d");
  probe.font = `${bold ? "bold " : ""}${size}px ${FONT}`;
  const wrapLine = (line) => {
    const out = [];
    let cur = "";
    for (const ch of line) {
      if (probe.measureText(cur + ch).width > boxW && cur) { out.push(cur); cur = ch; }
      else cur += ch;
    }
    if (cur) out.push(cur);
    return out;
  };
  const lines = content.split("\n").flatMap(wrapLine);
  const h = Math.ceil(lines.length * size * 1.4) + 8;
  const cv = createCanvas(boxW, h);
  const x = cv.getContext("2d");
  x.fillStyle = `rgb(${color[0]},${color[1]},${color[2]})`;
  x.font = `${bold ? "bold " : ""}${size}px ${FONT}`;
  x.textAlign = align;
  x.textBaseline = "top";
  lines.forEach((line, li) => {
    const tx = align === "center" ? boxW / 2 : align === "right" ? boxW : 0;
    x.fillText(line, tx, li * size * 1.4 + 4);
  });
  const file = `images/text-${id}.png`;
  writeFileSync(file, cv.toBuffer("image/png"));
  return { file, w: boxW, h, lines: lines.length };
};

const textRegions = [];
const textOp = (id, content, size, color, boxW, x, y, bold = true, align = "center") => {
  const r = rasterize(id, content, size, color, boxW, bold, align);
  const lines = content.split("\n").length;
  textRegions.push({ id, box: [x, y, x + boxW, y + Math.ceil(lines * size * 1.4) + 8] });
  return { op: "addLayer", layer: {
    id, kind: "image", imageFile: r.file, transform: { x, y },
    text: { content, font: FONT, size, color, align, boxW, bold, lineHeight: 1.4, originX: x, originY: y },
  } };
};

const ops = [];
const spec = { width: W, height: H, modules: [], textRegions };

// module bands (except the hero, whose bg IS the base fill)
ops.push({ op: "importImage", as: "base-bg", fill: { width: W, height: H, background: MODULES[0].bg } });
ops.push({ op: "addLayer", layer: { id: "bg", kind: "image", imageFile: "images/base-bg.png" } });
for (const m of MODULES.slice(1)) {
  const as = `band-${m.id}`;
  ops.push({ op: "importImage", as, fill: { width: W, height: m.h, background: m.bg } });
  ops.push({ op: "addLayer", layer: { id: `band-${m.id}`, kind: "image", imageFile: `images/${as}.png`, transform: { x: 0, y: m.y } } });
  spec.modules.push({ id: m.id, y: m.y, h: m.h, bg: m.bg });
}
spec.modules.push({ id: "hero", y: 0, h: 790, bg: MODULES[0].bg });

// M1 hero: headline + product (T02 cutout, scaled 0.6, feet ≈ 730)
ops.push(textOp("headline", cfg.headline, 58, cfg.text, 700, 45, 36));
ops.push({ op: "addLayer", layer: { id: "subject", kind: "image", transform: { x: 148, y: 180, width: 494, height: 550 } }, imageSource: "input/subject.png" });

// M2 spec band: 3 rows, accent square + light text
cfg.specs.forEach((s, i) => {
  const y = 790 + 70 + i * 110;
  ops.push({ op: "importImage", as: `acc-${i}`, fill: { width: 10, height: 56, background: "#d6b26a" } });
  ops.push({ op: "addLayer", layer: { id: `accent-${i}`, kind: "image", imageFile: `images/acc-${i}.png`, transform: { x: 90, y: y + 6 } } });
  ops.push(textOp(`spec-${i}`, s, 44, cfg.light, 520, 130, y, true, "left"));
});

// M3 detail: close-up subject instance + paragraph
ops.push({ op: "addLayer", layer: { id: "subject-detail", kind: "image", transform: { x: 40, y: 1250, width: 330, height: 368 } }, imageSource: "input/subject.png" });
ops.push(textOp("detail-copy", `${cfg.detail1}\n${cfg.detail2}`, 32, cfg.text, 380, 410, 1330, false, "left"));

// M4 info strip: 3 guarantees in columns
GUARANTEES.forEach((g, i) => {
  ops.push(textOp(`guar-${i}`, g, 40, cfg.light, 220, 60 + i * 250, 1795, true, "center"));
});

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("longpage-spec.json", JSON.stringify(spec, null, 2));
console.log(`longpage ops for ${stem}: ${W}x${H}, 4 modules, ${textRegions.length} text regions`);
