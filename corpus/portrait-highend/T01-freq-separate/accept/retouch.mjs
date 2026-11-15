#!/usr/bin/env node
// retouch.mjs — T01 acceptance: the frequency-separation retouch
// judged at the texture-preservation standard — the numeric texture
// clause (gradient-energy ratio per skin window), the even-out clause
// (32px block-mean spread drop), the locality clause, the band sanity.
// usage: node retouch.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: retouch.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "retouch-spec.json"), "utf8"));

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

// the gradient energy: mean |luma(x)-luma(x+1)| horizontal steps in the window
const gradEnergy = (arr, [wx, wy, ww, wh]) => {
  let s = 0, n = 0;
  for (let y = wy; y < wy + wh; y++) for (let x = wx; x < wx + ww - 1; x++) {
    s += Math.abs(L(arr, x, y) - L(arr, x + 1, y)); n++;
  }
  return s / n;
};
// the block-mean spread: 32px blocks' means, max-min
const blockSpread = (arr, [wx, wy, ww, wh], B) => {
  const means = [];
  for (let by = wy; by + B <= wy + wh; by += B) for (let bx = wx; bx + B <= wx + ww; bx += B) {
    let s = 0, n = 0;
    for (let y = by; y < by + B; y += 2) for (let x = bx; x < bx + B; x += 2) { s += L(arr, x, y); n++; }
    means.push(s / n);
  }
  return Math.max(...means) - Math.min(...means);
};

// 2. texture preserved — gradient-energy ratio per skin window
for (const [i, w] of SPEC.skinWindows.entries()) {
  const gRaw = gradEnergy(raw, w), gDel = gradEnergy(del, w);
  const ratio = gDel / gRaw;
  check(`texture ${i + 1} ratio ∈ [${SPEC.textureRatio.join(",")}]`, ratio >= SPEC.textureRatio[0] && ratio <= SPEC.textureRatio[1], `ratio ${ratio.toFixed(3)} (raw ${gRaw.toFixed(2)} → ${gDel.toFixed(2)})`);
}

// 3. tonal even-out — block-mean spread ≤ 0.75× raw
for (const [i, w] of SPEC.skinWindows.entries()) {
  const sRaw = blockSpread(raw, w, SPEC.block), sDel = blockSpread(del, w, SPEC.block);
  check(`even-out ${i + 1} spread ≤${SPEC.evenOut}×`, sDel <= sRaw * SPEC.evenOut, `spread ${sRaw.toFixed(1)} → ${sDel.toFixed(1)} (${(sDel / sRaw).toFixed(2)}×)`);
}

// 4. locality — |Δluma| mean ≤3 per locality window
for (const [i, w] of SPEC.localityWindows.entries()) {
  let s = 0, n = 0;
  for (let y = w[1]; y < w[1] + w[3]; y += 2) for (let x = w[0]; x < w[0] + w[2]; x += 2) {
    s += Math.abs(L(del, x, y) - L(raw, x, y)); n++;
  }
  const mean = s / n;
  check(`locality ${i + 1} |Δluma|≤${SPEC.localityMax}`, mean <= SPEC.localityMax, `mean ${mean.toFixed(2)}`);
}

// 5. band sanity — the skin window's mean luma within ±6 of the raw's
for (const [i, w] of SPEC.skinWindows.entries()) {
  let sD = 0, sR = 0, n = 0;
  for (let y = w[1]; y < w[1] + w[3]; y += 2) for (let x = w[0]; x < w[0] + w[2]; x += 2) { sD += L(del, x, y); sR += L(raw, x, y); n++; }
  const shift = Math.abs(sD / n - sR / n);
  check(`band ${i + 1} |Δmean|≤${SPEC.bandMax}`, shift <= SPEC.bandMax, `shift ${shift.toFixed(2)}`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
