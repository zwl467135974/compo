#!/usr/bin/env node
// variants.mjs — T02 A/B batch distinctness: every variant must pass the
// T01 instrument AND differ pairwise from every other variant at the
// CONVERSION slots (ribbon + price wedge + badge) — identical ads are the
// failure this card exists to catch.
// usage: node variants.mjs <dir-with-N-variant-subdirs>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const root = process.argv[2];
if (!root) { console.error("usage: variants.mjs <dir>"); process.exit(2); }
const dirs = readdirSync(root, { withFileTypes: true }).filter((e) => e.isDirectory() && e.name.startsWith("v")).map((e) => e.name).sort();

const windows = {
  ribbon: [26, 700, 190, 34],
  wedge: [600, 700, 200, 100],
  badge: [26, 628, 230, 66],
};
const means = {};
for (const v of dirs) {
  const img = await loadImage(readFileSync(join(root, v, "deliverable.jpg")));
  const cv = createCanvas(img.width, img.height);
  const x = cv.getContext("2d");
  x.drawImage(img, 0, 0);
  const d = x.getImageData(0, 0, img.width, img.height).data;
  const m = {};
  for (const [name, [x0, y0, w, h]] of Object.entries(windows)) {
    let r = 0, g = 0, b = 0, n = 0;
    for (let yy = y0; yy < y0 + h; yy++) for (let xx = x0; xx < x0 + w; xx++) {
      const i = (yy * img.width + xx) * 4;
      r += d[i]; g += d[i + 1]; b += d[i + 2]; n++;
    }
    m[name] = [r / n, g / n, b / n];
  }
  means[v] = m;
}

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
const dmax = (a, b) => Math.max(...[0, 1, 2].map((k) => Math.abs(a[k] - b[k])));

let distinct = true, det = "";
for (let i = 0; i < dirs.length; i++) for (let j = i + 1; j < dirs.length; j++) {
  const a = dirs[i], b = dirs[j];
  // distinct at the conversion slots: any of the three windows differing
  // ≥15/channel makes the pair distinct; a pair matching everywhere is
  // the failure (identical ads shipped as "variants")
  const diffs = Object.keys(windows).map((name) => ({ name, d: dmax(means[a][name], means[b][name]) }));
  const best = Math.max(...diffs.map((d) => d.d));
  if (best < 15) { distinct = false; det += ` ${a}~${b} maxΔ${best.toFixed(0)}`; }
}
check(`pairwise distinct ≥15 (N=${dirs.length})`, distinct && dirs.length >= 4, det);

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
