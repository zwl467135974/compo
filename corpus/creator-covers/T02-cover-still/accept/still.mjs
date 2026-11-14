#!/usr/bin/env node
// still.mjs — T02 acceptance: declared-spec verification of the 全幅剧照
// cover. usage: node still.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: still.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "still-spec.json"), "utf8"));
const N = SPEC.numeral, T = SPEC.title, S = SPEC.subtitle;

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const cv = createCanvas(del.width, del.height);
const x = cv.getContext("2d");
x.drawImage(del, 0, 0);
const d = x.getImageData(0, 0, del.width, del.height).data;
const get = (xx, yy) => { const i = (yy * del.width + xx) * 4; return [d[i], d[i + 1], d[i + 2]]; };
const luma = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

// the raw, loaded once; mapped sampling helper (final fy → raw fy+cropY0)
const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
const rc = createCanvas(raw.width, raw.height);
const rx = rc.getContext("2d");
rx.drawImage(raw, 0, 0);
const rd = rx.getImageData(0, 0, raw.width, raw.height).data;
const rget = (xx, yy) => { const i = (yy * raw.width + xx) * 4; return [rd[i], rd[i + 1], rd[i + 2]]; };
const rgetL = (xx, yy) => luma(rget(xx, yy + SPEC.raw.cropY0));

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });

// 1. dims
check(`dims 1920×1080`, del.width === 1920 && del.height === 1080, `${del.width}×${del.height}`);

// 2. full-bleed fingerprints under the declared exposure band
for (const fp of SPEC.fingerprints) {
  const [fx, fy, fw, fh] = fp.fin;
  let dsum = 0, rsum = 0, n = 0;
  for (let yy = fy; yy < fy + fh; yy += 4) for (let xx = fx; xx < fx + fw; xx += 4) {
    dsum += luma(get(xx, yy)); rsum += rgetL(xx, yy); n++;
  }
  const ratio = dsum / n / (rsum / n);
  const ok = ratio >= SPEC.exposureBand[0] && ratio <= SPEC.exposureBand[1];
  check(`fingerprint ${fp.name} (${SPEC.exposureBand.join("≤r≤")})`, ok, `ratio ${ratio.toFixed(2)} (del ${(dsum / n).toFixed(0)} / raw ${(rsum / n).toFixed(0)})`);
}

// 3-4. numeral presence + translucency
{
  const [wx, wy, ww, wh] = N.window;
  let n = 0, lift = 0, hot = 0;
  for (let yy = wy; yy < wy + wh; yy += 2) for (let xx = wx; xx < wx + ww; xx += 2) {
    const dl = luma(get(xx, yy)), rl = rgetL(xx, yy);
    n++;
    if (dl - rl >= N.liftMin) lift++;
    if (dl >= 235) hot++;
  }
  check(`numeral presence ≥${N.inkMin * 100}%`, lift / n >= N.inkMin, `${((100 * lift) / n).toFixed(1)}%`);
  check(`numeral translucency (≥235 <${N.hotMax * 100}%)`, hot / n < N.hotMax, `${((100 * hot) / n).toFixed(1)}%`);
}

// 5. title ink
{
  const [wx, wy, ww, wh] = T.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] > 210 && p[1] > 210 && p[2] > 210) ink++;
  }
  check(`title ink ≥${T.inkMin * 100}%`, ink / n >= T.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 6. subtitle ink
{
  const [wx, wy, ww, wh] = S.window;
  let n = 0, ink = 0;
  for (let yy = wy; yy < wy + wh; yy++) for (let xx = wx; xx < wx + ww; xx++) {
    const p = get(xx, yy); n++;
    if (p[0] > 200 && p[1] > 200 && p[2] > 200) ink++;
  }
  check(`subtitle ink ≥${S.inkMin * 100}%`, ink / n >= S.inkMin, `${((100 * ink) / n).toFixed(1)}%`);
}

// 7. safe zone — GEOMETRY on a full-bleed design: the photo's own sky can
// bright-hit a pixel scan, so the clause verifies the declared text boxes
// all sit ≥80px inside the canvas (the honest instrument here)
{
  const mz = SPEC.safeZone;
  const boxes = [
    ["numeral", N.pos ?? N.window.slice(0, 2), null],
  ];
  void boxes;
  const rects = [
    ["numeral", N.pos[0], N.pos[1], N.size, Math.round(N.size * 1.3)],
    ["title", T.pos[0], T.pos[1], T.boxW, Math.round(T.size * 1.3)],
    ["subtitle", S.pos[0], S.pos[1], Math.round(S.size * (S.text.length + 1) * 1.2), Math.round(S.size * 1.3)],
  ];
  let bad = "";
  for (const [name, rx, ry, rw, rh] of rects) {
    if (rx < mz || ry < mz || rx + rw > 1920 - mz || ry + rh > 1080 - mz) bad += ` ${name}@(${rx},${ry},${rw},${rh})`;
  }
  check(`safe zone ${mz}px (declared text boxes inside)`, bad === "", bad || "all inside");
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
