#!/usr/bin/env node
// xhs.mjs — T06 acceptance: declared-spec verification of the 小红书
// vertical cover. usage: node xhs.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: xhs.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "xhs-spec.json"), "utf8"));
const T = SPEC.title, HL = SPEC.highlight, SUB = SPEC.subtitle, CH = SPEC.chip;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check(`dims 1080×1440`, del.width === 1080 && del.height === 1440, `${del.width}×${del.height}`);

// 2. fingerprint (face zone, mapped through the declared cover-crop)
{
  const f = SPEC.fit;
  const [rx, ry, rw, rh] = SPEC.fingerprints[0].raw;
  let dsum = 0, rsum = 0, n = 0;
  const rc = createCanvas(rw, rh); const rx2 = rc.getContext("2d");
  rx2.drawImage(raw, rx, ry, rw, rh, 0, 0, rw, rh);
  const rd = rx2.getImageData(0, 0, rw, rh).data;
  for (let yy = 0; yy < rh; yy += 4) for (let xx = 0; xx < rw; xx += 4) {
    const fx = f.x + Math.round((rx + xx) * f.scale), fy = f.y + Math.round((ry + yy) * f.scale);
    const di = (fy * del.width + fx) * 4;
    const ri = (yy * rw + xx) * 4;
    dsum += 0.299 * d[di] + 0.587 * d[di + 1] + 0.114 * d[di + 2];
    rsum += 0.299 * rd[ri] + 0.587 * rd[ri + 1] + 0.114 * rd[ri + 2];
    n++;
  }
  const ratio = dsum / n / (rsum / n);
  check(`fingerprint face (${SPEC.ratioBand.join("≤r≤")})`, ratio >= SPEC.ratioBand[0] && ratio <= SPEC.ratioBand[1], `ratio ${ratio.toFixed(2)}`);
}

// 3. title ink — DARK glyphs (the inverted polarity)
{
  const [wx, wy, ww, wh] = T.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    if (luma(get(xx, yy)) <= 90) ink++; n++;
  }
  check(`title dark ink ≥${T.darkMin * 100}%`, ink / n >= T.darkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 4. highlight strip
{
  const [wx, wy, ww, wh] = HL.box;
  let n = 0, amber = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (Math.abs(p[0] - HL.color[0]) <= 40 && Math.abs(p[1] - HL.color[1]) <= 40 && Math.abs(p[2] - HL.color[2]) <= 40) amber++;
  }
  check(`highlight ≥${HL.shareMin * 100}%`, amber / n >= HL.shareMin, `${((100 * amber) / n).toFixed(1)}%`);
}

// 5. subtitle gray ink
{
  const [wx, wy, ww, wh] = SUB.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    if (luma(get(xx, yy)) <= 130 && luma(get(xx, yy)) >= 40) ink++; n++;
  }
  check(`subtitle gray ≥${SUB.grayMin * 100}%`, ink / n >= SUB.grayMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 6. chips ×3: white share + dark label ink
SPEC.chips.forEach((c, i) => {
  const [wx, wy, ww, wh] = c.box;
  let n = 0, white = 0, dark = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] >= 210 && p[1] >= 210 && p[2] >= 210) white++;
    if (luma(p) <= 80) dark++;
  }
  check(`chip${i} white ≥${CH.shareMin * 100}%`, white / n >= CH.shareMin, `${((100 * white) / n).toFixed(1)}%`);
  check(`chip${i} label ≥${CH.inkMin * 100}%`, dark / n >= CH.inkMin, `${((100 * dark) / n).toFixed(1)}%`);
});

// 7. safe zone — geometry
{
  const mz = SPEC.safeZone;
  const rects = [
    ["title", T.pos[0], T.pos[1], T.boxW, Math.round(T.size * 1.3)],
    ["subtitle", SUB.pos[0], SUB.pos[1], SUB.boxW, Math.round(SUB.size * 1.3)],
    ...SPEC.chips.map((c, i) => [`chip${i}`, c.box[0], c.box[1], c.box[2], c.box[3]]),
  ];
  let bad = "";
  for (const [name, rx2, ry, rw2, rh2] of rects) {
    if (rx2 < mz || ry < mz || rx2 + rw2 > 1080 - mz || ry + rh2 > 1440 - mz) bad += ` ${name}`;
  }
  check(`safe zone ${mz}px`, bad === "", bad || "inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
