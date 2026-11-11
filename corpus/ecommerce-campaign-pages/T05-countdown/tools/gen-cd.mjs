#!/usr/bin/env node
// gen-cd.mjs — the T05 countdown-module generator, styled after the REAL
// 618 poster source (zpsd3685.psd's vocabulary: giant digit with white
// extrusion layers, vertical sheared 倒计时 lockup, sparkles, orbit,
// green gradient + grid field).
// usage: node gen-cd.mjs [variant]  (variant = digit 5 + purple theme)
// Declares cd-spec.json — the instrument verifies render == declaration.
// Type is code-drawn (the settled creation rule); the engine composites.
import { createCanvas } from "@napi-rs/canvas";
import { writeFileSync, mkdirSync } from "node:fs";

const variant = process.argv[2] === "variant";
const W = 750, H = 300;
mkdirSync("images", { recursive: true });
const FONT = '"Microsoft YaHei", system-ui, sans-serif';

const PANEL = variant
  ? { top: [186, 140, 232], bot: [150, 96, 208] }
  : { top: [126, 230, 63], bot: [95, 206, 42] };
const INK = [24, 24, 24];
const EXTRUDE = [255, 255, 255];
const GRID = { pitch: 36, alpha: 0.18 };
const DIGIT = variant ? "5" : "3";
const DIGIT_BOX = [392, 52, 258, 200];   // the giant digit slot
const LABELS = variant ? "DAY" : "DAY";
const LOCKUP_X = 148;                     // the vertical 倒计时 lockup center
const LOCKUP_BOXES = [
  [LOCKUP_X - 42, 62, 84, 62],
  [LOCKUP_X - 42, 132, 84, 62],
  [LOCKUP_X - 42, 202, 84, 62],
];
const SPARKLES = [[368, 46], [688, 96], [96, 44]];
const DATE_STRIP = [492, 246, 236, 36];

const spec = {
  rung: variant ? "variant" : "standard",
  canvas: { W, H },
  panel: PANEL,
  grid: GRID,
  digit: { text: DIGIT, box: DIGIT_BOX, ink: INK, extrude: EXTRUDE, rim: 12 },
  lockup: { boxes: LOCKUP_BOXES, ink: INK },
  day: { box: [628, 208, 74, 34], ink: INK },
  sparkles: SPARKLES,
  date: { box: DATE_STRIP, text: "06.18 开抢" },
};

const rgb = (c) => `rgb(${c[0]},${c[1]},${c[2]})`;
const rgba = (c, a) => `rgba(${c[0]},${c[1]},${c[2]},${a})`;

// ── panel base: gradient + grid texture (rasterized; the engine composites) ──
const panel = () => {
  const cv = createCanvas(W, H), x = cv.getContext("2d");
  const g = x.createLinearGradient(0, 0, 0, H);
  g.addColorStop(0, rgb(PANEL.top));
  g.addColorStop(1, rgb(PANEL.bot));
  x.fillStyle = g;
  x.fillRect(0, 0, W, H);
  x.strokeStyle = rgba([255, 255, 255], GRID.alpha);
  x.lineWidth = 1;
  for (let gx = GRID.pitch; gx < W; gx += GRID.pitch) { x.beginPath(); x.moveTo(gx + 0.5, 0); x.lineTo(gx + 0.5, H); x.stroke(); }
  for (let gy = GRID.pitch; gy < H; gy += GRID.pitch) { x.beginPath(); x.moveTo(0, gy + 0.5); x.lineTo(W, gy + 0.5); x.stroke(); }
  // the orbit ellipse (thin dark line crossing behind the digit)
  x.strokeStyle = rgba(INK, 0.85);
  x.lineWidth = 2;
  x.beginPath();
  x.ellipse(320, 178, 300, 74, -0.16, 0, Math.PI * 2);
  x.stroke();
  return cv.toBuffer("image/png");
};

// giant digit with DOUBLE white extrusion (the reference's 3D depth:
// two white glyph copies offset down-right, black on top)
const digitAsset = () => {
  const pad = 26;
  const cv = createCanvas(DIGIT_BOX[2] + pad * 2, DIGIT_BOX[3] + pad * 2), x = cv.getContext("2d");
  x.font = `900 ${DIGIT_BOX[3] + 20}px ${FONT}`;
  x.textAlign = "center";
  x.textBaseline = "middle";
  const cx = DIGIT_BOX[2] / 2 + pad, cy = DIGIT_BOX[3] / 2 + pad;
  x.fillStyle = rgb(EXTRUDE);
  x.fillText(DIGIT, cx + 12, cy + 12);
  x.fillText(DIGIT, cx + 6, cy + 6);
  x.fillStyle = rgb(INK);
  x.fillText(DIGIT, cx, cy);
  return { buf: cv.toBuffer("image/png"), aw: DIGIT_BOX[2] + pad * 2, ah: DIGIT_BOX[3] + pad * 2, pad };
};

