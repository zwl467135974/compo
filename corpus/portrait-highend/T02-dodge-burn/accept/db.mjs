#!/usr/bin/env node
// db.mjs — T02 acceptance: the dodge&burn sculpt measured against the
// raw — the dodge/burn deltas per declared window, the neutral
// stillness, the texture survival (gradient-energy ratio, lossless).
// usage: node db.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: db.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "db-spec.json"), "utf8"));

const load = async (f) => {
  const img = await loadImage(readFileSync(f));
  const cv = createCanvas(img.width, img.height); const x = cv.getContext("2d");
  x.drawImage(img, 0, 0);
  return { w: img.width, h: img.height, d: x.getImageData(0, 0, img.width, img.height).data };
};
const del = await load(join(dir, "deliverable.png"));
const raw = await load(join(dir, "images", SPEC.raw.file));
const L = (arr, x, y) => { const i = (y * arr.w + x) * 4; return 0.299 * arr.d[i] + 0.587 * arr.d[i + 1] + 0.114 * arr.d[i + 2]; };

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims ${del.w}×${del.h}`, del.w === SPEC.raw.w && del.h === SPEC.raw.h, `${del.w}×${del.h}`);

const gradEnergy = (arr, [wx, wy, ww, wh]) => {
  let s = 0, n = 0;
  for (let y = wy; y < wy + wh; y++) for (let x = wx; x < wx + ww - 1; x++) s += Math.abs(L(arr, x, y) - L(arr, x + 1, y));
  return s / (n = (ww - 1) * wh);
};
const meanLuma = (arr, [wx, wy, ww, wh]) => {
  let s = 0, n = 0;
  for (let y = wy; y < wy + wh; y++) for (let x = wx; x < wx + ww; x++) { s += L(arr, x, y); n++; }
  return s / n;
};

for (const [i, w] of SPEC.dodgeWindows.entries()) {
  const d = meanLuma(del, w) - meanLuma(raw, w);
  check(`dodge ${i + 1} dLuma ∈ [+10,+45]`, d >= SPEC.dodgeMin && d <= SPEC.dodgeMax, `${d >= 0 ? "+" : ""}${d.toFixed(1)}`);
}
for (const [i, w] of SPEC.burnWindows.entries()) {
  const d = meanLuma(del, w) - meanLuma(raw, w);
  check(`burn ${i + 1} dLuma ∈ [-45,-10]`, d <= SPEC.burnMax && d >= SPEC.burnMin, `${d.toFixed(1)}`);
}
for (const [i, w] of SPEC.neutralWindows.entries()) {
  const d = Math.abs(meanLuma(del, w) - meanLuma(raw, w));
  check(`neutral ${i + 1} |Δluma|≤${SPEC.neutralMax}`, d <= SPEC.neutralMax, `${d.toFixed(2)}`);
}
const bands = [...SPEC.dodgeWindows.map(w => [w, SPEC.textureRatio]), ...SPEC.burnWindows.map(w => [w, SPEC.burnTextureRatio])];
for (const [i, [w, band]] of bands.entries()) {
  const r = gradEnergy(del, w) / gradEnergy(raw, w);
  check(`texture ${i + 1} ratio ∈ [${band.join(",")}]`, r >= band[0] && r <= band[1], `ratio ${r.toFixed(3)}`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
