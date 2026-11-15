#!/usr/bin/env node
// atmo.mjs — T01 acceptance: the atmosphere judged as declared bands.
// usage: node atmo.mjs <project-dir>
import { createCanvas, loadImage } from "@napi-rs/canvas";
import { readFileSync } from "node:fs";
import { join } from "node:path";

const dir = process.argv[2];
if (!dir) { console.error("usage: atmo.mjs <project-dir>"); process.exit(2); }
const SPEC = JSON.parse(readFileSync(join(dir, "atmo-spec.json"), "utf8"));
const lumaOf = (p) => 0.299 * p[0] + 0.587 * p[1] + 0.114 * p[2];

const del = await loadImage(readFileSync(join(dir, "deliverable.jpg")));
const raw = await loadImage(readFileSync(join(dir, "images", SPEC.raw.file)));
const grab = async (img) => { const c = createCanvas(img.width, img.height); const x = c.getContext("2d"); x.drawImage(img, 0, 0); return { d: x.getImageData(0, 0, img.width, img.height).data, w: img.width }; };
const D = await grab(del), R = await grab(raw);
const get = (D, xx, yy) => { const i = (yy * D.w + xx) * 4; return [D.d[i], D.d[i + 1], D.d[i + 2]]; };

// zone stats: mean luma, mean R-B, and the high-frequency energy
const stats = (D, [zx, zy, zw, zh]) => {
  let lsum = 0, rbsum = 0, energy = 0, n = 0;
  const w = D.w, h = Math.round(D.d.length / 4 / w);
  const lum = new Float32Array(w * h);
  for (let i = 0, p = 0; i < D.d.length; i += 4, p++) lum[p] = 0.299 * D.d[i] + 0.587 * D.d[i + 1] + 0.114 * D.d[i + 2];
  for (let yy = zy; yy < Math.min(zy + zh, h - 1); yy += 2) for (let xx = zx; xx < Math.min(zx + zw, w - 1); xx += 2) {
    const p = get(D, xx, yy); n++;
    lsum += lum[yy * w + xx];
    rbsum += p[0] - p[2];
    let acc = 0;
    for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) acc += lum[(yy + dy) * w + xx + dx];
    energy += Math.abs(lum[yy * w + xx] - acc / 9);
  }
  return { luma: lsum / n, rb: rbsum / n, energy: energy / n, n };
};

const checks = [];
const check = (name, ok, detail) => checks.push({ name, ok, detail });
check(`dims ${SPEC.canvas.W}×${SPEC.canvas.H}`, del.width === SPEC.canvas.W && del.height === SPEC.canvas.H, `${del.width}×${del.height}`);

// 2. warmth — the FACADE (the sunlit surfaces) carries the golden-hour
// warmth; the SKY stays cool (a blue sky's R-B barely moves under
// temperature — measured Δ1.4; the golden-hour sky often stays blue)
{
  const a = stats(D, SPEC.facadeWindows[0]), b = stats(R, SPEC.facadeWindows[0]);
  const d = a.rb - b.rb;
  check(`facade warmth ≥+${SPEC.bands.warmthMin}`, d >= SPEC.bands.warmthMin, `ΔR-B ${d.toFixed(1)}`);
  const sky = stats(D, SPEC.skyWindow), skyRaw = stats(R, SPEC.skyWindow);
  const skyD = sky.rb - skyRaw.rb;
  check(`sky stays cool |ΔR-B| ≤20`, Math.abs(skyD) <= 20, `ΔR-B ${skyD.toFixed(1)}`);
}

// 3. volumetric shaft — the declared window brightens vs the raw
{
  const a = stats(D, SPEC.shaftWindow), b = stats(R, SPEC.shaftWindow);
  const d = a.luma - b.luma;
  check(`volumetric shaft ≥+${SPEC.bands.shaftMin}`, d >= SPEC.bands.shaftMin, `Δluma ${d.toFixed(1)}`);
}

// 4. facade texture ×2 — ≥0.85× the raw's (atmosphere ≠ blur)
for (const [i, win] of SPEC.facadeWindows.entries()) {
  const a = stats(D, win), b = stats(R, win);
  const ratio = a.energy / b.energy;
  check(`facade ${i + 1} texture ≥${SPEC.bands.textureMin}×`, ratio >= SPEC.bands.textureMin, `ratio ${ratio.toFixed(2)}`);
}

// 5. mist — the mist window's energy ≤ raw ×0.92 (the air softened)
{
  const a = stats(D, SPEC.mistWindow), b = stats(R, SPEC.mistWindow);
  const ratio = a.energy / b.energy;
  check(`mist softens ≤${SPEC.bands.mistMax}×`, ratio <= SPEC.bands.mistMax, `ratio ${ratio.toFixed(2)}`);
}

// 6. register — the mean luma band (the dusk darkening, not crushed)
{
  const win = [0, 0, SPEC.canvas.W, SPEC.canvas.H];
  const a = stats(D, win), b = stats(R, win);
  const d = a.luma - b.luma;
  check(`register luma ${SPEC.bands.lumaBand.join("..")} (volumetric-aware)`, d >= SPEC.bands.lumaBand[0] && d <= SPEC.bands.lumaBand[1], `Δluma ${d.toFixed(1)}`);
}

for (const c of checks) console.error(`${c.ok ? "  ok" : "FAIL"}  ${c.name}  ${c.ok ? "" : "(" + c.detail + ")"}`);
const pass = checks.every((c) => c.ok);
console.error(`\nVERDICT ${pass ? "PASS" : "FAIL"} ${checks.filter((c) => c.ok).length}/${checks.length}`);
console.log(JSON.stringify({ dir, pass, failures: checks.filter((c) => !c.ok).map((c) => `${c.name}: ${c.detail}`), checks }));