// vertical sheared 倒计时 lockup (each glyph sheared, white extrusion)
const lockupAsset = () => {
  const glyphs = ["倒", "计", "时"];
  const out = [];
  glyphs.forEach((ch, i) => {
    const cv = createCanvas(96, 84), x = cv.getContext("2d");
    x.font = `900 56px ${FONT}`;
    x.textAlign = "center";
    x.textBaseline = "middle";
    x.translate(48, 42);
    x.transform(1, 0.14, -0.22, 1, 0, 0); // the reference's italic shear
    x.fillStyle = rgb(EXTRUDE);
    x.fillText(ch, 3, 3);
    x.fillStyle = rgb(INK);
    x.fillText(ch, 0, 0);
    out.push(cv.toBuffer("image/png"));
  });
  return out;
};

const dayAsset = () => {
  const cv = createCanvas(84, 40), x = cv.getContext("2d");
  x.font = `900 26px ${FONT}`;
  x.textAlign = "center"; x.textBaseline = "middle";
  x.fillStyle = rgb(EXTRUDE);
  x.fillText(LABELS, 44, 22);
  x.fillStyle = rgb(INK);
  x.fillText(LABELS, 42, 20);
  return cv.toBuffer("image/png");
};

// four-point sparkle (concave star, the reference's mark)
const sparkleAsset = () => {
  const cv = createCanvas(44, 44), x = cv.getContext("2d");
  const c = 22, R = 20, r = 5;
  x.beginPath();
  x.moveTo(c, c - R);
  x.quadraticCurveTo(c + r * 0.4, c - r * 0.4, c + R, c);
  x.quadraticCurveTo(c + r * 0.4, c + r * 0.4, c, c + R);
  x.quadraticCurveTo(c - r * 0.4, c + r * 0.4, c - R, c);
  x.quadraticCurveTo(c - r * 0.4, c - r * 0.4, c, c - R);
  x.closePath();
  x.fillStyle = rgb(INK);
  x.fill();
  return cv.toBuffer("image/png");
};

const dateAsset = () => {
  const cv = createCanvas(DATE_STRIP[2], DATE_STRIP[3]), x = cv.getContext("2d");
  x.font = `900 30px ${FONT}`;
  x.textBaseline = "middle";
  x.fillStyle = rgb(EXTRUDE);
  x.fillText(spec.date.text, 4, DATE_STRIP[3] / 2 + 2);
  x.fillStyle = rgb(INK);
  x.fillText(spec.date.text, 2, DATE_STRIP[3] / 2);
  return cv.toBuffer("image/png");
};

const assets = {
  "cd-panel.png": panel(),
  "cd-digit.png": null,
  "cd-day.png": dayAsset(),
  "cd-spark.png": sparkleAsset(),
  "cd-date.png": dateAsset(),
};
const digit = digitAsset();
assets["cd-digit.png"] = digit.buf;
for (const [i, buf] of lockupAsset().entries()) assets[`cd-lock-${i}.png`] = buf;
for (const [name, buf] of Object.entries(assets)) writeFileSync("images/" + name, buf);

const hex = (c) => "#" + c.map((v) => v.toString(16).padStart(2, "0")).join("");
const ops = [
  // the ops vocabulary wants HEX fills (the T02 run-1 lesson — recorded
  // in its RECORDS as a recurring skill miss, hit again here)
  { op: "importImage", as: "panel-bg", fill: { width: W, height: H, background: hex(PANEL.top) } },
  { op: "addLayer", layer: { id: "panel", kind: "image", imageFile: "images/cd-panel.png", transform: { x: 0, y: 0, width: W, height: H } } },
  { op: "addLayer", layer: { id: "digit", kind: "image", imageFile: "images/cd-digit.png", transform: { x: DIGIT_BOX[0] - digit.pad, y: DIGIT_BOX[1] - digit.pad, width: digit.aw, height: digit.ah } } },
];
LOCKUP_BOXES.forEach((b, i) => {
  ops.push({ op: "addLayer", layer: { id: `lock-${i}`, kind: "image", imageFile: `images/cd-lock-${i}.png`, transform: { x: b[0] - 6, y: b[1] - 10, width: 96, height: 84 } } });
});
SPARKLES.forEach(([sx, sy], i) => {
  ops.push({ op: "addLayer", layer: { id: `spark-${i}`, kind: "image", imageFile: "images/cd-spark.png", transform: { x: sx - 22, y: sy - 22, width: 44, height: 44 } } });
});
ops.push({ op: "addLayer", layer: { id: "day", kind: "image", imageFile: "images/cd-day.png", transform: { x: spec.day.box[0] - 5, y: spec.day.box[1] - 3, width: 84, height: 40 } } });
ops.push({ op: "addLayer", layer: { id: "date", kind: "image", imageFile: "images/cd-date.png", transform: { x: DATE_STRIP[0], y: DATE_STRIP[1], width: DATE_STRIP[2], height: DATE_STRIP[3] } } });

writeFileSync("ops.json", JSON.stringify(ops, null, 2));
writeFileSync("cd-spec.json", JSON.stringify(spec, null, 2));
console.log(`gen-cd [${spec.rung}]: assets + ops.json + cd-spec.json written`);
