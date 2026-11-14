#!/usr/bin/env node
// kgeo.mjs — T03 acceptance: declared-spec verification of the 知识区
// cover. usage: node kgeo.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: kgeo.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "kgeo-spec.json"), "utf8"));
const B = SPEC.badge, T = SPEC.title, S = SPEC.subtitle, SC = SPEC.scrim;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
const rc = createCanvas(raw.width, raw.height);
const rx = rc.getContext("2d");
rx.drawImage(raw, 0, 0);
const rd = rx.getImageData(0, 0, raw.width, raw.height).data;
const rgetL = (xx, yy) => { const i = ((yy + SPEC.raw.cropY0) * raw.width + xx) * 4; return 0.299 * rd[i] + 0.587 * rd[i + 1] + 0.114 * rd[i + 2]; };

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check(`dims 1920×1080`, del.width === 1920 && del.height === 1080, `${del.width}×${del.height}`);

// 2. full-bleed fingerprints (no adjustment declared)
for (const fp of SPEC.fingerprints) {
  const [fx, fy, fw, fh] = fp.fin;
  let dsum = 0, rsum = 0, n = 0;
  for (let yy = fy; yy < fy + fh; yy += 4) for (let xx = fx; xx < fx + fw; xx += 4) {
    dsum += luma(get(xx, yy)); rsum += rgetL(xx, yy); n++;
  }
  const ratio = dsum / n / (rsum / n);
  check(`fingerprint ${fp.name} (${SPEC.ratioBand.join("≤r≤")})`, ratio >= SPEC.ratioBand[0] && ratio <= SPEC.ratioBand[1], `ratio ${ratio.toFixed(2)}`);
}

// 3. scrim darkens the deep-scrim zone vs the raw
{
  const [wx, wy, ww, wh] = SC.checkWindow;
  let dsum = 0, rsum = 0, n = 0;
  for (let yy = wy; yy < wy + wh; yy += 4) for (let xx = wx; xx < wx + ww; xx += 4) {
    dsum += luma(get(xx, yy)); rsum += rgetL(xx, yy); n++;
  }
  const delta = rsum / n - dsum / n;
  check(`scrim ≥${SC.minDelta} luma under raw`, delta >= SC.minDelta, `delta ${delta.toFixed(1)}`);
}

// 4. title ink / 5. subtitle ink
const inkAt = ([wx, wy, ww, wh], thr) => {
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] > thr && p[1] > thr && p[2] > thr) ink++;
  }
  return ink / n;
};
check(`title ink ≥${T.inkMin * 100}%`, inkAt(T.window, 210) >= T.inkMin, `${(inkAt(T.window, 210) * 100).toFixed(1)}%`);
check(`subtitle ink ≥${S.inkMin * 100}%`, inkAt(S.window, 200) >= S.inkMin, `${(inkAt(S.window, 200) * 100).toFixed(1)}%`);

// 6. badge: amber share + dark label ink
{
  const [wx, wy, ww, wh] = B.window;
  let n = 0, amber = 0, dark = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (Math.abs(p[0] - B.color[0]) <= 40 && Math.abs(p[1] - B.color[1]) <= 40 && Math.abs(p[2] - B.color[2]) <= 40) amber++;
    if (luma(p) <= 70) dark++;
  }
  check(`badge amber ≥${B.shareMin * 100}%`, amber / n >= B.shareMin, `${((100 * amber) / n).toFixed(1)}%`);
  check(`badge label ink ≥${B.label.inkMin * 100}%`, dark / n >= B.label.inkMin, `${((100 * dark) / n).toFixed(1)}%`);
}

// 7. safe zone — geometry (the T02 lesson: full-bleed photo owns the margins)
{
  const mz = SPEC.safeZone;
  const rects = [
    ["badge", B.box[0], B.box[1], B.box[2], B.box[3]],
    ["title", T.pos[0], T.pos[1], T.boxW, Math.round(T.size * 1.3)],
    ["subtitle", S.pos[0], S.pos[1], Math.round(S.size * (S.text.length + 1) * 1.2), Math.round(S.size * 1.3)],
  ];
  let bad = "";
  for (const [name, rx2, ry, rw, rh] of rects) {
    if (rx2 < mz || ry < mz || rx2 + rw > 1920 - mz || ry + rh > 1080 - mz) bad += ` ${name}`;
  }
  check(`safe zone ${mz}px (declared boxes inside)`, bad === "", bad || "all inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
